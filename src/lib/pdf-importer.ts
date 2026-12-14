// src/lib/pdf-importer.ts
import { supabase } from "@/lib/supabase";

export interface ParsedPdfFrameItem {
  tempId: string;
  selected: boolean;
  model_number: string;
  brand: string | null;
  color_code: string | null;
  color_name: string | null;
  lens_width: number | null;
  bridge_width: number | null;
  temple_length: number | null;
  material: string | null;
  wholesale_price: number | null;
  retail_price: number | null;
  imageFile: File;
  previewUrl: string;
  pageNumber: number;
}

interface TextBlock {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface CandidateBox {
  x: number;
  y: number;
  width: number;
  height: number;
  isEyewear: boolean;
  blob?: Blob;
}

/**
 * 检测图像块是否真的是“眼镜架照片”（过滤纯文字标签框、浅灰价格胶囊、卡片边框）
 */
function detectIfEyewearPhoto(
  canvas: HTMLCanvasElement,
  boxTexts: TextBlock[],
  boxAreaPdf: number
): boolean {
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;

  const { width, height } = canvas;
  // 眼镜产品图通常高度不会极扁，且横向比例合理
  if (width < 60 || height < 35) return false;
  if (width / height > 5.5 || width / height < 0.85) return false;

  // 1. 计算文字面积占比：纯文字卡片（如只有 55□17-145 / 建议零售价 / XL1830）文字覆盖率极高
  const textArea = boxTexts.reduce(
    (sum, t) => sum + Math.max(t.width, t.str.length * 6) * Math.max(t.height, 12),
    0
  );
  // 如果包含“建议零售价”或大字号型号且文字占比过高，直接判定为文字标签块
  const joinedStr = boxTexts.map((t) => t.str).join(" ");
  if (
    boxTexts.length >= 2 &&
    textArea / Math.max(boxAreaPdf, 1) > 0.22 &&
    (/建议零售价|批发价|零售价|\d{2}\s*[-□口]\s*\d{2}/.test(joinedStr) || boxTexts.length >= 3)
  ) {
    return false;
  }

  // 2. 像素特征检测：统计中部核心区域（避开四周卡片灰边框）的实质深色像素密度与连通性
  const imgData = ctx.getImageData(0, 0, width, height).data;
  const padX = Math.floor(width * 0.08);
  const padY = Math.floor(height * 0.1);
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;
  if (innerW <= 10 || innerH <= 10) return false;

  let richDarkPixels = 0; // 镜架实体深色/彩色像素（排除浅灰胶囊底色 #f3f4f6 等）
  let lightGrayBgPixels = 0; // 浅灰背景像素（如价格胶囊背景）
  let totalSampled = 0;

  // 按网格采样判断分布是否像横跨左右的眼镜架
  const colsWithFrame = new Uint8Array(20);

  for (let y = padY; y < height - padY; y += 2) {
    for (let x = padX; x < width - padX; x += 2) {
      totalSampled++;
      const idx = (y * width + x) * 4;
      const r = imgData[idx];
      const g = imgData[idx + 1];
      const b = imgData[idx + 2];

      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const saturation = maxC - minC;
      const brightness = (r + g + b) / 3;

      // 浅灰胶囊底色特征：亮度在 225~248 之间且几乎无色彩饱和度
      if (brightness >= 222 && brightness <= 249 && saturation < 10) {
        lightGrayBgPixels++;
      }

      // 眼镜架实体像素：足够深（亮度 < 185）或具有明显金属/板材色泽（饱和度 > 18 且亮度 < 225）
      if (brightness < 185 || (saturation > 18 && brightness < 225)) {
        richDarkPixels++;
        const bucket = Math.min(19, Math.floor(((x - padX) / innerW) * 20));
        colsWithFrame[bucket] = 1;
      }
    }
  }

  const darkRatio = richDarkPixels / Math.max(totalSampled, 1);
  const lightGrayRatio = lightGrayBgPixels / Math.max(totalSampled, 1);
  const horizontalSpanCount = colsWithFrame.reduce((a, b) => a + b, 0);

  // 如果浅灰胶囊底色占比较高，且深色实体像素极少（只有几行小字），说明是价格/型号文字框
  if (lightGrayRatio > 0.12 && darkRatio < 0.045) {
    return false;
  }

  // 真正的眼镜架照片：深色/彩色像素占比通常在 2.5% ~ 45% 之间，且横向跨越至少 45% 的宽度（>= 9 个分桶）
  if (darkRatio < 0.022 || darkRatio > 0.65) {
    return false;
  }
  if (horizontalSpanCount < 9) {
    return false;
  }

  return true;
}

/**
 * 清理旧截图残留（右侧半截文字/色点 + 底部小缩略图）并保留均匀白边
 */
function cleanAndTrimEyewearCanvas(sourceCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = sourceCanvas.getContext("2d");
  if (!ctx) return sourceCanvas;

  const { width, height } = sourceCanvas;
  const imgData = ctx.getImageData(0, 0, width, height).data;

  // 1. 检查右侧 55%~92% 区域是否存在纯白垂直分割走廊（应对旧画册里未切干净的右半截文字）
  let effectiveRight = width;
  const scanStartX = Math.floor(width * 0.58);
  const scanEndX = Math.floor(width * 0.92);
  let whiteStreak = 0;

  for (let x = scanStartX; x < scanEndX; x++) {
    let nonWhite = 0;
    for (let y = Math.floor(height * 0.08); y < Math.floor(height * 0.85); y += 2) {
      const idx = (y * width + x) * 4;
      if (imgData[idx] < 240 || imgData[idx + 1] < 240 || imgData[idx + 2] < 240) {
        nonWhite++;
      }
    }
    if (nonWhite === 0) {
      whiteStreak++;
      // 发现连续纯白走廊且右边还有残余像素，直接从此处截断
      if (whiteStreak >= Math.max(8, Math.floor(width * 0.03))) {
        effectiveRight = x;
        break;
      }
    } else {
      whiteStreak = 0;
    }
  }

  // 2. 检查底部 65%~95% 是否存在纯白水平走廊（切掉底部残留的小缩略图方框）
  let effectiveBottom = height;
  const scanStartY = Math.floor(height * 0.62);
  const scanEndY = Math.floor(height * 0.94);
  let hWhiteStreak = 0;

  for (let y = scanStartY; y < scanEndY; y++) {
    let nonWhite = 0;
    for (let x = Math.floor(width * 0.05); x < effectiveRight - Math.floor(width * 0.05); x += 2) {
      const idx = (y * width + x) * 4;
      if (imgData[idx] < 240 || imgData[idx + 1] < 240 || imgData[idx + 2] < 240) {
        nonWhite++;
      }
    }
    if (nonWhite === 0) {
      hWhiteStreak++;
      if (hWhiteStreak >= Math.max(6, Math.floor(height * 0.025))) {
        effectiveBottom = y;
        break;
      }
    } else {
      hWhiteStreak = 0;
    }
  }

  // 3. 在有效区域内寻找紧凑外接框并居中加 6% 纯白留白
  let minX = effectiveRight;
  let minY = effectiveBottom;
  let maxX = 0;
  let maxY = 0;
  let hasContent = false;

  for (let y = 0; y < effectiveBottom; y++) {
    for (let x = 0; x < effectiveRight; x++) {
      const idx = (y * width + x) * 4;
      const r = imgData[idx];
      const g = imgData[idx + 1];
      const b = imgData[idx + 2];
      const a = imgData[idx + 3];
      if (a > 20 && (r < 242 || g < 242 || b < 242)) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        hasContent = true;
      }
    }
  }

  if (!hasContent || maxX <= minX || maxY <= minY) {
    return sourceCanvas;
  }

  const contentW = maxX - minX + 1;
  const contentH = maxY - minY + 1;
  const padX = Math.round(contentW * 0.06);
  const padY = Math.round(contentH * 0.08);

  const outW = contentW + padX * 2;
  const outH = contentH + padY * 2;

  const outCanvas = document.createElement("canvas");
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext("2d");
  if (outCtx) {
    outCtx.fillStyle = "#ffffff";
    outCtx.fillRect(0, 0, outW, outH);
    outCtx.drawImage(
      sourceCanvas,
      minX,
      minY,
      contentW,
      contentH,
      padX,
      padY,
      contentW,
      contentH
    );
  }
  return outCanvas;
}

/**
 * 将 Canvas 转为高质量 JPEG Blob
 */
function canvasToBlob(canvas: HTMLCanvasElement, quality = 0.9): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Canvas 转换图片失败"));
      },
      "image/jpeg",
      quality
    );
  });
}

/**
 * 从文本块集合中正则提取型号、尺寸数字拆解、色号/色名、品牌、材质、价格
 */
function extractMetadataFromTexts(texts: string[]): {
  model_number: string;
  brand: string | null;
  color_code: string | null;
  color_name: string | null;
  lens_width: number | null;
  bridge_width: number | null;
  temple_length: number | null;
  material: string | null;
  wholesale_price: number | null;
  retail_price: number | null;
} {
  const joined = texts.join("  ");

  // 1. 提取并拆分尺寸为数字 (如 54-16-145 或 55□17-145)
  let lens_width: number | null = null;
  let bridge_width: number | null = null;
  let temple_length: number | null = null;
  const sizeMatch = joined.match(/\b(\d{2})\s*[-□口]\s*(\d{2})\s*[-]\s*(\d{3})\b/);
  if (sizeMatch) {
    lens_width = parseInt(sizeMatch[1], 10);
    bridge_width = parseInt(sizeMatch[2], 10);
    temple_length = parseInt(sizeMatch[3], 10);
  }

  // 2. 提取价格
  let retail_price: number | null = null;
  let wholesale_price: number | null = null;

  const wholesaleMatch = joined.match(/(?:批发|供货|拿货)[价：:\s]*[¥￥]?\s*([0-9,]+(?:\.\d+)?)/i);
  if (wholesaleMatch) {
    wholesale_price = Math.round(parseFloat(wholesaleMatch[1].replace(/,/g, "")));
  }

  const retailMatch = joined.match(/(?:建议零售|零售|标价|指导|RMB|￥|¥)[价：:\s]*[¥￥]?\s*([0-9,]+(?:\.\d+)?)/i);
  if (retailMatch) {
    retail_price = Math.round(parseFloat(retailMatch[1].replace(/,/g, "")));
  } else {
    const cleaned = joined.replace(/\b\d{2}\s*[-□口]\s*\d{2}\s*[-]\s*\d{3}\b/g, "");
    const numMatch = cleaned.match(/[¥￥]\s*([0-9,]+)/);
    if (numMatch) {
      retail_price = Math.round(parseFloat(numMatch[1].replace(/,/g, "")));
    }
  }

  // 3. 提取色号与颜色名称
  let color_code: string | null = null;
  let color_name: string | null = null;
  const cCodeMatch = joined.match(/\b(C\d{1,3}|COL\.?\d{1,3})\b/i);
  if (cCodeMatch) {
    color_code = cCodeMatch[1].toUpperCase();
  }
  const colorLabelMatch = joined.match(/(?:色号|颜色|COLOR)[：:\s]*([^\s/|]+(?:\s+[^\s/|]+)?)/i);
  if (colorLabelMatch) {
    color_name = colorLabelMatch[1].trim();
  }

  // 4. 提取材质
  let material: string | null = null;
  const matMatch = joined.match(/(纯钛|β钛|钛合金|板材|醋酸纤维|TR90|金属|合金|Titanium|Acetate)/i);
  if (matMatch) {
    material = matMatch[1];
  }

  // 5. 提取品牌
  let brand: string | null = null;
  const brandMatch = joined.match(/(Line\s*Art|CHARMANT|MENS\s*MARK|Reego|EYEVAN|999\.9|MASUNAGA|BCPC|JAPONISM)/i);
  if (brandMatch) {
    brand = brandMatch[1];
  }

  // 6. 提取型号
  let model_number = "";
  const modelLabelMatch = joined.match(/(?:型号|款号|NO\.?|MODEL)[：:\s]*([A-Za-z0-9-_]{3,20})/i);
  if (modelLabelMatch) {
    model_number = modelLabelMatch[1].trim();
  } else {
    const candidates = joined.match(/\b[A-Za-z]{1,6}[-_]?[0-9]{2,6}[A-Za-z0-9-_]*\b/g) || [];
    const validModel = candidates.find(
      (c) =>
        !/^C\d{1,3}$/i.test(c) &&
        !/^TR90$/i.test(c) &&
        !/^RMB$/i.test(c) &&
        c.length >= 4
    );
    if (validModel) model_number = validModel;
  }

  return {
    model_number,
    brand,
    color_code,
    color_name,
    lens_width,
    bridge_width,
    temple_length,
    material,
    wholesale_price,
    retail_price,
  };
}

/**
 * 高清页面渲染 + 视觉卡片分割 + 纯文字块过滤
 */
async function extractCardsByVisualRender(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page: any,
  textBlocks: TextBlock[]
): Promise<CandidateBox[]> {
  const scale = 2.0;
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return [];

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;

  const { width, height } = canvas;
  const imgData = ctx.getImageData(0, 0, width, height).data;

  const topMargin = Math.floor(height * 0.035);
  const bottomMargin = Math.floor(height * 0.965);
  const rowHasInk = new Uint8Array(height);

  for (let y = topMargin; y < bottomMargin; y++) {
    let darkPixels = 0;
    for (let x = Math.floor(width * 0.04); x < Math.floor(width * 0.96); x += 2) {
      const idx = (y * width + x) * 4;
      if (imgData[idx] < 240 || imgData[idx + 1] < 240 || imgData[idx + 2] < 240) {
        darkPixels++;
      }
    }
    if (darkPixels > 4) {
      rowHasInk[y] = 1;
    }
  }

  const rowBands: Array<{ y1: number; y2: number }> = [];
  let inBand = false;
  let startY = 0;
  let gapCount = 0;
  const maxRowGap = Math.floor(height * 0.015);

  for (let y = topMargin; y < bottomMargin; y++) {
    if (rowHasInk[y]) {
      if (!inBand) {
        inBand = true;
        startY = y;
      }
      gapCount = 0;
    } else if (inBand) {
      gapCount++;
      if (gapCount > maxRowGap) {
        const endY = y - gapCount;
        if (endY - startY > height * 0.03) {
          rowBands.push({ y1: startY, y2: endY });
        }
        inBand = false;
        gapCount = 0;
      }
    }
  }
  if (inBand && bottomMargin - startY > height * 0.03) {
    rowBands.push({ y1: startY, y2: bottomMargin });
  }

  const candidates: CandidateBox[] = [];

  for (const band of rowBands) {
    const colHasInk = new Uint8Array(width);
    const leftMargin = Math.floor(width * 0.03);
    const rightMargin = Math.floor(width * 0.97);

    for (let x = leftMargin; x < rightMargin; x++) {
      let darkPixels = 0;
      for (let y = band.y1; y <= band.y2; y += 2) {
        const idx = (y * width + x) * 4;
        if (imgData[idx] < 240 || imgData[idx + 1] < 240 || imgData[idx + 2] < 240) {
          darkPixels++;
        }
      }
      if (darkPixels > 2) {
        colHasInk[x] = 1;
      }
    }

    const colBoxes: Array<{ x1: number; x2: number }> = [];
    let inCol = false;
    let startX = 0;
    let colGap = 0;
    const maxColGap = Math.floor(width * 0.025);

    for (let x = leftMargin; x < rightMargin; x++) {
      if (colHasInk[x]) {
        if (!inCol) {
          inCol = true;
          startX = x;
        }
        colGap = 0;
      } else if (inCol) {
        colGap++;
        if (colGap > maxColGap) {
          const endX = x - colGap;
          if (endX - startX > width * 0.12) {
            colBoxes.push({ x1: startX, x2: endX });
          }
          inCol = false;
          colGap = 0;
        }
      }
    }
    if (inCol && rightMargin - startX > width * 0.12) {
      colBoxes.push({ x1: startX, x2: rightMargin });
    }

    for (const col of colBoxes) {
      const boxW = col.x2 - col.x1;
      const boxH = band.y2 - band.y1;
      if (boxW > width * 0.88 && boxH > height * 0.85) continue;
      if (boxH < height * 0.03) continue;

      const boxTexts = textBlocks.filter((t) => {
        const tx = t.x * scale;
        const ty = t.y * scale;
        return tx >= col.x1 - 20 && tx <= col.x2 + 20 && ty >= band.y1 - 10 && ty <= band.y2 + 20;
      });

      const subCanvas = document.createElement("canvas");
      subCanvas.width = boxW;
      subCanvas.height = boxH;
      const subCtx = subCanvas.getContext("2d");
      if (!subCtx) continue;

      subCtx.drawImage(canvas, col.x1, band.y1, boxW, boxH, 0, 0, boxW, boxH);

      const boxAreaPdf = (boxW / scale) * (boxH / scale);
      const isEyewear = detectIfEyewearPhoto(subCanvas, boxTexts, boxAreaPdf);

      if (isEyewear) {
        // 如果图片与文字连在同一个大框里，先切掉下半截文字区，再洗掉旧截图脏边
        let imgH = boxH;
        if (boxTexts.length > 0) {
          const midY = band.y1 + boxH * 0.45;
          const bottomTexts = boxTexts.filter((t) => t.y * scale > midY);
          if (bottomTexts.length > 0) {
            const minTextY = Math.min(...bottomTexts.map((t) => t.y * scale - t.height * scale));
            if (minTextY - band.y1 > height * 0.04) {
              imgH = Math.floor(minTextY - band.y1 - 4);
            }
          }
        }

        const photoCanvas = document.createElement("canvas");
        photoCanvas.width = boxW;
        photoCanvas.height = imgH;
        const photoCtx = photoCanvas.getContext("2d");
        if (photoCtx) {
          photoCtx.drawImage(subCanvas, 0, 0, boxW, imgH, 0, 0, boxW, imgH);
          const cleaned = cleanAndTrimEyewearCanvas(photoCanvas);
          const blob = await canvasToBlob(cleaned, 0.9);
          candidates.push({
            x: col.x1 / scale,
            y: band.y1 / scale,
            width: boxW / scale,
            height: boxH / scale,
            isEyewear: true,
            blob,
          });
          cleaned.width = 0;
          cleaned.height = 0;
        }
        photoCanvas.width = 0;
        photoCanvas.height = 0;
      } else {
        // 标记为文字标签块（用于辅助上方眼镜配对型号/价格，但不生成为图片记录）
        candidates.push({
          x: col.x1 / scale,
          y: band.y1 / scale,
          width: boxW / scale,
          height: boxH / scale,
          isEyewear: false,
        });
      }

      subCanvas.width = 0;
      subCanvas.height = 0;
    }
  }

  canvas.width = 0;
  canvas.height = 0;

  return candidates;
}

/**
 * 解析 PDF 画册（仅保留眼镜架本体图片，自动合并下方文字参数并过滤纯文字卡片）
 */
export async function parseCatalogPdf(
  file: File,
  onProgress?: (progressText: string) => void
): Promise<ParsedPdfFrameItem[]> {
  const pdfjsLib = await import("pdfjs-dist");
  pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;

  const totalPages = pdf.numPages;
  const allItems: ParsedPdfFrameItem[] = [];

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    if (onProgress) {
      onProgress(`正在解析第 ${pageNum} / ${totalPages} 页（已提取 ${allItems.length} 款眼镜）...`);
    }

    const page = await pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1.0 });

    const textContent = await page.getTextContent();
    const textBlocks: TextBlock[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const item of textContent.items as any[]) {
      if (!item.str || !item.str.trim()) continue;
      const tx = item.transform;
      const x = tx[4];
      const y = viewport.height - tx[5];
      textBlocks.push({
        str: item.str.trim(),
        x,
        y,
        width: item.width || 40,
        height: item.height || 12,
      });
    }

    const allBoxes = await extractCardsByVisualRender(page, textBlocks);
    const eyewearBoxes = allBoxes.filter((b) => b.isEyewear && b.blob);

    // 按从上到下、从左到右排序眼镜架图片
    eyewearBoxes.sort((a, b) => (Math.abs(a.y - b.y) < 25 ? a.x - b.x : a.y - b.y));

    for (let i = 0; i < eyewearBoxes.length; i++) {
      const box = eyewearBoxes[i];
      const boxCenterX = box.x + box.width / 2;

      // 找到同一列中位于当前眼镜正下方的下一副眼镜 Y 坐标，作为文字搜索下界
      const nextEyewearBelow = eyewearBoxes.find(
        (other) =>
          other !== box &&
          other.y > box.y + box.height * 0.5 &&
          Math.abs(other.x + other.width / 2 - boxCenterX) < box.width * 0.65
      );
      const maxSearchY = nextEyewearBelow
        ? nextEyewearBelow.y - 6
        : box.y + box.height + 160;

      // 收集本卡片内部及正下方文字标签区域内的全部文本
      const matchedTexts = textBlocks
        .filter((t) => {
          const inX = t.x >= box.x - 30 && t.x <= box.x + box.width + 30;
          const inY = t.y >= box.y - 12 && t.y <= maxSearchY;
          return inX && inY;
        })
        .sort((a, b) => (Math.abs(a.y - b.y) < 6 ? a.x - b.x : a.y - b.y))
        .map((t) => t.str);

      const meta = extractMetadataFromTexts(matchedTexts);
      const modelNum = meta.model_number || `ITEM-${allItems.length + 1}`;
      const imageFile = new File([box.blob!], `${modelNum}.jpg`, {
        type: "image/jpeg",
      });
      const previewUrl = URL.createObjectURL(box.blob!);

      allItems.push({
        tempId: `pdf-p${pageNum}-${i}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        selected: true,
        model_number: modelNum,
        brand: meta.brand,
        color_code: meta.color_code,
        color_name: meta.color_name,
        lens_width: meta.lens_width,
        bridge_width: meta.bridge_width,
        temple_length: meta.temple_length,
        material: meta.material,
        wholesale_price: meta.wholesale_price,
        retail_price: meta.retail_price,
        imageFile,
        previewUrl,
        pageNumber: pageNum,
      });
    }

    page.cleanup();
  }

  return allItems;
}

export const parsePdfCatalog = parseCatalogPdf;

/**
 * 将提取出的单张眼镜图片 File/Blob 上传至 Supabase frames 存储桶并返回公开 URL
 */
export async function uploadPdfFrameImage(
  fileOrBlob: File | Blob,
  modelName = "frame"
): Promise<string> {
  const safeName = modelName.replace(/[^a-zA-Z0-9_-]/g, "_") || "frame";
  const filePath = `pdf-import/${Date.now()}-${safeName}-${Math.random().toString(36).slice(2, 7)}.jpg`;

  const { error: uploadError } = await supabase.storage
    .from("frames")
    .upload(filePath, fileOrBlob, {
      contentType: "image/jpeg",
      upsert: false,
    });

  if (uploadError) {
    throw new Error(`图片上传失败: ${uploadError.message}`);
  }

  const { data } = supabase.storage.from("frames").getPublicUrl(filePath);
  return data.publicUrl;
}