import imageCompression from "browser-image-compression";
import * as XLSX from "xlsx";
import { supabase } from "./supabase";

export interface ParsedFilename {
  model_number: string;
  color_code: string;
}

/**
 * 智能解析文件名：去掉后缀后按 - 或 _ 分割
 * 例：TF5001-C1.jpg -> model_number = "TF5001", color_code = "C1"
 *     TF-5001-C1.jpg -> model_number = "TF-5001", color_code = "C1"
 *     TF5001.jpg -> model_number = "TF5001", color_code = ""
 */
export function parseFrameFilename(filename: string): ParsedFilename {
  const baseName = filename.replace(/\.[^/.]+$/, "").trim();
  if (!baseName) {
    return { model_number: "UNNAMED", color_code: "" };
  }
  const parts = baseName.split(/[-_]+/).filter(Boolean);
  if (parts.length <= 1) {
    return { model_number: baseName, color_code: "" };
  }
  if (parts.length === 2) {
    return { model_number: parts[0], color_code: parts[1] };
  }
  return {
    model_number: parts.slice(0, -1).join("-"),
    color_code: parts[parts.length - 1],
  };
}

/**
 * 浏览器端压缩图片并上传至 Supabase Storage `frames` 桶
 */
export async function compressAndUploadFrame(
  file: File,
  userId: string
): Promise<string> {
  const compressed = await imageCompression(file, {
    maxWidthOrHeight: 1200,
    maxSizeMB: 0.25,
    useWebWorker: true,
    initialQuality: 0.88,
  });

  const extMatch = file.name.match(/\.([^/.]+)$/);
  const ext = extMatch ? extMatch[1].toLowerCase() : "jpg";
  const safeExt = ["jpg", "jpeg", "png", "webp"].includes(ext) ? ext : "jpg";
  const uniqueName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${safeExt}`;
  const filePath = `${userId}/${uniqueName}`;

  const { error: uploadError } = await supabase.storage
    .from("frames")
    .upload(filePath, compressed, {
      contentType: compressed.type || `image/${safeExt === "jpg" ? "jpeg" : safeExt}`,
      upsert: false,
    });

  if (uploadError) {
    throw uploadError;
  }

  const { data } = supabase.storage.from("frames").getPublicUrl(filePath);
  return data.publicUrl;
}

export const EXCEL_HEADERS = [
  "型号(model_number)",
  "品牌系列(brand)",
  "色号(color_code)",
  "颜色名称(color_name)",
  "镜框宽(lens_width)",
  "鼻梁宽(bridge_width)",
  "镜腿长(temple_length)",
  "材质(material)",
  "批发价(wholesale_price)",
  "零售价(retail_price)",
] as const;

export function downloadExcelTemplate() {
  const sampleRows = [
    {
      "型号(model_number)": "TF5001",
      "品牌系列(brand)": "TOM SERIES",
      "色号(color_code)": "C1",
      "颜色名称(color_name)": "亮黑",
      "镜框宽(lens_width)": 52,
      "鼻梁宽(bridge_width)": 18,
      "镜腿长(temple_length)": 140,
      "材质(material)": "纯钛",
      "批发价(wholesale_price)": 120,
      "零售价(retail_price)": 398,
    },
    {
      "型号(model_number)": "TF5001",
      "品牌系列(brand)": "TOM SERIES",
      "色号(color_code)": "C2",
      "颜色名称(color_name)": "枪灰",
      "镜框宽(lens_width)": 52,
      "鼻梁宽(bridge_width)": 18,
      "镜腿长(temple_length)": 140,
      "材质(material)": "纯钛",
      "批发价(wholesale_price)": 120,
      "零售价(retail_price)": 398,
    },
  ];

  const worksheet = XLSX.utils.json_to_sheet(sampleRows, {
    header: [...EXCEL_HEADERS],
  });
  worksheet["!cols"] = [
    { wch: 20 },
    { wch: 18 },
    { wch: 16 },
    { wch: 18 },
    { wch: 18 },
    { wch: 18 },
    { wch: 18 },
    { wch: 14 },
    { wch: 20 },
    { wch: 20 },
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, "眼镜架参数模板");
  XLSX.writeFile(workbook, "eyewear_catalog_template.xlsx");
}

export interface ExcelFrameRow {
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
}

function getCellString(row: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const val = row[key];
    if (val !== undefined && val !== null && String(val).trim() !== "") {
      return String(val).trim();
    }
  }
  return null;
}

function getCellNumber(row: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const val = row[key];
    if (val !== undefined && val !== null && String(val).trim() !== "") {
      const num = Number(val);
      if (!Number.isNaN(num)) return num;
    }
  }
  return null;
}

export async function parseExcelFile(file: File): Promise<ExcelFrameRow[]> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: "array" });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];

  const worksheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(worksheet, {
    defval: "",
  });

  const parsed: ExcelFrameRow[] = [];
  for (const row of rawRows) {
    const model_number = getCellString(row, [
      "型号(model_number)",
      "model_number",
      "型号",
    ]);
    if (!model_number) continue;

    parsed.push({
      model_number,
      brand: getCellString(row, ["品牌系列(brand)", "brand", "品牌系列", "品牌"]),
      color_code: getCellString(row, ["色号(color_code)", "color_code", "色号"]),
      color_name: getCellString(row, ["颜色名称(color_name)", "color_name", "颜色名称", "颜色"]),
      lens_width: getCellNumber(row, ["镜框宽(lens_width)", "lens_width", "镜框宽"]),
      bridge_width: getCellNumber(row, ["鼻梁宽(bridge_width)", "bridge_width", "鼻梁宽"]),
      temple_length: getCellNumber(row, ["镜腿长(temple_length)", "temple_length", "镜腿长"]),
      material: getCellString(row, ["材质(material)", "material", "材质"]),
      wholesale_price: getCellNumber(row, ["批发价(wholesale_price)", "wholesale_price", "批发价"]),
      retail_price: getCellNumber(row, ["零售价(retail_price)", "retail_price", "零售价"]),
    });
  }

  return parsed;
}
