"use client";

import { useState, useRef, useMemo } from "react";
import {
  UploadCloud,
  Download,
  FileSpreadsheet,
  Search,
  Trash2,
  Save,
  ImagePlus,
  X,
  Check,
  Loader2,
  AlertTriangle,
  Eye,
  ScanLine,
  Scissors,
  FileUp,
} from "lucide-react";
import { supabase, type EyewearFrame, type EyewearFrameInsert } from "@/lib/supabase";
import {
  parseFrameFilename,
  compressAndUploadFrame,
  downloadExcelTemplate,
  parseExcelFile,
  type ExcelFrameRow,
} from "@/lib/eyewear-utils";
import {
  processOfficialScreenshot,
  cropLeftProductImage,
  trimImageByRatios,
  loadImageFromUrl,
  canvasToFile,
} from "@/lib/screenshot-importer";
import {
  parseCatalogPdf,
  uploadPdfFrameImage,
  type ParsedPdfFrameItem,
} from "@/lib/pdf-importer";

interface FrameManagerViewProps {
  frames: EyewearFrame[];
  loading: boolean;
  onRefresh: () => Promise<void>;
}

interface UploadProgress {
  total: number;
  completed: number;
  failed: number;
  active: boolean;
}

export function FrameManagerView({
  frames,
  loading,
  onRefresh,
}: FrameManagerViewProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<UploadProgress>({
    total: 0,
    completed: 0,
    failed: 0,
    active: false,
  });
  const [statusBanner, setStatusBanner] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [draftEdits, setDraftEdits] = useState<Record<string, Partial<EyewearFrame>>>({});
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const [deletingBatch, setDeletingBatch] = useState(false);

  const [unmatchedExcelRows, setUnmatchedExcelRows] = useState<ExcelFrameRow[]>([]);
  const [importingExcel, setImportingExcel] = useState(false);

  const [previewFrame, setPreviewFrame] = useState<EyewearFrame | null>(null);
  const [replacingImageId, setReplacingImageId] = useState<string | null>(null);

  const [screenshotImporting, setScreenshotImporting] = useState(false);
  const [screenshotStatus, setScreenshotStatus] = useState<string>("");

  const [trimFrame, setTrimFrame] = useState<EyewearFrame | null>(null);
  const [trimRightKeep, setTrimRightKeep] = useState(85);
  const [trimBottomKeep, setTrimBottomKeep] = useState(85);
  const [trimPreviewUrl, setTrimPreviewUrl] = useState<string | null>(null);
  const [trimImgEl, setTrimImgEl] = useState<HTMLImageElement | null>(null);
  const [trimCanvasRef, setTrimCanvasRef] = useState<HTMLCanvasElement | null>(null);
  const [trimLoading, setTrimLoading] = useState(false);
  const [trimSaving, setTrimSaving] = useState(false);

  const [pdfParsing, setPdfParsing] = useState(false);
  const [pdfParseStatus, setPdfParseStatus] = useState("");
  const [pdfPreviewItems, setPdfPreviewItems] = useState<ParsedPdfFrameItem[]>([]);
  const [pdfImporting, setPdfImporting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const screenshotInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const excelInputRef = useRef<HTMLInputElement>(null);
  const replaceImageInputRef = useRef<HTMLInputElement>(null);
  const replaceTargetIdRef = useRef<string | null>(null);

  const filteredFrames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return frames;
    return frames.filter(
      (f) =>
        f.model_number.toLowerCase().includes(q) ||
        (f.brand ?? "").toLowerCase().includes(q) ||
        (f.color_code ?? "").toLowerCase().includes(q) ||
        (f.color_name ?? "").toLowerCase().includes(q)
    );
  }, [frames, searchQuery]);

  // 批量压缩并上传图片
  const handleBatchImageUpload = async (fileList: FileList | File[]) => {
    const validFiles = Array.from(fileList).filter((file) =>
      ["image/jpeg", "image/png", "image/webp", "image/jpg"].includes(file.type.toLowerCase()) ||
      /\.(jpe?g|png|webp)$/i.test(file.name)
    );

    if (validFiles.length === 0) {
      setStatusBanner({
        type: "error",
        text: "未检测到支持的 JPG / PNG / WebP 图片文件。",
      });
      return;
    }

    setStatusBanner(null);
    setUploadProgress({
      total: validFiles.length,
      completed: 0,
      failed: 0,
      active: true,
    });

    const maxSortOrder = frames.reduce(
      (max, item) => Math.max(max, item.sort_order ?? 0),
      0
    );

    const inserts: EyewearFrameInsert[] = [];
    let completed = 0;
    let failed = 0;

    // 并发控制：每次并发 4 张压缩上传，兼顾数百张图的速度与浏览器内存
    const CONCURRENCY = 4;
    let cursor = 0;

    const worker = async () => {
      while (cursor < validFiles.length) {
        const index = cursor++;
        const file = validFiles[index];
        try {
          const publicUrl = await compressAndUploadFrame(file, "catalog");
          const { model_number, color_code } = parseFrameFilename(file.name);
          inserts.push({
            user_id: null,
            model_number,
            brand: null,
            color_code: color_code || null,
            color_name: null,
            lens_width: null,
            bridge_width: null,
            temple_length: null,
            material: null,
            wholesale_price: null,
            retail_price: null,
            image_url: publicUrl,
            sort_order: maxSortOrder + index + 1,
          });
        } catch (err) {
          console.error("Upload failed for", file.name, err);
          failed++;
        } finally {
          completed++;
          setUploadProgress({
            total: validFiles.length,
            completed,
            failed,
            active: true,
          });
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, validFiles.length) }, () => worker())
    );

    // 批量分片写入 Supabase 数据库
    let dbErrorMsg: string | null = null;
    if (inserts.length > 0) {
      const CHUNK_SIZE = 50;
      for (let i = 0; i < inserts.length; i += CHUNK_SIZE) {
        const chunk = inserts.slice(i, i + CHUNK_SIZE);
        const { error } = await supabase.from("eyewear_frames").insert(chunk);
        if (error) {
          dbErrorMsg = error.message;
          break;
        }
      }
    }

    setUploadProgress((prev) => ({ ...prev, active: false }));
    await onRefresh();

    if (dbErrorMsg) {
      setStatusBanner({
        type: "error",
        text: `部分或全部数据写入数据库失败：${dbErrorMsg}`,
      });
    } else {
      setStatusBanner({
        type: failed > 0 ? "info" : "success",
        text: `批量处理完成：成功上传 ${inserts.length} 张图片${
          failed > 0 ? `，失败 ${failed} 张` : ""
        }。`,
      });
    }
  };

  // 官网详情截图智能导入（自动裁剪左半图 + OCR 识别右半参数与日元换算）
  const handleScreenshotImport = async (fileList: FileList | File[]) => {
    const validFiles = Array.from(fileList).filter(
      (file) =>
        ["image/jpeg", "image/png", "image/webp", "image/jpg"].includes(
          file.type.toLowerCase()
        ) || /\.(jpe?g|png|webp)$/i.test(file.name)
    );

    if (validFiles.length === 0) {
      setStatusBanner({
        type: "error",
        text: "请选择 PNG / JPG / WebP 格式的官网详情截图。",
      });
      return;
    }

    setScreenshotImporting(true);
    setStatusBanner(null);

    const maxSortOrder = frames.reduce(
      (max, item) => Math.max(max, item.sort_order ?? 0),
      0
    );

    const inserts: EyewearFrameInsert[] = [];
    const summaries: string[] = [];
    let failed = 0;
    let repairedCount = 0;

    for (let i = 0; i < validFiles.length; i++) {
      const file = validFiles[i];
      try {
        const extracted = await processOfficialScreenshot(file, (msg) => {
          setScreenshotStatus(`(${i + 1}/${validFiles.length}) ${msg}`);
        });

        if (extracted.edge_repaired) {
          repairedCount++;
        }

        inserts.push({
          user_id: null,
          model_number: extracted.model_number,
          brand: extracted.brand,
          color_code: extracted.color_code,
          color_name: extracted.color_name,
          lens_width: extracted.lens_width,
          bridge_width: extracted.bridge_width,
          temple_length: extracted.temple_length,
          material: extracted.material,
          wholesale_price: null,
          retail_price: extracted.retail_price,
          image_url: extracted.image_url,
          sort_order: maxSortOrder + i + 1,
        });

        const dimText =
          extracted.lens_width && extracted.bridge_width && extracted.temple_length
            ? `${extracted.lens_width}□${extracted.bridge_width}-${extracted.temple_length}`
            : "尺寸待补充";
        const priceText =
          extracted.retail_price !== null ? `¥${extracted.retail_price}` : "价格待补充";
        summaries.push(`${extracted.model_number}（${dimText}，零售价 ${priceText}）`);
      } catch (err) {
        console.error("Screenshot import failed:", file.name, err);
        failed++;
      }
    }

    if (inserts.length > 0) {
      const { error } = await supabase.from("eyewear_frames").insert(inserts);
      if (error) {
        setStatusBanner({
          type: "error",
          text: `截图已裁剪上传，但写入数据库失败：${error.message}`,
        });
        setScreenshotImporting(false);
        setScreenshotStatus("");
        return;
      }
    }

    await onRefresh();
    setScreenshotImporting(false);
    setScreenshotStatus("");

    if (inserts.length > 0) {
      setStatusBanner({
        type: failed > 0 ? "info" : "success",
        text: `官网截图智能导入成功（${inserts.length} 款）：${summaries.join("；")}。${
          repairedCount > 0
            ? `已自动检测并修复边缘残留（${repairedCount} 张）。`
            : "已自动裁剪隐藏右侧文字与日元原价。"
        }${failed > 0 ? ` 另有 ${failed} 张处理失败。` : ""}`,
      });
    } else {
      setStatusBanner({
        type: "error",
        text: "官网截图导入失败，请确认图片格式或网络状态后重试。",
      });
    }
  };

  // Excel 上传与批量匹配更新
  const handleExcelUpload = async (file: File) => {
    setImportingExcel(true);
    setStatusBanner(null);
    setUnmatchedExcelRows([]);

    try {
      const rows = await parseExcelFile(file);
      if (rows.length === 0) {
        setStatusBanner({
          type: "error",
          text: "Excel 文件中未解析到有效数据，请检查表头是否包含「型号(model_number)」。",
        });
        return;
      }

      let updatedCount = 0;
      const unmatched: ExcelFrameRow[] = [];

      for (const row of rows) {
        const rowModel = row.model_number.trim().toLowerCase();
        const rowColor = (row.color_code ?? "").trim().toLowerCase();

        const matches = frames.filter((f) => {
          const sameModel = f.model_number.trim().toLowerCase() === rowModel;
          if (!sameModel) return false;
          if (rowColor) {
            return (f.color_code ?? "").trim().toLowerCase() === rowColor;
          }
          return true;
        });

        if (matches.length === 0) {
          unmatched.push(row);
          continue;
        }

        for (const match of matches) {
          const updatePayload: Record<string, string | number | null> = {};
          if (row.brand !== null) updatePayload.brand = row.brand;
          if (row.color_code !== null) updatePayload.color_code = row.color_code;
          if (row.color_name !== null) updatePayload.color_name = row.color_name;
          if (row.lens_width !== null) updatePayload.lens_width = row.lens_width;
          if (row.bridge_width !== null) updatePayload.bridge_width = row.bridge_width;
          if (row.temple_length !== null) updatePayload.temple_length = row.temple_length;
          if (row.material !== null) updatePayload.material = row.material;
          if (row.wholesale_price !== null) updatePayload.wholesale_price = row.wholesale_price;
          if (row.retail_price !== null) updatePayload.retail_price = row.retail_price;

          if (Object.keys(updatePayload).length > 0) {
            const { error } = await supabase
              .from("eyewear_frames")
              .update(updatePayload)
              .eq("id", match.id);
            if (!error) updatedCount++;
          }
        }
      }

      await onRefresh();
      if (unmatched.length > 0) {
        setUnmatchedExcelRows(unmatched);
      }

      setStatusBanner({
        type: "success",
        text: `Excel 导入完成：已匹配并更新 ${updatedCount} 条记录${
          unmatched.length > 0
            ? `；另有 ${unmatched.length} 条新型号暂未匹配到图片。`
            : "。"
        }`,
      });
    } catch (err) {
      setStatusBanner({
        type: "error",
        text: err instanceof Error ? `Excel 解析失败：${err.message}` : "Excel 解析失败。",
      });
    } finally {
      setImportingExcel(false);
    }
  };

  // 为 Excel 中未匹配的新型号创建默认占位图记录
  const handleCreateUnmatchedRecords = async () => {
    if (unmatchedExcelRows.length === 0) return;

    setImportingExcel(true);
    try {
      const maxSort = frames.reduce((m, item) => Math.max(m, item.sort_order ?? 0), 0);
      const inserts: EyewearFrameInsert[] = unmatchedExcelRows.map((row, idx) => ({
        user_id: null,
        model_number: row.model_number,
        brand: row.brand,
        color_code: row.color_code,
        color_name: row.color_name,
        lens_width: row.lens_width,
        bridge_width: row.bridge_width,
        temple_length: row.temple_length,
        material: row.material,
        wholesale_price: row.wholesale_price,
        retail_price: row.retail_price,
        image_url: "/placeholder-frame.svg",
        sort_order: maxSort + idx + 1,
      }));

      const { error } = await supabase.from("eyewear_frames").insert(inserts);
      if (error) throw error;

      const createdCount = inserts.length;
      setUnmatchedExcelRows([]);
      await onRefresh();
      setStatusBanner({
        type: "success",
        text: `已为 ${createdCount} 条新型号创建记录（使用默认占位图），后续可随时点击缩略图替换真实产品图。`,
      });
    } catch (err) {
      setStatusBanner({
        type: "error",
        text: err instanceof Error ? `创建记录失败：${err.message}` : "创建记录失败。",
      });
    } finally {
      setImportingExcel(false);
    }
  };

  // 行内编辑状态更新
  const updateDraftField = (
    id: string,
    field: keyof EyewearFrame,
    value: string | number | null
  ) => {
    setDraftEdits((prev) => ({
      ...prev,
      [id]: {
        ...prev[id],
        [field]: value,
      },
    }));
  };

  const getFieldValue = <K extends keyof EyewearFrame>(
    frame: EyewearFrame,
    field: K
  ): EyewearFrame[K] => {
    const draft = draftEdits[frame.id];
    if (draft && field in draft) {
      return draft[field] as EyewearFrame[K];
    }
    return frame[field];
  };

  const handleSaveRow = async (frame: EyewearFrame) => {
    const draft = draftEdits[frame.id];
    if (!draft || Object.keys(draft).length === 0) return;

    setSavingIds((prev) => new Set(prev).add(frame.id));
    try {
      const { error } = await supabase
        .from("eyewear_frames")
        .update(draft)
        .eq("id", frame.id);

      if (error) throw error;

      setDraftEdits((prev) => {
        const next = { ...prev };
        delete next[frame.id];
        return next;
      });
      setSavedIds((prev) => new Set(prev).add(frame.id));
      setTimeout(() => {
        setSavedIds((prev) => {
          const next = new Set(prev);
          next.delete(frame.id);
          return next;
        });
      }, 1800);

      await onRefresh();
    } catch (err) {
      setStatusBanner({
        type: "error",
        text: err instanceof Error ? `保存失败：${err.message}` : "保存失败。",
      });
    } finally {
      setSavingIds((prev) => {
        const next = new Set(prev);
        next.delete(frame.id);
        return next;
      });
    }
  };

  // 替换单行图片
  const handleReplaceImage = async (file: File) => {
    const targetId = replaceTargetIdRef.current;
    if (!targetId) return;

    setReplacingImageId(targetId);
    try {
      const newUrl = await compressAndUploadFrame(file, "catalog");
      const { error } = await supabase
        .from("eyewear_frames")
        .update({ image_url: newUrl })
        .eq("id", targetId);
      if (error) throw error;

      await onRefresh();
      setStatusBanner({
        type: "success",
        text: "产品图片已压缩并替换更新。",
      });
    } catch (err) {
      setStatusBanner({
        type: "error",
        text: err instanceof Error ? `替换图片失败：${err.message}` : "替换图片失败。",
      });
    } finally {
      setReplacingImageId(null);
      replaceTargetIdRef.current = null;
    }
  };

  // 打开“一键修边 / 手动裁切”弹窗
  const openTrimModal = async (frame: EyewearFrame) => {
    if (!frame.image_url || frame.image_url.startsWith("/")) {
      setStatusBanner({
        type: "info",
        text: "该记录当前使用默认占位图，请先上传真实产品图。",
      });
      return;
    }
    setTrimFrame(frame);
    setTrimRightKeep(88);
    setTrimBottomKeep(88);
    setTrimPreviewUrl(null);
    setTrimImgEl(null);
    setTrimCanvasRef(null);
    setTrimLoading(true);

    try {
      const img = await loadImageFromUrl(frame.image_url);
      setTrimImgEl(img);
      const { canvas } = trimImageByRatios(img, 88, 88);
      setTrimCanvasRef(canvas);
      setTrimPreviewUrl(canvas.toDataURL("image/jpeg", 0.9));
    } catch (err) {
      setStatusBanner({
        type: "error",
        text:
          err instanceof Error
            ? `加载图片进行修边失败：${err.message}`
            : "加载图片进行修边失败，请确认存储桶允许跨域访问。",
      });
      setTrimFrame(null);
    } finally {
      setTrimLoading(false);
    }
  };

  const applySmartAutoTrim = async () => {
    if (!trimImgEl) return;
    const { canvas, repaired } = await cropLeftProductImage(trimImgEl);
    setTrimCanvasRef(canvas);
    setTrimPreviewUrl(canvas.toDataURL("image/jpeg", 0.9));
    if (repaired) {
      setStatusBanner({
        type: "success",
        text: "已自动检测并修复边缘残留，请确认预览后保存。",
      });
    }
  };

  const handleTrimSliderChange = (nextRight: number, nextBottom: number) => {
    setTrimRightKeep(nextRight);
    setTrimBottomKeep(nextBottom);
    if (!trimImgEl) return;
    const { canvas } = trimImageByRatios(trimImgEl, nextRight, nextBottom);
    setTrimCanvasRef(canvas);
    setTrimPreviewUrl(canvas.toDataURL("image/jpeg", 0.9));
  };

  const handleSaveTrimmedImage = async () => {
    if (!trimFrame || !trimCanvasRef) return;
    setTrimSaving(true);
    try {
      const file = await canvasToFile(trimCanvasRef, `${trimFrame.model_number}-trimmed.jpg`);
      const newUrl = await compressAndUploadFrame(file, "catalog");
      const { error } = await supabase
        .from("eyewear_frames")
        .update({ image_url: newUrl })
        .eq("id", trimFrame.id);
      if (error) throw error;

      setTrimFrame(null);
      await onRefresh();
      setStatusBanner({
        type: "success",
        text: `已更新 ${trimFrame.model_number} 的修边后纯净产品图。`,
      });
    } catch (err) {
      setStatusBanner({
        type: "error",
        text: err instanceof Error ? `保存修边图片失败：${err.message}` : "保存失败。",
      });
    } finally {
      setTrimSaving(false);
    }
  };

  // 导入旧版 PDF 画册：解析并弹出确认列表
  const handlePdfSelect = async (file: File) => {
    setPdfParsing(true);
    setPdfParseStatus("正在读取 PDF 文件...");
    setStatusBanner(null);
    try {
      const items = await parseCatalogPdf(file, (msg) => setPdfParseStatus(msg));
      if (items.length === 0) {
        setStatusBanner({
          type: "info",
          text: "未在 PDF 中检测到可提取的眼镜产品图片，请确认上传的是本系统导出的清晰 PDF 画册。",
        });
      } else {
        setPdfPreviewItems(items);
      }
    } catch (err) {
      setStatusBanner({
        type: "error",
        text: err instanceof Error ? `PDF 解析失败：${err.message}` : "PDF 解析失败。",
      });
    } finally {
      setPdfParsing(false);
      setPdfParseStatus("");
    }
  };

  const closePdfModal = () => {
    pdfPreviewItems.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    setPdfPreviewItems([]);
  };

  const updatePdfPreviewItem = (
    tempId: string,
    patch: Partial<ParsedPdfFrameItem>
  ) => {
    setPdfPreviewItems((prev) =>
      prev.map((item) => (item.tempId === tempId ? { ...item, ...patch } : item))
    );
  };

  const handleConfirmPdfImport = async () => {
    const selectedItems = pdfPreviewItems.filter((item) => item.selected);
    if (selectedItems.length === 0) return;

    setPdfImporting(true);
    try {
      const maxSortOrder = frames.reduce(
        (max, item) => Math.max(max, item.sort_order ?? 0),
        0
      );

      const inserts: EyewearFrameInsert[] = new Array(selectedItems.length);
      let cursor = 0;
      const CONCURRENCY = 4;

      const worker = async () => {
        while (cursor < selectedItems.length) {
          const idx = cursor++;
          const item = selectedItems[idx];
          const imageUrl = await uploadPdfFrameImage(item.imageFile);
          inserts[idx] = {
            user_id: null,
            model_number: item.model_number.trim() || `PDF-${idx + 1}`,
            brand: item.brand,
            color_code: item.color_code,
            color_name: item.color_name,
            lens_width: item.lens_width,
            bridge_width: item.bridge_width,
            temple_length: item.temple_length,
            material: item.material,
            wholesale_price: item.wholesale_price,
            retail_price: item.retail_price,
            image_url: imageUrl,
            sort_order: maxSortOrder + idx + 1,
          };
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, selectedItems.length) }, () => worker())
      );

      const CHUNK_SIZE = 50;
      for (let i = 0; i < inserts.length; i += CHUNK_SIZE) {
        const chunk = inserts.slice(i, i + CHUNK_SIZE);
        const { error } = await supabase.from("eyewear_frames").insert(chunk);
        if (error) throw error;
      }

      closePdfModal();
      await onRefresh();
      setStatusBanner({
        type: "success",
        text: `已成功从旧版 PDF 画册追加导入 ${inserts.length} 款眼镜架，原有新品已完整保留。`,
      });
    } catch (err) {
      setStatusBanner({
        type: "error",
        text: err instanceof Error ? `PDF 追加导入失败：${err.message}` : "PDF 追加导入失败。",
      });
    } finally {
      setPdfImporting(false);
    }
  };

  // 批量删除
  const handleBatchDelete = async () => {
    if (selectedIds.size === 0) return;
    if (!window.confirm(`确定要删除选中的 ${selectedIds.size} 条眼镜架记录吗？此操作不可撤销。`)) {
      return;
    }

    setDeletingBatch(true);
    try {
      const idsToDelete = Array.from(selectedIds);
      const { error } = await supabase
        .from("eyewear_frames")
        .delete()
        .in("id", idsToDelete);
      if (error) throw error;

      setSelectedIds(new Set());
      await onRefresh();
      setStatusBanner({
        type: "success",
        text: `已成功删除 ${idsToDelete.length} 条记录。`,
      });
    } catch (err) {
      setStatusBanner({
        type: "error",
        text: err instanceof Error ? `删除失败：${err.message}` : "删除失败。",
      });
    } finally {
      setDeletingBatch(false);
    }
  };

  const toggleSelectAll = () => {
    if (
      filteredFrames.length > 0 &&
      filteredFrames.every((f) => selectedIds.has(f.id))
    ) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredFrames.map((f) => f.id)));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const progressPercent =
    uploadProgress.total > 0
      ? Math.round((uploadProgress.completed / uploadProgress.total) * 100)
      : 0;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
      {/* 状态提示 */}
      {statusBanner && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            statusBanner.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : statusBanner.type === "error"
              ? "bg-red-50 border-red-200 text-red-800"
              : "bg-blue-50 border-blue-200 text-blue-800"
          }`}
        >
          <span>{statusBanner.text}</span>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="p-1 opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Excel 未匹配新型号确认创建提示 */}
      {unmatchedExcelRows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-indigo-50 border border-indigo-200 px-4 py-3 text-sm text-indigo-900">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-indigo-600 shrink-0" />
            <span>
              Excel 中有 <strong>{unmatchedExcelRows.length}</strong> 条新型号（如{" "}
              {unmatchedExcelRows
                .slice(0, 3)
                .map((r) => `${r.model_number}${r.color_code ? `-${r.color_code}` : ""}`)
                .join("、")}
              ）尚未匹配到已上传图片。是否先用默认占位图创建这些记录？
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setUnmatchedExcelRows([])}
              className="rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100/60 cursor-pointer"
            >
              暂不创建
            </button>
            <button
              type="button"
              onClick={handleCreateUnmatchedRecords}
              disabled={importingExcel}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
            >
              创建新记录（使用默认占位图）
            </button>
          </div>
        </div>
      )}

      {/* 顶部功能区：批量拖拽上传 + 官网截图智能导入 + Excel 工具栏 */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* 左侧：普通批量拖拽上传 + 官网详情截图智能导入 */}
        <div className="lg:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* 大面积批量拖拽上传区 */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                handleBatchImageUpload(e.dataTransfer.files);
              }
            }}
            onClick={() => {
              if (!uploadProgress.active) {
                fileInputRef.current?.click();
              }
            }}
            className={`relative flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition-all cursor-pointer ${
              isDragging
                ? "border-slate-900 bg-slate-100/90 scale-[1.005]"
                : "border-slate-300 bg-white hover:border-slate-400 hover:bg-slate-50/70"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  handleBatchImageUpload(e.target.files);
                  e.target.value = "";
                }
              }}
            />

            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-900 text-white shadow-sm mb-3">
              <UploadCloud className="h-6 w-6" />
            </div>
            <h3 className="text-sm font-semibold text-slate-900">
              批量拖拽上传眼镜架白底图
            </h3>
            <p className="mt-1.5 text-xs text-slate-500 leading-relaxed">
              支持一次选数百张 JPG/PNG/WebP，自动压缩至 0.25MB 以内。文件名如{" "}
              <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-slate-700">
                TF5001-C1.jpg
              </code>{" "}
              自动解析型号与色号。
            </p>

            {uploadProgress.active && (
              <div
                className="mt-4 w-full space-y-1.5"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between text-xs font-medium text-slate-700">
                  <span className="flex items-center gap-1.5">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    正在压缩并上传：{uploadProgress.completed} / {uploadProgress.total} 张...
                  </span>
                  <span>{progressPercent}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full bg-slate-900 transition-all duration-200"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          {/* 官网详情截图智能导入区 */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (!screenshotImporting && e.dataTransfer.files?.length > 0) {
                handleScreenshotImport(e.dataTransfer.files);
              }
            }}
            onClick={() => {
              if (!screenshotImporting) {
                screenshotInputRef.current?.click();
              }
            }}
            className="relative flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-indigo-300 bg-indigo-50/40 hover:bg-indigo-50/80 hover:border-indigo-400 p-6 text-center transition-all cursor-pointer"
          >
            <input
              ref={screenshotInputRef}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  handleScreenshotImport(e.target.files);
                  e.target.value = "";
                }
              }}
            />

            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-sm mb-3">
              <ScanLine className="h-6 w-6" />
            </div>
            <div className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2.5 py-0.5 text-[10px] font-semibold text-indigo-700 mb-1.5">
              <Scissors className="h-3 w-3" />
              自动裁图 + 日元换算人民币
            </div>
            <h3 className="text-sm font-semibold text-slate-900">
              官网详情截图智能导入
            </h3>
            <p className="mt-1.5 text-xs text-slate-500 leading-relaxed">
              上传「左图 + 右侧日文参数」网页截图：自动裁剪左侧纯净产品图（去除底部缩略图与右侧日元原价），识别型号、尺寸、颜色并按{" "}
              <code className="font-mono text-indigo-700">×0.06</code> 取整换算人民币零售价。
            </p>

            {screenshotImporting && (
              <div
                className="mt-4 w-full rounded-lg bg-white/90 border border-indigo-200 px-3 py-2 text-xs font-medium text-indigo-700 flex items-center justify-center gap-2"
                onClick={(e) => e.stopPropagation()}
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                <span className="truncate">{screenshotStatus || "正在智能处理截图..."}</span>
              </div>
            )}
          </div>
        </div>

        {/* Excel 批量导入与模板下载卡片 */}
        <div className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <div>
            <div className="flex items-center gap-2 text-slate-900 font-semibold text-base">
              <FileSpreadsheet className="h-5 w-5 text-emerald-600" />
              <span>Excel 批量参数管理</span>
            </div>
            <p className="mt-2 text-xs text-slate-500 leading-relaxed">
              先批量上传图片，再通过 Excel 表格按 <strong>型号 + 色号</strong> 一键批量回填尺寸、材质、批发价与建议零售价。
            </p>
          </div>

          <div className="mt-5 space-y-2.5">
            <button
              type="button"
              onClick={downloadExcelTemplate}
              className="w-full flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              <Download className="h-4 w-4" />
              下载 Excel 模板
            </button>

            <input
              ref={excelInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  handleExcelUpload(file);
                  e.target.value = "";
                }
              }}
            />

            <button
              type="button"
              disabled={importingExcel}
              onClick={() => excelInputRef.current?.click()}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60 transition-colors cursor-pointer"
            >
              {importingExcel ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileSpreadsheet className="h-4 w-4" />
              )}
              上传 Excel 批量更新参数
            </button>

            <input
              ref={pdfInputRef}
              type="file"
              accept=".pdf,application/pdf"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  handlePdfSelect(file);
                  e.target.value = "";
                }
              }}
            />

            <button
              type="button"
              disabled={pdfParsing}
              onClick={() => pdfInputRef.current?.click()}
              className="w-full flex items-center justify-center gap-2 rounded-xl border border-slate-900 bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer"
            >
              {pdfParsing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileUp className="h-4 w-4" />
              )}
              {pdfParsing ? pdfParseStatus || "正在解析 PDF..." : "导入旧 PDF 画册"}
            </button>
          </div>
        </div>
      </div>

      {/* 所见即所得的产品参数管理表格 */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        {/* 表格工具栏 */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 bg-slate-50/60">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-semibold text-slate-900">
              产品参数库（共 {frames.length} 款）
            </h3>
            {selectedIds.size > 0 && (
              <button
                type="button"
                disabled={deletingBatch}
                onClick={handleBatchDelete}
                className="flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-60 transition-colors cursor-pointer"
              >
                {deletingBatch ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                批量删除 ({selectedIds.size})
              </button>
            )}
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索型号、品牌或色号..."
              className="w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-900 focus:outline-none"
            />
          </div>
        </div>

        {/* 隐藏的替换图片 input */}
        <input
          ref={replaceImageInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              handleReplaceImage(file);
              e.target.value = "";
            }
          }}
        />

        {/* 表格主体 */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-500 font-medium">
                <th className="py-3 pl-4 pr-2 w-10">
                  <input
                    type="checkbox"
                    checked={
                      filteredFrames.length > 0 &&
                      filteredFrames.every((f) => selectedIds.has(f.id))
                    }
                    onChange={toggleSelectAll}
                    className="h-4 w-4 rounded border-slate-300 accent-slate-900 cursor-pointer"
                  />
                </th>
                <th className="py-3 px-2 w-24">产品图</th>
                <th className="py-3 px-2 min-w-[110px]">型号</th>
                <th className="py-3 px-2 min-w-[100px]">品牌系列</th>
                <th className="py-3 px-2 w-20">色号</th>
                <th className="py-3 px-2 w-24">颜色名称</th>
                <th className="py-3 px-2 min-w-[165px]">尺寸 (镜框□鼻梁-镜腿)</th>
                <th className="py-3 px-2 w-24">材质</th>
                <th className="py-3 px-2 w-24">批发价(¥)</th>
                <th className="py-3 px-2 w-24">零售价(¥)</th>
                <th className="py-3 pl-2 pr-4 w-24 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={11} className="py-12 text-center text-slate-400">
                    <Loader2 className="h-5 w-5 animate-spin mx-auto mb-2" />
                    正在加载眼镜架数据...
                  </td>
                </tr>
              ) : filteredFrames.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-14 text-center text-slate-400">
                    {searchQuery
                      ? "没有找到符合搜索条件的眼镜架"
                      : "暂无产品数据，请先在上方拖拽上传眼镜架图片或导入 Excel"}
                  </td>
                </tr>
              ) : (
                filteredFrames.map((frame) => {
                  const isDirty = Boolean(
                    draftEdits[frame.id] && Object.keys(draftEdits[frame.id]).length > 0
                  );
                  const isSaving = savingIds.has(frame.id);
                  const isSaved = savedIds.has(frame.id);
                  const isReplacing = replacingImageId === frame.id;

                  return (
                    <tr
                      key={frame.id}
                      className="hover:bg-slate-50/70 transition-colors group"
                    >
                      <td className="py-2.5 pl-4 pr-2">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(frame.id)}
                          onChange={() => toggleSelectOne(frame.id)}
                          className="h-4 w-4 rounded border-slate-300 accent-slate-900 cursor-pointer"
                        />
                      </td>

                      {/* 缩略图（点击查看大图 / 替换） */}
                      <td className="py-2.5 px-2">
                        <div className="relative h-14 w-20 rounded-lg border border-slate-200 bg-white overflow-hidden flex items-center justify-center">
                          {isReplacing ? (
                            <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
                          ) : (
                            <img
                              src={frame.image_url || "/placeholder-frame.svg"}
                              alt={frame.model_number}
                              onClick={() => setPreviewFrame(frame)}
                              className="h-full w-full object-contain p-1 cursor-pointer"
                            />
                          )}
                          <button
                            type="button"
                            title="替换图片"
                            onClick={() => {
                              replaceTargetIdRef.current = frame.id;
                              replaceImageInputRef.current?.click();
                            }}
                            className="absolute bottom-0.5 right-0.5 rounded bg-slate-900/75 p-1 text-white opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                          >
                            <ImagePlus className="h-3 w-3" />
                          </button>
                        </div>
                      </td>

                      {/* 型号 */}
                      <td className="py-2.5 px-2">
                        <input
                          type="text"
                          value={getFieldValue(frame, "model_number") ?? ""}
                          onChange={(e) =>
                            updateDraftField(frame.id, "model_number", e.target.value)
                          }
                          onBlur={() => handleSaveRow(frame)}
                          className="w-full rounded-md border border-transparent hover:border-slate-300 focus:border-slate-900 bg-transparent focus:bg-white px-2 py-1 font-medium text-slate-900 focus:outline-none"
                        />
                      </td>

                      {/* 品牌系列 */}
                      <td className="py-2.5 px-2">
                        <input
                          type="text"
                          value={getFieldValue(frame, "brand") ?? ""}
                          placeholder="品牌"
                          onChange={(e) =>
                            updateDraftField(
                              frame.id,
                              "brand",
                              e.target.value || null
                            )
                          }
                          onBlur={() => handleSaveRow(frame)}
                          className="w-full rounded-md border border-transparent hover:border-slate-300 focus:border-slate-900 bg-transparent focus:bg-white px-2 py-1 text-slate-700 focus:outline-none"
                        />
                      </td>

                      {/* 色号 */}
                      <td className="py-2.5 px-2">
                        <input
                          type="text"
                          value={getFieldValue(frame, "color_code") ?? ""}
                          placeholder="C1"
                          onChange={(e) =>
                            updateDraftField(
                              frame.id,
                              "color_code",
                              e.target.value || null
                            )
                          }
                          onBlur={() => handleSaveRow(frame)}
                          className="w-full rounded-md border border-transparent hover:border-slate-300 focus:border-slate-900 bg-transparent focus:bg-white px-2 py-1 font-mono text-slate-700 focus:outline-none"
                        />
                      </td>

                      {/* 颜色名称 */}
                      <td className="py-2.5 px-2">
                        <input
                          type="text"
                          value={getFieldValue(frame, "color_name") ?? ""}
                          placeholder="亮黑"
                          onChange={(e) =>
                            updateDraftField(
                              frame.id,
                              "color_name",
                              e.target.value || null
                            )
                          }
                          onBlur={() => handleSaveRow(frame)}
                          className="w-full rounded-md border border-transparent hover:border-slate-300 focus:border-slate-900 bg-transparent focus:bg-white px-2 py-1 text-slate-700 focus:outline-none"
                        />
                      </td>

                      {/* 尺寸 3 个紧凑小格：52 □ 18 - 140 */}
                      <td className="py-2.5 px-2">
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            value={getFieldValue(frame, "lens_width") ?? ""}
                            placeholder="52"
                            onChange={(e) =>
                              updateDraftField(
                                frame.id,
                                "lens_width",
                                e.target.value === "" ? null : Number(e.target.value)
                              )
                            }
                            onBlur={() => handleSaveRow(frame)}
                            className="w-11 rounded border border-slate-200 bg-white px-1 py-1 text-center font-mono text-slate-800 focus:border-slate-900 focus:outline-none"
                          />
                          <span className="text-slate-400 select-none">□</span>
                          <input
                            type="number"
                            value={getFieldValue(frame, "bridge_width") ?? ""}
                            placeholder="18"
                            onChange={(e) =>
                              updateDraftField(
                                frame.id,
                                "bridge_width",
                                e.target.value === "" ? null : Number(e.target.value)
                              )
                            }
                            onBlur={() => handleSaveRow(frame)}
                            className="w-10 rounded border border-slate-200 bg-white px-1 py-1 text-center font-mono text-slate-800 focus:border-slate-900 focus:outline-none"
                          />
                          <span className="text-slate-400 select-none">-</span>
                          <input
                            type="number"
                            value={getFieldValue(frame, "temple_length") ?? ""}
                            placeholder="140"
                            onChange={(e) =>
                              updateDraftField(
                                frame.id,
                                "temple_length",
                                e.target.value === "" ? null : Number(e.target.value)
                              )
                            }
                            onBlur={() => handleSaveRow(frame)}
                            className="w-12 rounded border border-slate-200 bg-white px-1 py-1 text-center font-mono text-slate-800 focus:border-slate-900 focus:outline-none"
                          />
                        </div>
                      </td>

                      {/* 材质 */}
                      <td className="py-2.5 px-2">
                        <input
                          type="text"
                          value={getFieldValue(frame, "material") ?? ""}
                          placeholder="纯钛"
                          onChange={(e) =>
                            updateDraftField(
                              frame.id,
                              "material",
                              e.target.value || null
                            )
                          }
                          onBlur={() => handleSaveRow(frame)}
                          className="w-full rounded-md border border-transparent hover:border-slate-300 focus:border-slate-900 bg-transparent focus:bg-white px-2 py-1 text-slate-700 focus:outline-none"
                        />
                      </td>

                      {/* 批发价 */}
                      <td className="py-2.5 px-2">
                        <input
                          type="number"
                          step="0.01"
                          value={getFieldValue(frame, "wholesale_price") ?? ""}
                          placeholder="0"
                          onChange={(e) =>
                            updateDraftField(
                              frame.id,
                              "wholesale_price",
                              e.target.value === "" ? null : Number(e.target.value)
                            )
                          }
                          onBlur={() => handleSaveRow(frame)}
                          className="w-full rounded-md border border-transparent hover:border-slate-300 focus:border-slate-900 bg-transparent focus:bg-white px-2 py-1 font-mono text-slate-800 focus:outline-none"
                        />
                      </td>

                      {/* 零售价 */}
                      <td className="py-2.5 px-2">
                        <input
                          type="number"
                          step="0.01"
                          value={getFieldValue(frame, "retail_price") ?? ""}
                          placeholder="0"
                          onChange={(e) =>
                            updateDraftField(
                              frame.id,
                              "retail_price",
                              e.target.value === "" ? null : Number(e.target.value)
                            )
                          }
                          onBlur={() => handleSaveRow(frame)}
                          className="w-full rounded-md border border-transparent hover:border-slate-300 focus:border-slate-900 bg-transparent focus:bg-white px-2 py-1 font-mono text-slate-800 focus:outline-none"
                        />
                      </td>

                      {/* 操作列：保存 / 一键修边 / 大图 */}
                      <td className="py-2.5 pl-2 pr-4 text-right">
                        <div className="inline-flex items-center justify-end gap-1">
                          {isSaving ? (
                            <span className="inline-flex items-center gap-1 text-slate-500">
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              保存中
                            </span>
                          ) : isDirty ? (
                            <button
                              type="button"
                              onClick={() => handleSaveRow(frame)}
                              className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
                            >
                              <Save className="h-3 w-3" />
                              保存修改
                            </button>
                          ) : isSaved ? (
                            <span className="inline-flex items-center gap-1 text-emerald-600 font-medium">
                              <Check className="h-3.5 w-3.5" />
                              已保存
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => openTrimModal(frame)}
                                title="一键修边 / 手动裁切"
                                className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50/70 px-2 py-1 text-[11px] font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                              >
                                <Scissors className="h-3 w-3" />
                                修边
                              </button>
                              <button
                                type="button"
                                onClick={() => setPreviewFrame(frame)}
                                title="查看大图"
                                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 大图预览与替换弹窗 */}
      {previewFrame && (
        <div
          className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
          onClick={() => setPreviewFrame(null)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div>
                <h4 className="font-semibold text-slate-900">
                  {previewFrame.model_number}
                  {previewFrame.color_code ? ` · ${previewFrame.color_code}` : ""}
                </h4>
                <p className="text-xs text-slate-500">
                  {previewFrame.brand || "未设置品牌"} {previewFrame.color_name || ""}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewFrame(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="my-4 flex h-72 items-center justify-center rounded-xl border border-slate-100 bg-white p-4">
              <img
                src={previewFrame.image_url || "/placeholder-frame.svg"}
                alt={previewFrame.model_number}
                className="max-h-full max-w-full object-contain"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const target = previewFrame;
                  setPreviewFrame(null);
                  openTrimModal(target);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2 text-xs font-medium text-indigo-700 hover:bg-indigo-100 cursor-pointer"
              >
                <Scissors className="h-4 w-4" />
                一键修边 / 手动裁切
              </button>
              <button
                type="button"
                onClick={() => {
                  replaceTargetIdRef.current = previewFrame.id;
                  setPreviewFrame(null);
                  replaceImageInputRef.current?.click();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 cursor-pointer"
              >
                <ImagePlus className="h-4 w-4" />
                替换高清产品图
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 一键修边 / 手动裁切弹窗 */}
      {trimFrame && (
        <div
          className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
          onClick={() => setTrimFrame(null)}
        >
          <div
            className="w-full max-w-xl rounded-2xl bg-white p-6 shadow-2xl border border-slate-200 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h4 className="font-semibold text-slate-900 flex items-center gap-2">
                  <Scissors className="h-4 w-4 text-indigo-600" />
                  一键修边 / 手动裁切 — {trimFrame.model_number}
                </h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  可点击「一键智能修边」自动去除右侧残留文字与底部缩略图，或拖动滑块手动微调
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTrimFrame(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex h-64 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 p-3 overflow-hidden">
              {trimLoading ? (
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  正在加载原图并检测边缘...
                </div>
              ) : trimPreviewUrl ? (
                <img
                  src={trimPreviewUrl}
                  alt="Trim Preview"
                  className="max-h-full max-w-full object-contain bg-white shadow-xs"
                />
              ) : null}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50 rounded-xl p-3.5 border border-slate-200">
              <div>
                <div className="flex justify-between text-xs font-medium text-slate-700 mb-1">
                  <span>右侧裁切保留宽度</span>
                  <span className="font-mono">{trimRightKeep}%</span>
                </div>
                <input
                  type="range"
                  min={40}
                  max={100}
                  value={trimRightKeep}
                  onChange={(e) =>
                    handleTrimSliderChange(Number(e.target.value), trimBottomKeep)
                  }
                  className="w-full accent-indigo-600 cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between text-xs font-medium text-slate-700 mb-1">
                  <span>底部裁切保留高度</span>
                  <span className="font-mono">{trimBottomKeep}%</span>
                </div>
                <input
                  type="range"
                  min={40}
                  max={100}
                  value={trimBottomKeep}
                  onChange={(e) =>
                    handleTrimSliderChange(trimRightKeep, Number(e.target.value))
                  }
                  className="w-full accent-indigo-600 cursor-pointer"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                disabled={trimLoading || !trimImgEl}
                onClick={applySmartAutoTrim}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3.5 py-2 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
              >
                <Scissors className="h-3.5 w-3.5" />
                一键智能修边（纯白投影找边）
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTrimFrame(null)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={trimSaving || !trimCanvasRef}
                  onClick={handleSaveTrimmedImage}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  {trimSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  保存修边后图片
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* PDF 画册导入预览确认弹窗 */}
      {pdfPreviewItems.length > 0 && (
        <div
          className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4"
          onClick={closePdfModal}
        >
          <div
            className="w-full max-w-5xl max-h-[88vh] flex flex-col rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-50/80">
              <div>
                <h4 className="font-semibold text-slate-900 text-base">
                  旧版 PDF 画册解析预览（共提取 {pdfPreviewItems.length} 款）
                </h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  请核对识别出的型号、尺寸、颜色与价格，支持取消勾选不需要的款式或直接修改识别误差，确认后将追加到当前产品列表末尾。
                </p>
              </div>
              <button
                type="button"
                onClick={closePdfModal}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/60 hover:text-slate-600 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 font-medium bg-slate-50">
                    <th className="py-2.5 px-2 w-10">
                      <input
                        type="checkbox"
                        checked={pdfPreviewItems.every((i) => i.selected)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setPdfPreviewItems((prev) =>
                            prev.map((item) => ({ ...item, selected: checked }))
                          );
                        }}
                        className="h-4 w-4 rounded accent-slate-900 cursor-pointer"
                      />
                    </th>
                    <th className="py-2.5 px-2 w-20">图片</th>
                    <th className="py-2.5 px-2">型号</th>
                    <th className="py-2.5 px-2 w-20">色号</th>
                    <th className="py-2.5 px-2">颜色</th>
                    <th className="py-2.5 px-2">尺寸 (镜框□鼻梁-镜腿)</th>
                    <th className="py-2.5 px-2 w-24">材质</th>
                    <th className="py-2.5 px-2 w-20">批发价</th>
                    <th className="py-2.5 px-2 w-20">零售价</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {pdfPreviewItems.map((item) => (
                    <tr
                      key={item.tempId}
                      className={item.selected ? "bg-white" : "bg-slate-50/70 opacity-50"}
                    >
                      <td className="py-2 px-2">
                        <input
                          type="checkbox"
                          checked={item.selected}
                          onChange={(e) =>
                            updatePdfPreviewItem(item.tempId, { selected: e.target.checked })
                          }
                          className="h-4 w-4 rounded accent-slate-900 cursor-pointer"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <div className="h-12 w-16 rounded border border-slate-200 bg-white flex items-center justify-center overflow-hidden">
                          <img
                            src={item.previewUrl}
                            alt={item.model_number}
                            className="max-h-full max-w-full object-contain p-0.5"
                          />
                        </div>
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          value={item.model_number}
                          onChange={(e) =>
                            updatePdfPreviewItem(item.tempId, { model_number: e.target.value })
                          }
                          className="w-24 rounded border border-slate-200 px-2 py-1 font-medium text-slate-900"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          value={item.color_code ?? ""}
                          onChange={(e) =>
                            updatePdfPreviewItem(item.tempId, {
                              color_code: e.target.value || null,
                            })
                          }
                          className="w-16 rounded border border-slate-200 px-1.5 py-1 font-mono"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          value={item.color_name ?? ""}
                          onChange={(e) =>
                            updatePdfPreviewItem(item.tempId, {
                              color_name: e.target.value || null,
                            })
                          }
                          className="w-28 rounded border border-slate-200 px-2 py-1"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <div className="flex items-center gap-1">
                          <input
                            type="number"
                            value={item.lens_width ?? ""}
                            onChange={(e) =>
                              updatePdfPreviewItem(item.tempId, {
                                lens_width: e.target.value === "" ? null : Number(e.target.value),
                              })
                            }
                            className="w-11 rounded border border-slate-200 px-1 py-1 text-center font-mono"
                          />
                          <span className="text-slate-400">□</span>
                          <input
                            type="number"
                            value={item.bridge_width ?? ""}
                            onChange={(e) =>
                              updatePdfPreviewItem(item.tempId, {
                                bridge_width: e.target.value === "" ? null : Number(e.target.value),
                              })
                            }
                            className="w-10 rounded border border-slate-200 px-1 py-1 text-center font-mono"
                          />
                          <span className="text-slate-400">-</span>
                          <input
                            type="number"
                            value={item.temple_length ?? ""}
                            onChange={(e) =>
                              updatePdfPreviewItem(item.tempId, {
                                temple_length: e.target.value === "" ? null : Number(e.target.value),
                              })
                            }
                            className="w-12 rounded border border-slate-200 px-1 py-1 text-center font-mono"
                          />
                        </div>
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="text"
                          value={item.material ?? ""}
                          onChange={(e) =>
                            updatePdfPreviewItem(item.tempId, {
                              material: e.target.value || null,
                            })
                          }
                          className="w-24 rounded border border-slate-200 px-2 py-1"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="number"
                          value={item.wholesale_price ?? ""}
                          onChange={(e) =>
                            updatePdfPreviewItem(item.tempId, {
                              wholesale_price:
                                e.target.value === "" ? null : Number(e.target.value),
                            })
                          }
                          className="w-18 rounded border border-slate-200 px-1.5 py-1 font-mono"
                        />
                      </td>
                      <td className="py-2 px-2">
                        <input
                          type="number"
                          value={item.retail_price ?? ""}
                          onChange={(e) =>
                            updatePdfPreviewItem(item.tempId, {
                              retail_price: e.target.value === "" ? null : Number(e.target.value),
                            })
                          }
                          className="w-18 rounded border border-slate-200 px-1.5 py-1 font-mono"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between px-6 py-4 border-t border-slate-200 bg-slate-50/80">
              <span className="text-xs text-slate-600">
                已勾选{" "}
                <strong>{pdfPreviewItems.filter((i) => i.selected).length}</strong> /{" "}
                {pdfPreviewItems.length} 款
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={closePdfModal}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={
                    pdfImporting || pdfPreviewItems.filter((i) => i.selected).length === 0
                  }
                  onClick={handleConfirmPdfImport}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                >
                  {pdfImporting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  确认追加导入 ({pdfPreviewItems.filter((i) => i.selected).length} 款)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
