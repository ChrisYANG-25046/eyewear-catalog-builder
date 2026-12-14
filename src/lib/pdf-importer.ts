import { compressAndUploadFrame } from "./eyewear-utils";

export interface ParsedPdfFrameItem {
  tempId: string;
  selected: boolean;
  pageNumber: number;
  previewUrl: string;
  imageFile: File;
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
  rawText: string;
}

interface ExtractedImageBox {
  objId: string;
  cx: number;
  cy: number;
  w: number;
  h: number;
}

interface TextToken {
  str: string;
  x: number;
  y: number;
}

function multiplyMatrices(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function pdfImageObjToBlob(imgObj: any): Promise<{ blob: Blob; width: number; height: number } | null> {
  if (!imgObj) return null;

  const width = imgObj.width || imgObj.bitmap?.width || 0;
  const height = imgObj.height || imgObj.bitmap?.height || 0;
  if (width < 80 || height < 40) return null;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, width, height);

  if (imgObj.bitmap && typeof ImageBitmap !== "undefined" && imgObj.bitmap instanceof ImageBitmap) {
    ctx.drawImage(imgObj.bitmap, 0, 0);
  } else if (typeof ImageBitmap !== "undefined" && imgObj instanceof ImageBitmap) {
    ctx.drawImage(imgObj, 0, 0);
  } else if (
    (typeof HTMLImageElement !== "undefined" && imgObj instanceof HTMLImageElement) ||
    (typeof HTMLCanvasElement !== "undefined" && imgObj instanceof HTMLCanvasElement)
  ) {
    ctx.drawImage(imgObj, 0, 0);
  } else if (imgObj.data) {
    const src = imgObj.data as Uint8ClampedArray | Uint8Array;
    const rgba = new Uint8ClampedArray(width * height * 4);
    const totalPixels = width * height;

    if (src.length === totalPixels * 4) {
      rgba.set(src);
    } else if (src.length === totalPixels * 3) {
      for (let i = 0, j = 0; i < src.length; i += 3, j += 4) {
        rgba[j] = src[i];
        rgba[j + 1] = src[i + 1];
        rgba[j + 2] = src[i + 2];
        rgba[j + 3] = 255;
      }
    } else if (src.length === totalPixels) {
      for (let i = 0, j = 0; i < src.length; i++, j += 4) {
        rgba[j] = src[i];
        rgba[j + 1] = src[i];
        rgba[j + 2] = src[i];
        rgba[j + 3] = 255;
      }
    } else {
      return null;
    }

    const imageData = new ImageData(rgba, width, height);
    ctx.putImageData(imageData, 0, 0);
  } else {
    return null;
  }

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/jpeg", 0.92)
  );
  if (!blob) return null;
  return { blob, width, height };
}

function parseCardTextBlock(lines: string[], fallbackIndex: number) {
  const joined = lines.join(" ").replace(/\s+/g, " ").trim();

  // 1. 尺寸：52□18-140 / 54-16-145
  let lens_width: number | null = null;
  let bridge_width: number | null = null;
  let temple_length: number | null = null;
  const dimMatch = joined.match(/(\d{2})\s*[□口\-\/]\s*(\d{2})\s*[-–—\/]\s*(\d{3})/);
  if (dimMatch) {
    lens_width = Number(dimMatch[1]);
    bridge_width = Number(dimMatch[2]);
    temple_length = Number(dimMatch[3]);
  }

  // 2. 批发价 & 零售价
  let wholesale_price: number | null = null;
  let retail_price: number | null = null;

  const wholesaleMatch = joined.match(/批发价\s*[:：]?\s*[¥￥]?\s*([\d,]+(?:\.\d+)?)/);
  if (wholesaleMatch) {
    wholesale_price = Number(wholesaleMatch[1].replace(/,/g, ""));
  }

  const retailMatch = joined.match(/(?:建议)?零售价\s*[:：]?\s*[¥￥]?\s*([\d,]+(?:\.\d+)?)/);
  if (retailMatch) {
    retail_price = Number(retailMatch[1].replace(/,/g, ""));
  } else if (!wholesaleMatch) {
    const fallbackPrice = joined.match(/[¥￥]\s*([\d,]+(?:\.\d+)?)/);
    if (fallbackPrice) {
      retail_price = Number(fallbackPrice[1].replace(/,/g, ""));
    }
  }

  // 3. 型号：通常位于卡片第一行或包含字母+数字（排除尺寸与价格）
  let model_number = `PDF-${fallbackIndex}`;
  for (const line of lines) {
    const cleanLine = line.trim();
    if (!cleanLine || /批发价|零售价|¥|￥|□/.test(cleanLine)) continue;
    const mMatch = cleanLine.match(/\b([A-Z]{1,5}[-]?\d{2,5}[A-Z0-9-]*)\b/i);
    if (mMatch) {
      model_number = mMatch[1];
      break;
    }
  }
  if (model_number.startsWith("PDF-") && lines[0]) {
    const firstToken = lines[0].trim().split(/\s+/)[0];
    if (firstToken && firstToken.length <= 24) {
      model_number = firstToken;
    }
  }

  // 4. 色号 & 颜色名称
  let color_code: string | null = null;
  let color_name: string | null = null;
  const colorCodeMatch = joined.match(/\b(C\d{1,3}|Col\.?\d{1,3}|BK|BR|GR|GD|SV|BL)\b/i);
  if (colorCodeMatch) {
    color_code = colorCodeMatch[1].toUpperCase();
  }

  const knownColor = joined.match(
    /(亮黑|枪灰|玳瑁色?|深蓝|金色|银色|粉色|酒红色|绿色|棕色|渐变色|蓝灰渐变|グレーグラデーション|ブラック|ブラウン|デミ)/
  );
  if (knownColor) {
    color_name = knownColor[1];
  }

  // 5. 材质
  let material: string | null = null;
  const matMatch = joined.match(/(纯钛|β钛|钛金属|板材\+钛|板材|赛璐珞|金属合金|TR90|不锈钢)(?:\s*\([^)]+\))?/);
  if (matMatch) {
    material = matMatch[0];
  }

  return {
    model_number,
    brand: null as string | null,
    color_code,
    color_name,
    lens_width,
    bridge_width,
    temple_length,
    material,
    wholesale_price,
    retail_price,
    rawText: joined,
  };
}

/**
 * 解析旧版 PDF 画册，提取内嵌眼镜图片与网格文字参数
 */
export async function parseCatalogPdf(
  file: File,
  onProgress?: (text: string) => void
): Promise<ParsedPdfFrameItem[]> {
  onProgress?.("正在加载 PDF 解析引擎...");
  const pdfjsLib = await import("pdfjs-dist");
  pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdfDoc = await loadingTask.promise;

  const results: ParsedPdfFrameItem[] = [];
  let itemCounter = 1;

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    onProgress?.(`正在解析第 ${pageNum} / ${pdfDoc.numPages} 页...`);
    const page = await pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1 });
    const pageWidth = viewport.width;
    const pageHeight = viewport.height;

    // 触发轻量离屏渲染以确保 page.objs 中的图片资源完全解码
    const renderViewport = page.getViewport({ scale: 0.4 });
    const dummyCanvas = document.createElement("canvas");
    dummyCanvas.width = Math.max(1, Math.floor(renderViewport.width));
    dummyCanvas.height = Math.max(1, Math.floor(renderViewport.height));
    const dummyCtx = dummyCanvas.getContext("2d");
    if (dummyCtx) {
      await page.render({
        canvasContext: dummyCtx,
        viewport: renderViewport,
        canvas: dummyCanvas,
      }).promise;
    }

    const opList = await page.getOperatorList();
    const OPS = pdfjsLib.OPS;

    let ctm = [1, 0, 0, 1, 0, 0];
    const ctmStack: number[][] = [];
    const imageBoxes: ExtractedImageBox[] = [];
    const seenObjIds = new Set<string>();

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const args = opList.argsArray[i];

      if (fn === OPS.save) {
        ctmStack.push([...ctm]);
      } else if (fn === OPS.restore) {
        ctm = ctmStack.pop() || [1, 0, 0, 1, 0, 0];
      } else if (fn === OPS.transform && Array.isArray(args)) {
        ctm = multiplyMatrices(ctm, args as number[]);
      } else if (
        fn === OPS.paintImageXObject ||
        fn === OPS.paintImageXObjectRepeat
      ) {
        const objId = String(args?.[0] ?? "");
        const w = Math.abs(ctm[0]);
        const h = Math.abs(ctm[3]);
        const x = ctm[0] >= 0 ? ctm[4] : ctm[4] + ctm[0];
        const y = ctm[3] >= 0 ? ctm[5] : ctm[5] + ctm[3];

        // 过滤极小图标，且去重同页同 objId
        if (objId && w > 45 && h > 25 && !seenObjIds.has(`${objId}-${Math.round(x)}-${Math.round(y)}`)) {
          seenObjIds.add(`${objId}-${Math.round(x)}-${Math.round(y)}`);
          imageBoxes.push({
            objId,
            cx: x + w / 2,
            cy: y + h / 2,
            w,
            h,
          });
        }
      }
    }

    if (imageBoxes.length === 0) continue;

    // 获取本页文字及其坐标
    const textContent = await page.getTextContent();
    const tokens: TextToken[] = [];
    for (const item of textContent.items) {
      if ("str" in item && item.str.trim()) {
        const tx = item.transform[4];
        const ty = item.transform[5];
        // 排除最顶部页眉与最底部页脚
        if (ty < pageHeight * 0.94 && ty > pageHeight * 0.04) {
          tokens.push({ str: item.str, x: tx, y: ty });
        }
      }
    }

    // 按左/右列分组，每列内按从上到下（Y 降序）排序
    const midX = pageWidth / 2;
    const leftCol = imageBoxes.filter((b) => b.cx < midX).sort((a, b) => b.cy - a.cy);
    const rightCol = imageBoxes.filter((b) => b.cx >= midX).sort((a, b) => b.cy - a.cy);

    const processColumn = async (colBoxes: ExtractedImageBox[], isLeft: boolean) => {
      for (let idx = 0; idx < colBoxes.length; idx++) {
        const box = colBoxes[idx];
        const upperLimit =
          idx === 0 ? pageHeight * 0.94 : (colBoxes[idx - 1].cy + box.cy) / 2;
        const lowerLimit =
          idx === colBoxes.length - 1 ? pageHeight * 0.04 : (box.cy + colBoxes[idx + 1].cy) / 2;

        // 提取图像对象
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const imgObj = await new Promise<any>((resolve) => {
          const timeout = setTimeout(() => resolve(null), 1500);
          try {
            if (page.objs.has(box.objId)) {
              clearTimeout(timeout);
              resolve(page.objs.get(box.objId));
            } else {
              page.objs.get(box.objId, (obj: unknown) => {
                clearTimeout(timeout);
                resolve(obj);
              });
            }
          } catch {
            clearTimeout(timeout);
            resolve(null);
          }
        });

        const converted = await pdfImageObjToBlob(imgObj);
        if (!converted) continue;

        // 匹配同列、同卡片 Y 区间内的文字
        const cardTokens = tokens
          .filter(
            (t) =>
              (isLeft ? t.x < midX : t.x >= midX) &&
              t.y <= upperLimit &&
              t.y >= lowerLimit
          )
          .sort((a, b) => {
            if (Math.abs(b.y - a.y) > 4) return b.y - a.y;
            return a.x - b.x;
          });

        // 按 Y 聚合为行
        const lines: string[] = [];
        let currentLineY: number | null = null;
        let currentLineTokens: string[] = [];
        for (const t of cardTokens) {
          if (currentLineY === null || Math.abs(currentLineY - t.y) <= 5) {
            currentLineY = currentLineY ?? t.y;
            currentLineTokens.push(t.str);
          } else {
            lines.push(currentLineTokens.join(" "));
            currentLineY = t.y;
            currentLineTokens = [t.str];
          }
        }
        if (currentLineTokens.length > 0) {
          lines.push(currentLineTokens.join(" "));
        }

        const parsed = parseCardTextBlock(lines, itemCounter);
        const imageFile = new File(
          [converted.blob],
          `${parsed.model_number || "pdf-frame"}-p${pageNum}-${itemCounter}.jpg`,
          { type: "image/jpeg" }
        );

        results.push({
          tempId: `pdf-${pageNum}-${itemCounter}-${Math.random().toString(36).slice(2, 6)}`,
          selected: true,
          pageNumber: pageNum,
          previewUrl: URL.createObjectURL(converted.blob),
          imageFile,
          ...parsed,
        });
        itemCounter++;
      }
    };

    await processColumn(leftCol, true);
    await processColumn(rightCol, false);
  }

  return results;
}

/**
 * 上传确认导入的 PDF 解析图片到 Supabase Storage
 */
export async function uploadPdfFrameImage(file: File): Promise<string> {
  return compressAndUploadFrame(file, "catalog");
}
