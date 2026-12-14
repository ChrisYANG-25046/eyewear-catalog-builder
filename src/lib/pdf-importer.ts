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

interface ImageBox {
  x: number;
  y: number;
  width: number;
  height: number;
  blob: Blob;
}

/**
 * 清理图片四周多余纯白留白，保留均匀白边
 */
function trimAndPadCanvas(sourceCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = sourceCanvas.getContext("2d");
  if (!ctx) return sourceCanvas;

  const { width, height } = sourceCanvas;
  const imgData = ctx.getImageData(0, 0, width, height).data;

  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  let hasContent = false;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = imgData[idx];
      const g = imgData[idx + 1];
      const b = imgData[idx + 2];
      const a = imgData[idx + 3];
      if (a > 20 && (r < 245 || g < 245 || b < 245)) {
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

  // 1. 提取并拆分尺寸为数字 (如 54-16-145 或 52□18-140)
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

  const retailMatch = joined.match(/(?:零售|标价|指导|RMB|￥|¥)[价：:\s]*[¥￥]?\s*([0-9,]+(?:\.\d+)?)/i);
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
 * 高清页面渲染 + 视觉网格自动切图
 */
async function extractCardsByVisualRender(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page: any,
  textBlocks: TextBlock[]
): Promise<ImageBox[]> {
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

  const topMargin = Math.floor(height * 0.04);
  const bottomMargin = Math.floor(height * 0.96);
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
  const maxRowGap = Math.floor(height * 0.018);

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
        if (endY - startY > height * 0.05) {
          rowBands.push({ y1: startY, y2: endY });
        }
        inBand = false;
        gapCount = 0;
      }
    }
  }
  if (inBand && bottomMargin - startY > height * 0.05) {
    rowBands.push({ y1: startY, y2: bottomMargin });
  }

  const results: ImageBox[] = [];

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
      if (boxH < height * 0.05) continue;

      const boxTexts = textBlocks.filter((t) => {
        const tx = t.x * scale;
        const ty = t.y * scale;
        return tx >= col.x1 - 20 && tx <= col.x2 + 20 && ty >= band.y1 - 10 && ty <= band.y2 + 20;
      });

      const imgY1 = band.y1;
      let imgY2 = band.y2;
      const imgX1 = col.x1;
      const imgX2 = col.x2;

      if (boxTexts.length > 0) {
        const midY = band.y1 + boxH * 0.45;
        const bottomTexts = boxTexts.filter((t) => t.y * scale > midY);
        if (bottomTexts.length > 0) {
          const minTextY = Math.min(...bottomTexts.map((t) => t.y * scale - t.height * scale));
          if (minTextY - imgY1 > height * 0.04) {
            imgY2 = Math.floor(minTextY - 4);
          }
        }
      }

      const cropW = imgX2 - imgX1;
      const cropH = imgY2 - imgY1;
      if (cropW < width * 0.12 || cropH < height * 0.04 || cropW < cropH * 0.85) {
        continue;
      }

      const subCanvas = document.createElement("canvas");
      subCanvas.width = cropW;
      subCanvas.height = cropH;
      const subCtx = subCanvas.getContext("2d");
      if (subCtx) {
        subCtx.drawImage(canvas, imgX1, imgY1, cropW, cropH, 0, 0, cropW, cropH);
        const trimmed = trimAndPadCanvas(subCanvas);
        const blob = await canvasToBlob(trimmed, 0.9);
        results.push({
          x: col.x1 / scale,
          y: band.y1 / scale,
          width: boxW / scale,
          height: boxH / scale,
          blob,
        });
        trimmed.width = 0;
        trimmed.height = 0;
      }
      subCanvas.width = 0;
      subCanvas.height = 0;
    }
  }

  canvas.width = 0;
  canvas.height = 0;

  return results;
}

/**
 * 解析 PDF 画册（无 28 页上限，支持 300+ 款流式提取与进度回调）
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

    const cardImages = await extractCardsByVisualRender(page, textBlocks);

    for (let i = 0; i < cardImages.length; i++) {
      const box = cardImages[i];
      const matchedTexts = textBlocks
        .filter((t) => {
          const inX = t.x >= box.x - 25 && t.x <= box.x + box.width + 25;
          const inY = t.y >= box.y - 15 && t.y <= box.y + box.height + 55;
          return inX && inY;
        })
        .sort((a, b) => (Math.abs(a.y - b.y) < 6 ? a.x - b.x : a.y - b.y))
        .map((t) => t.str);

      const meta = extractMetadataFromTexts(matchedTexts);
      const modelNum = meta.model_number || `ITEM-${allItems.length + 1}`;
      const imageFile = new File([box.blob], `${modelNum}.jpg`, {
        type: "image/jpeg",
      });
      const previewUrl = URL.createObjectURL(box.blob);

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