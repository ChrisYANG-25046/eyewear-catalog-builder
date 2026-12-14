import { createWorker } from "tesseract.js";
import { compressAndUploadFrame, parseFrameFilename } from "./eyewear-utils";

export interface ExtractedScreenshotData {
  model_number: string;
  brand: string | null;
  color_code: string | null;
  color_name: string | null;
  lens_width: number | null;
  bridge_width: number | null;
  temple_length: number | null;
  material: string | null;
  retail_price: number | null;
  image_url: string;
  edge_repaired?: boolean;
  // 仅用于前端导入确认提示（不写入数据库）
  detected_jpy_preview?: number | null;
  lens_height_note?: string | null;
  raw_ocr_text?: string;
}

export interface CropResult {
  canvas: HTMLCanvasElement;
  repaired: boolean;
}

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

export function loadImageFromUrl(imageUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    // 添加时间戳避免浏览器缓存无 CORS 头的旧响应
    const sep = imageUrl.includes("?") ? "&" : "?";
    img.src = `${imageUrl}${sep}t=${Date.now()}`;
  });
}

export function canvasToFile(canvas: HTMLCanvasElement, filename: string): Promise<File> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("Canvas 导出图片失败"));
          return;
        }
        resolve(new File([blob], filename, { type: "image/jpeg" }));
      },
      "image/jpeg",
      0.92
    );
  });
}

function isNonWhitePixel(r: number, g: number, b: number, a = 255): boolean {
  if (a < 10) return false;
  return r < 245 || g < 245 || b < 245;
}

/**
 * 检测指定矩形区域内是否存在非纯白像素（用于右侧 15px 边缘质检）
 */
function hasResidualInRightEdge(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  stripWidth = 15
): boolean {
  const checkW = Math.min(stripWidth, width);
  const startX = Math.max(0, width - checkW);
  const imgData = ctx.getImageData(startX, 0, checkW, height).data;

  let nonWhiteCount = 0;
  for (let i = 0; i < imgData.length; i += 4) {
    if (isNonWhitePixel(imgData[i], imgData[i + 1], imgData[i + 2], imgData[i + 3])) {
      nonWhiteCount++;
      if (nonWhiteCount > 2) return true;
    }
  }
  return false;
}

/**
 * 基于纯白像素投影的智能找边 + 自动质检与二次修复：
 * 1) X 轴 35%~70% 区间垂直投影找纯白垂直空白带作为右边界
 * 2) Y 轴水平投影找纯白水平空白带作为下边界（裁掉底部缩略图方框）
 * 3) 自动质检裁剪区域最右侧 15px 是否存在残留文字/边框，若有则向左收缩修复
 * 4) 对干净主体四周保留均匀 5% 纯白内边距，居中输出
 */
export async function cropLeftProductImage(img: HTMLImageElement): Promise<CropResult> {
  const W = img.naturalWidth;
  const H = img.naturalHeight;

  const fullCanvas = document.createElement("canvas");
  fullCanvas.width = W;
  fullCanvas.height = H;
  const fullCtx = fullCanvas.getContext("2d", { willReadFrequently: true });
  if (!fullCtx) return { canvas: fullCanvas, repaired: false };

  fullCtx.fillStyle = "#FFFFFF";
  fullCtx.fillRect(0, 0, W, H);
  fullCtx.drawImage(img, 0, 0);

  const fullData = fullCtx.getImageData(0, 0, W, H).data;

  // 1. 水平方向（X 轴 35%～70% 区间）垂直像素投影扫描
  const scanStartX = Math.floor(W * 0.35);
  const scanEndX = Math.floor(W * 0.7);
  const scanTopY = Math.floor(H * 0.05);
  const scanBottomY = Math.floor(H * 0.82);

  const isWhiteCol: boolean[] = [];
  for (let x = scanStartX; x <= scanEndX; x++) {
    let nonWhite = 0;
    for (let y = scanTopY; y < scanBottomY; y += 2) {
      const idx = (y * W + x) * 4;
      if (isNonWhitePixel(fullData[idx], fullData[idx + 1], fullData[idx + 2], fullData[idx + 3])) {
        nonWhite++;
        if (nonWhite > 2) break;
      }
    }
    isWhiteCol.push(nonWhite <= 2);
  }

  // 寻找连续纯白垂直空白带（宽度 >= 14px 或 1.5% 宽度）
  const minGapCols = Math.max(14, Math.floor(W * 0.015));
  let rightBoundary = Math.floor(W * 0.5); // 默认回退
  let runStart = -1;
  let bestGapStart = -1;
  let bestGapLen = 0;

  for (let i = 0; i < isWhiteCol.length; i++) {
    if (isWhiteCol[i]) {
      if (runStart === -1) runStart = i;
      const runLen = i - runStart + 1;
      if (runLen >= minGapCols && runLen > bestGapLen) {
        bestGapStart = runStart;
        bestGapLen = runLen;
      }
    } else {
      runStart = -1;
    }
  }

  if (bestGapStart !== -1) {
    // 取空白带起始位置偏右 4px，既不切到右镜腿又彻底隔绝右侧文字
    rightBoundary = Math.min(W, scanStartX + bestGapStart + Math.min(4, Math.floor(bestGapLen / 4)));
  }

  // 2. 垂直方向（Y 轴）水平投影扫描，找到主图下方纯白水平空白带，裁掉底部缩略图
  const yStart = Math.floor(H * 0.05);
  const yEnd = Math.floor(H * 0.96);
  const isWhiteRow: boolean[] = [];

  for (let y = yStart; y < yEnd; y++) {
    let nonWhite = 0;
    for (let x = 0; x < rightBoundary; x += 2) {
      const idx = (y * W + x) * 4;
      if (isNonWhitePixel(fullData[idx], fullData[idx + 1], fullData[idx + 2], fullData[idx + 3])) {
        nonWhite++;
        if (nonWhite > 2) break;
      }
    }
    isWhiteRow.push(nonWhite <= 2);
  }

  // 先跳过顶部空白，定位主图结束后的连续纯白水平空白带（至少 16px 高）
  let seenSubject = false;
  let whiteRunStart = -1;
  let bottomBoundary = Math.floor(H * 0.8);
  const minGapRows = Math.max(16, Math.floor(H * 0.025));

  for (let i = 0; i < isWhiteRow.length; i++) {
    if (!isWhiteRow[i]) {
      seenSubject = true;
      whiteRunStart = -1;
    } else if (seenSubject && yStart + i > H * 0.25) {
      if (whiteRunStart === -1) whiteRunStart = i;
      if (i - whiteRunStart + 1 >= minGapRows) {
        bottomBoundary = yStart + whiteRunStart + 4;
        break;
      }
    }
  }

  // 3. 自动质检与二次修复机制：检测最右侧 15px 边缘是否存在非纯白残留
  let repaired = false;
  const minSafeWidth = Math.max(120, Math.floor(W * 0.22));
  const repairCanvas = document.createElement("canvas");
  const repairCtx = repairCanvas.getContext("2d", { willReadFrequently: true });

  if (repairCtx) {
    for (let attempt = 0; attempt < 15; attempt++) {
      repairCanvas.width = rightBoundary;
      repairCanvas.height = bottomBoundary;
      repairCtx.fillStyle = "#FFFFFF";
      repairCtx.fillRect(0, 0, rightBoundary, bottomBoundary);
      repairCtx.drawImage(
        fullCanvas,
        0,
        0,
        rightBoundary,
        bottomBoundary,
        0,
        0,
        rightBoundary,
        bottomBoundary
      );

      if (!hasResidualInRightEdge(repairCtx, rightBoundary, bottomBoundary, 15)) {
        break;
      }

      // 检测到右侧 15px 有残留，向左收缩边界并重试
      const shrinkStep = Math.max(16, Math.round(W * 0.02));
      if (rightBoundary - shrinkStep < minSafeWidth) {
        break;
      }
      rightBoundary -= shrinkStep;
      repaired = true;
    }
  }

  // 4. 提取干净主体边界并四周保留均匀 5% 纯白内边距（Padding），居中输出
  const cropW = rightBoundary;
  const cropH = bottomBoundary;
  const cropCanvas = document.createElement("canvas");
  cropCanvas.width = cropW;
  cropCanvas.height = cropH;
  const cropCtx = cropCanvas.getContext("2d", { willReadFrequently: true });
  if (!cropCtx) return { canvas: cropCanvas, repaired };

  cropCtx.fillStyle = "#FFFFFF";
  cropCtx.fillRect(0, 0, cropW, cropH);
  cropCtx.drawImage(fullCanvas, 0, 0, cropW, cropH, 0, 0, cropW, cropH);

  const cropData = cropCtx.getImageData(0, 0, cropW, cropH).data;
  let minX = cropW;
  let minY = cropH;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < cropH; y += 2) {
    for (let x = 0; x < cropW; x += 2) {
      const idx = (y * cropW + x) * 4;
      if (isNonWhitePixel(cropData[idx], cropData[idx + 1], cropData[idx + 2], cropData[idx + 3])) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX > minX + 30 && maxY > minY + 15) {
    const subjW = maxX - minX + 1;
    const subjH = maxY - minY + 1;
    const padX = Math.max(12, Math.round(subjW * 0.05));
    const padY = Math.max(12, Math.round(subjH * 0.05));

    const outCanvas = document.createElement("canvas");
    outCanvas.width = subjW + padX * 2;
    outCanvas.height = subjH + padY * 2;
    const outCtx = outCanvas.getContext("2d");
    if (outCtx) {
      outCtx.fillStyle = "#FFFFFF";
      outCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
      outCtx.drawImage(
        cropCanvas,
        minX,
        minY,
        subjW,
        subjH,
        padX,
        padY,
        subjW,
        subjH
      );
      return { canvas: outCanvas, repaired };
    }
  }

  return { canvas: cropCanvas, repaired };
}

/**
 * 手动/一键修边：对已有图片按右侧裁切比例 & 底部裁切比例进行二次修边，并保留 5% 白边
 */
export function trimImageByRatios(
  img: HTMLImageElement,
  rightKeepPercent: number,
  bottomKeepPercent: number
): CropResult {
  const W = img.naturalWidth;
  const H = img.naturalHeight;

  let keepW = Math.max(40, Math.round((W * Math.min(100, Math.max(20, rightKeepPercent))) / 100));
  const keepH = Math.max(40, Math.round((H * Math.min(100, Math.max(20, bottomKeepPercent))) / 100));

  const tempCanvas = document.createElement("canvas");
  const tempCtx = tempCanvas.getContext("2d", { willReadFrequently: true });
  if (!tempCtx) return { canvas: tempCanvas, repaired: false };

  let repaired = false;
  const minSafeW = Math.max(80, Math.floor(W * 0.25));
  for (let attempt = 0; attempt < 10; attempt++) {
    tempCanvas.width = keepW;
    tempCanvas.height = keepH;
    tempCtx.fillStyle = "#FFFFFF";
    tempCtx.fillRect(0, 0, keepW, keepH);
    tempCtx.drawImage(img, 0, 0, keepW, keepH, 0, 0, keepW, keepH);

    if (!hasResidualInRightEdge(tempCtx, keepW, keepH, 15)) {
      break;
    }
    const step = Math.max(12, Math.round(W * 0.02));
    if (keepW - step < minSafeW) break;
    keepW -= step;
    repaired = true;
  }

  const data = tempCtx.getImageData(0, 0, keepW, keepH).data;
  let minX = keepW;
  let minY = keepH;
  let maxX = 0;
  let maxY = 0;

  for (let y = 0; y < keepH; y += 2) {
    for (let x = 0; x < keepW; x += 2) {
      const idx = (y * keepW + x) * 4;
      if (isNonWhitePixel(data[idx], data[idx + 1], data[idx + 2], data[idx + 3])) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX > minX + 20 && maxY > minY + 15) {
    const subjW = maxX - minX + 1;
    const subjH = maxY - minY + 1;
    const padX = Math.max(10, Math.round(subjW * 0.05));
    const padY = Math.max(10, Math.round(subjH * 0.05));

    const outCanvas = document.createElement("canvas");
    outCanvas.width = subjW + padX * 2;
    outCanvas.height = subjH + padY * 2;
    const outCtx = outCanvas.getContext("2d");
    if (outCtx) {
      outCtx.fillStyle = "#FFFFFF";
      outCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
      outCtx.drawImage(tempCanvas, minX, minY, subjW, subjH, padX, padY, subjW, subjH);
      return { canvas: outCanvas, repaired };
    }
  }

  return { canvas: tempCanvas, repaired };
}

/**
 * 截取右侧文字区域用于 OCR 识别（放大以提高日文与数字识别率）
 */
function createRightTextCanvas(img: HTMLImageElement): HTMLCanvasElement {
  const startX = Math.floor(img.naturalWidth * 0.46);
  const srcW = Math.max(1, img.naturalWidth - startX);
  const srcH = img.naturalHeight;

  const scale = srcW < 900 ? 2 : 1.5;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(srcW * scale);
  canvas.height = Math.round(srcH * scale);

  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, startX, 0, srcW, srcH, 0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

/**
 * 日元换算人民币：严格按照 * 0.06 并四舍五入取整到十位（个位数保持 0）
 * 例：61600 * 0.06 = 3696 -> 3700
 */
export function convertJpyToRmbRoundedTen(jpyPrice: number): number {
  const rawRmb = jpyPrice * 0.06;
  return Math.round(rawRmb / 10) * 10;
}

const COLOR_MAP: Array<[RegExp, string]> = [
  [/グレーグラデーション|ｸﾞﾚｰｸﾞﾗﾃﾞｰｼｮﾝ/i, "グレーグラデーション / 蓝灰渐变"],
  [/ブルーグラデーション/i, "ブルーグラデーション / 蓝渐变"],
  [/ブラウングラデーション/i, "ブラウングラデーション / 棕渐变"],
  [/グラデーション/i, "渐变色"],
  [/ブラック|黒|クロ/i, "ブラック / 亮黑"],
  [/ダークブラウン/i, "ダークブラウン / 深棕"],
  [/ブラウン|茶/i, "ブラウン / 棕色"],
  [/デミ|べっ甲/i, "デミ / 玳瑁色"],
  [/グレー|灰/i, "グレー / 灰色"],
  [/ネイビー|紺/i, "ネイビー / 深蓝"],
  [/ブルー|青/i, "ブルー / 蓝色"],
  [/ゴールド|金/i, "ゴールド / 金色"],
  [/シルバー|銀/i, "シルバー / 银色"],
  [/ピンク/i, "ピンク / 粉色"],
  [/ワイン|ボルドー|レッド|赤/i, "ワイン / 酒红色"],
  [/グリーン|カーキ/i, "グリーン / 绿色"],
];

const MATERIAL_MAP: Array<[RegExp, string]> = [
  [/βチタン|ベータチタン/i, "β钛"],
  [/純チタン|純ﾁﾀﾝ/i, "纯钛"],
  [/チタン/i, "钛金属"],
  [/アセテート/i, "板材"],
  [/セルロイド/i, "赛璐珞"],
  [/コンビネーション/i, "板材+钛"],
  [/メタル|合金/i, "金属合金"],
];

export function parseJapaneseSpecsText(
  ocrText: string,
  fallbackFilename: string
): Omit<ExtractedScreenshotData, "image_url"> {
  const cleaned = ocrText.replace(/\r/g, "\n");
  const fallback = parseFrameFilename(fallbackFilename);

  // 1. 提取型号（如 XL1851R, TF5001, M-123 等）
  let modelNumber = fallback.model_number;
  const modelMatches = cleaned.match(/\b([A-Z]{1,4}[- ]?\d{3,5}[A-Z0-9]{0,3})\b/g);
  if (modelMatches && modelMatches.length > 0) {
    const candidate = modelMatches.find(
      (m) => !/^(UV\d+|ISO\d+|JIS\d+)$/i.test(m)
    );
    if (candidate) {
      modelNumber = candidate.replace(/\s+/g, "");
    }
  }

  // 2. 提取尺寸 54-16-145 或 54□16-145
  let lens_width: number | null = null;
  let bridge_width: number | null = null;
  let temple_length: number | null = null;
  const dimMatch = cleaned.match(/(\d{2})\s*[-□口\/]\s*(\d{2})\s*[-–—\/]\s*(\d{3})/);
  if (dimMatch) {
    lens_width = Number(dimMatch[1]);
    bridge_width = Number(dimMatch[2]);
    temple_length = Number(dimMatch[3]);
  }

  // 提取天地幅（镜框高度）
  const heightMatch = cleaned.match(/天地幅\s*[:：]?\s*(\d{2,3})/);
  const lens_height_note = heightMatch ? `天地幅 ${heightMatch[1]}mm` : null;

  // 3. 提取日元价格（如 ¥61,600 / ￥61,600 / 61,600円）
  let detectedJpy: number | null = null;
  const jpyMatch =
    cleaned.match(/[¥￥]\s*([\d,]{4,7})/) ||
    cleaned.match(/([\d,]{4,7})\s*円/) ||
    cleaned.match(/(?:価格|定価|税込|本体)[^\d]{0,8}([\d,]{4,7})/);
  if (jpyMatch) {
    const numeric = Number(jpyMatch[1].replace(/,/g, ""));
    if (!Number.isNaN(numeric) && numeric >= 1000) {
      detectedJpy = numeric;
    }
  }
  const retail_price =
    detectedJpy !== null ? convertJpyToRmbRoundedTen(detectedJpy) : null;

  // 4. 提取颜色
  let color_name: string | null = null;
  for (const [pattern, label] of COLOR_MAP) {
    if (pattern.test(cleaned)) {
      color_name = label;
      break;
    }
  }
  if (!color_name) {
    const colorLineMatch = cleaned.match(/(?:カラー|COLOR)\s*[:：]\s*([^\n]{2,24})/i);
    if (colorLineMatch) {
      color_name = colorLineMatch[1].trim();
    }
  }

  // 5. 提取色号（如 C1, Col.1, BK, GR 等）
  let color_code: string | null = fallback.color_code || null;
  const colCodeMatch = cleaned.match(/(?:Col\.?|カラーNo\.?|色番)\s*[:：]?\s*([A-Z0-9-]{1,6})/i);
  if (colCodeMatch) {
    color_code = colCodeMatch[1].toUpperCase();
  }

  // 6. 提取材质
  let material: string | null = null;
  for (const [pattern, label] of MATERIAL_MAP) {
    if (pattern.test(cleaned)) {
      material = label;
      break;
    }
  }
  if (lens_height_note) {
    material = material ? `${material} (${lens_height_note})` : lens_height_note;
  }

  return {
    model_number: modelNumber,
    brand: null,
    color_code,
    color_name,
    lens_width,
    bridge_width,
    temple_length,
    material,
    retail_price,
    detected_jpy_preview: detectedJpy,
    lens_height_note,
    raw_ocr_text: cleaned,
  };
}

/**
 * 一站式处理单张官网详情截图：
 * 1) 基于纯白像素投影智能裁剪左侧产品图 + 自动质检修复右侧 15px 残留
 * 2) OCR 识别右侧日文参数、尺寸、颜色与日元价格并换算人民币（不存储日元）
 */
export async function processOfficialScreenshot(
  file: File,
  onProgress?: (statusText: string) => void
): Promise<ExtractedScreenshotData> {
  onProgress?.("正在智能扫描空白边界并裁剪左侧产品图...");
  const img = await loadImageFromFile(file);

  const { canvas: leftCanvas, repaired } = await cropLeftProductImage(img);
  const croppedFile = await canvasToFile(
    leftCanvas,
    file.name.replace(/\.[^/.]+$/, "") + "-cropped.jpg"
  );

  onProgress?.(
    repaired
      ? "已自动检测并修复边缘残留，正在上传纯净产品图..."
      : "正在压缩并上传纯净产品图..."
  );
  const imageUrl = await compressAndUploadFrame(croppedFile, "catalog");

  onProgress?.("正在识别右侧日文参数与价格...");
  const rightCanvas = createRightTextCanvas(img);

  let ocrText = "";
  const worker = await createWorker(["jpn", "eng"], undefined, {
    logger: (m) => {
      if (m.status === "recognizing text" && typeof m.progress === "number") {
        onProgress?.(`正在识别右侧参数 (${Math.round(m.progress * 100)}%)...`);
      }
    },
  });

  try {
    const {
      data: { text },
    } = await worker.recognize(rightCanvas);
    ocrText = text;
  } finally {
    await worker.terminate();
  }

  const parsed = parseJapaneseSpecsText(ocrText, file.name);
  return {
    ...parsed,
    image_url: imageUrl,
    edge_repaired: repaired,
  };
}
