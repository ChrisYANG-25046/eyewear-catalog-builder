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
  // 仅用于前端导入确认提示（不写入数据库）
  detected_jpy_preview?: number | null;
  lens_height_note?: string | null;
  raw_ocr_text?: string;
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

function canvasToFile(canvas: HTMLCanvasElement, filename: string): Promise<File> {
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

/**
 * 裁剪左半部分纯净产品图（默认取左侧 50% 宽度，并裁掉底部约 20% 的缩略图条），
 * 同时自动去除周围多余纯白留白，保留干净的眼镜架居中图片。
 */
export async function cropLeftProductImage(img: HTMLImageElement): Promise<HTMLCanvasElement> {
  const cropW = Math.max(1, Math.floor(img.naturalWidth * 0.5));
  const cropH = Math.max(1, Math.floor(img.naturalHeight * 0.8));

  const tempCanvas = document.createElement("canvas");
  tempCanvas.width = cropW;
  tempCanvas.height = cropH;
  const ctx = tempCanvas.getContext("2d");
  if (!ctx) return tempCanvas;

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, cropW, cropH);
  ctx.drawImage(img, 0, 0, cropW, cropH, 0, 0, cropW, cropH);

  // 智能检测非白色主体边界，裁掉多余边缘空白
  const imgData = ctx.getImageData(0, 0, cropW, cropH);
  const { data } = imgData;
  let minX = cropW;
  let minY = cropH;
  let maxX = 0;
  let maxY = 0;

  // 采样步长为 2 提升大图性能
  for (let y = 0; y < cropH; y += 2) {
    for (let x = 0; x < cropW; x += 2) {
      const idx = (y * cropW + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      // 非纯白/浅灰背景像素
      if (r < 242 || g < 242 || b < 242) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // 如果检测到有效主体区域，则加适度白边居中导出
  if (maxX > minX + 40 && maxY > minY + 20) {
    const pad = Math.round(Math.max(maxX - minX, maxY - minY) * 0.08);
    const sx = Math.max(0, minX - pad);
    const sy = Math.max(0, minY - pad);
    const sw = Math.min(cropW - sx, maxX - minX + pad * 2);
    const sh = Math.min(cropH - sy, maxY - minY + pad * 2);

    const outCanvas = document.createElement("canvas");
    outCanvas.width = sw;
    outCanvas.height = sh;
    const outCtx = outCanvas.getContext("2d");
    if (outCtx) {
      outCtx.fillStyle = "#FFFFFF";
      outCtx.fillRect(0, 0, sw, sh);
      outCtx.drawImage(tempCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
      return outCanvas;
    }
  }

  return tempCanvas;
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
 * 1) Canvas 自动裁剪左侧干净产品图并上传 Supabase
 * 2) OCR 识别右侧日文参数、尺寸、颜色与日元价格并换算人民币（不存储日元）
 */
export async function processOfficialScreenshot(
  file: File,
  onProgress?: (statusText: string) => void
): Promise<ExtractedScreenshotData> {
  onProgress?.("正在读取并裁剪左侧产品图...");
  const img = await loadImageFromFile(file);

  const leftCanvas = await cropLeftProductImage(img);
  const croppedFile = await canvasToFile(
    leftCanvas,
    file.name.replace(/\.[^/.]+$/, "") + "-cropped.jpg"
  );

  onProgress?.("正在压缩并上传纯净产品图...");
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
  };
}
