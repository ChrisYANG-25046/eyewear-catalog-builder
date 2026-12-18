"use client";

import { useState, useMemo } from "react";
import { Printer, BookOpen, LayoutGrid, Tag, Phone, Building2, FileText } from "lucide-react";
import type { EyewearFrame } from "@/lib/supabase";
import CatalogOrderModal from "@/components/CatalogOrderModal";

interface CatalogPreviewViewProps {
  frames: EyewearFrame[];
}

type PriceMode = "both" | "wholesale" | "retail" | "none";
type DensityMode = 6 | 8;

function formatDimensions(frame: EyewearFrame): string {
  const { lens_width, bridge_width, temple_length } = frame;
  if (lens_width == null && bridge_width == null && temple_length == null) {
    return "";
  }
  const l = lens_width ?? "--";
  const b = bridge_width ?? "--";
  const t = temple_length ?? "--";
  return `${l}□${b}-${t}`;
}

function formatPrice(val: number | null): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "--";
  return Number.isInteger(val) ? `¥${val}` : `¥${val.toFixed(2)}`;
}

export function CatalogPreviewView({ frames }: CatalogPreviewViewProps) {
  const [title, setTitle] = useState("2026 光学眼镜架产品价格手册");
  const [subtitle, setSubtitle] = useState("精选光学镜架系列 · 现货直供目录");
  const [contact, setContact] = useState("Tel / WeChat: 138-0000-0000");
  const [includeCover, setIncludeCover] = useState(true);
  const [priceMode, setPriceMode] = useState<PriceMode>("both");
  const [density, setDensity] = useState<DensityMode>(6);

  // 选款订货车状态
  const [orderCart, setOrderCart] = useState<Record<string, number>>({});

  const handleUpdateCartQty = (id: string, qty: number) => {
    setOrderCart((prev) => {
      const next = { ...prev };
      if (qty <= 0) delete next[id];
      else next[id] = qty;
      return next;
    });
  };

  const pages = useMemo(() => {
    const chunks: EyewearFrame[][] = [];
    for (let i = 0; i < frames.length; i += density) {
      chunks.push(frames.slice(i, i + density));
    }
    return chunks;
  }, [frames, density]);

  const totalPages = pages.length + (includeCover ? 1 : 0);

  return (
    <div className="flex flex-col lg:flex-row min-h-[calc(100vh-64px)]">
      {/* 左侧画册排版控制台（打印时隐藏） */}
      <aside className="no-print w-full lg:w-88 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 bg-white p-5 space-y-6 lg:sticky lg:top-16 lg:h-[calc(100vh-64px)] lg:overflow-y-auto">
        <div>
          <button
            type="button"
            onClick={() => window.print()}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <Printer className="h-4 w-4" />
            一键导出 / 打印高清 PDF 手册
          </button>
          <p className="mt-2 text-[11px] text-slate-500 text-center">
            打印弹窗中选择「另存为 PDF」，纸张 A4、边距设为「无」效果最佳
          </p>
        </div>

        {/* 画册基本信息 */}
        <div className="space-y-3 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <BookOpen className="h-3.5 w-3.5" />
            <span>画册基本信息</span>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              画册主标题
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="flex items-center gap-1 text-xs font-medium text-slate-700 mb-1">
              <Building2 className="h-3 w-3 text-slate-400" />
              副标题 / 公司名称
            </label>
            <input
              type="text"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <div>
            <label className="flex items-center gap-1 text-xs font-medium text-slate-700 mb-1">
              <Phone className="h-3 w-3 text-slate-400" />
              联系电话 / 微信号
            </label>
            <input
              type="text"
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </div>

          <label className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 cursor-pointer">
            <span className="flex items-center gap-1.5 text-xs font-medium text-slate-700">
              <FileText className="h-3.5 w-3.5 text-slate-500" />
              是否生成封面页
            </span>
            <input
              type="checkbox"
              checked={includeCover}
              onChange={(e) => setIncludeCover(e.target.checked)}
              className="h-4 w-4 rounded accent-slate-900 cursor-pointer"
            />
          </label>
        </div>

        {/* 价格显示模式 */}
        <div className="space-y-2.5 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <Tag className="h-3.5 w-3.5" />
            <span>价格显示模式</span>
          </div>

          <div className="space-y-1.5">
            {[
              { value: "both", label: "显示批发价 + 零售价" },
              { value: "wholesale", label: "仅显示批发价" },
              { value: "retail", label: "仅显示建议零售价" },
              { value: "none", label: "隐藏价格（纯款式画册）" },
            ].map((opt) => (
              <label
                key={opt.value}
                className={`flex items-center gap-2.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                  priceMode === opt.value
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                <input
                  type="radio"
                  name="priceMode"
                  value={opt.value}
                  checked={priceMode === opt.value}
                  onChange={() => setPriceMode(opt.value as PriceMode)}
                  className="sr-only"
                />
                <span
                  className={`h-3 w-3 rounded-full border flex items-center justify-center ${
                    priceMode === opt.value ? "border-white" : "border-slate-400"
                  }`}
                >
                  {priceMode === opt.value && (
                    <span className="h-1.5 w-1.5 rounded-full bg-white" />
                  )}
                </span>
                <span>{opt.label}</span>
              </label>
            ))}
          </div>
        </div>

        {/* 每页排版密度 */}
        <div className="space-y-2.5 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <LayoutGrid className="h-3.5 w-3.5" />
            <span>每页排版密度</span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setDensity(6)}
              className={`rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer ${
                density === 6
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <div className="text-xs font-semibold">每页 6 款</div>
              <div
                className={`text-[10px] mt-0.5 ${
                  density === 6 ? "text-slate-300" : "text-slate-400"
                }`}
              >
                2列 × 3行 大图精致
              </div>
            </button>

            <button
              type="button"
              onClick={() => setDensity(8)}
              className={`rounded-lg border px-3 py-2 text-left transition-colors cursor-pointer ${
                density === 8
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              <div className="text-xs font-semibold">每页 8 款</div>
              <div
                className={`text-[10px] mt-0.5 ${
                  density === 8 ? "text-slate-300" : "text-slate-400"
                }`}
              >
                2列 × 4行 紧凑目录
              </div>
            </button>
          </div>
        </div>

        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600 flex items-center justify-between">
          <span>当前收录款式：{frames.length} 款</span>
          <span>预计共 {Math.max(1, totalPages)} 页 A4</span>
        </div>
      </aside>

      {/* 右侧 A4 纸张真实分页预览区 */}
      <main className="print-container flex-1 bg-slate-200/70 p-4 sm:p-8 pb-28 overflow-x-auto space-y-8">
        {/* 封面页 */}
        {includeCover && (
          <section className="a4-page relative mx-auto flex w-[210mm] h-[297mm] flex-col justify-between bg-white p-[18mm] shadow-xl border border-slate-200/80">
            {/* 顶部装饰线与品牌标识 */}
            <div className="flex items-center justify-between border-b border-slate-200 pb-5">
              <span className="text-xs font-semibold tracking-[0.25em] text-slate-500 uppercase">
                OPTICAL EYEWEAR COLLECTION
              </span>
              <span className="rounded-full border border-slate-300 px-3 py-1 text-[11px] font-medium text-slate-600">
                CATALOG · {new Date().getFullYear()}
              </span>
            </div>

            {/* 封面主视觉区 */}
            <div className="my-auto py-12">
              <div className="inline-block rounded-full bg-slate-900 px-3.5 py-1 text-[11px] font-medium tracking-widest text-white mb-6">
                NEW ARRIVALS &amp; BESTSELLERS
              </div>
              <h1 className="text-4xl font-bold tracking-tight text-slate-900 leading-tight">
                {title || "光学眼镜架产品价格手册"}
              </h1>
              {subtitle && (
                <p className="mt-4 text-lg text-slate-600 font-normal">
                  {subtitle}
                </p>
              )}

              <div className="mt-10 h-1 w-24 bg-slate-900" />

              <div className="mt-10 grid grid-cols-3 gap-6 max-w-lg">
                <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4">
                  <div className="text-[11px] text-slate-400">收录款式</div>
                  <div className="mt-1 text-2xl font-bold text-slate-900">
                    {frames.length}
                    <span className="text-xs font-normal text-slate-500 ml-1">款</span>
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4">
                  <div className="text-[11px] text-slate-400">画册页数</div>
                  <div className="mt-1 text-2xl font-bold text-slate-900">
                    {totalPages}
                    <span className="text-xs font-normal text-slate-500 ml-1">P</span>
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-4">
                  <div className="text-[11px] text-slate-400">价格体系</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900 pt-1">
                    {priceMode === "both"
                      ? "批发 / 零售"
                      : priceMode === "wholesale"
                      ? "批发价目"
                      : priceMode === "retail"
                      ? "建议零售"
                      : "纯款式目录"}
                  </div>
                </div>
              </div>
            </div>

            {/* 封面底部联系信息 */}
            <div className="flex items-end justify-between border-t border-slate-200 pt-6 text-xs text-slate-600">
              <div>
                <div className="font-semibold text-slate-900 text-sm">
                  {subtitle || "Eyewear Catalog"}
                </div>
                {contact && <div className="mt-1 text-slate-500">{contact}</div>}
              </div>
              <div className="text-right text-[11px] text-slate-400">
                第 1 页 / 共 {totalPages} 页
              </div>
            </div>
          </section>
        )}

        {/* 空状态提示 */}
        {frames.length === 0 ? (
          <section className="a4-page mx-auto flex w-[210mm] h-[297mm] flex-col items-center justify-center bg-white p-[15mm] shadow-xl border border-slate-200/80 text-center">
            <p className="text-base font-medium text-slate-500">
              当前产品库暂无数据
            </p>
            <p className="mt-1 text-xs text-slate-400">
              请先切换至「1. 批量传图与参数管理」上传眼镜架图片
            </p>
          </section>
        ) : (
          pages.map((pageFrames, pageIdx) => {
            const currentPageNumber = pageIdx + 1 + (includeCover ? 1 : 0);
            const isSix = density === 6;

            return (
              <section
                key={pageIdx}
                className="a4-page mx-auto flex w-[210mm] h-[297mm] flex-col bg-white px-[12mm] py-[10mm] shadow-xl border border-slate-200/80"
              >
                {/* 页眉 */}
                <header className="flex items-center justify-between border-b border-slate-200 pb-2.5 mb-3 shrink-0">
                  <div className="flex items-center gap-2">
                    <span className="h-3.5 w-1 rounded-full bg-slate-900" />
                    <span className="text-xs font-semibold text-slate-800 tracking-wide">
                      {title}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400">
                    {subtitle}
                  </span>
                </header>

                {/* 产品网格：2列 x 3行 或 2列 x 4行 */}
                <div
                  className={`flex-1 min-h-0 grid grid-cols-2 gap-3.5 ${
                    isSix ? "grid-rows-3" : "grid-rows-4"
                  }`}
                >
                  {pageFrames.map((frame) => {
                    const dim = formatDimensions(frame);
                    const selectedQty = orderCart[frame.id] || 0;

                    return (
                      <article
                        key={frame.id}
                        className={`product-card relative flex flex-col justify-between rounded-xl border bg-white p-3 overflow-hidden transition-colors ${
                          selectedQty > 0
                            ? "border-blue-500 ring-1 ring-blue-500/40"
                            : "border-slate-200"
                        }`}
                      >
                        {/* 卡片顶部：型号 + 色号徽章 */}
                        <div className="flex items-start justify-between gap-2 shrink-0">
                          <div className="min-w-0">
                            <h3
                              className={`font-bold tracking-tight text-slate-900 truncate ${
                                isSix ? "text-base" : "text-sm"
                              }`}
                            >
                              {frame.model_number}
                            </h3>
                            {frame.brand && (
                              <p className="text-[10px] text-slate-400 truncate">
                                {frame.brand}
                              </p>
                            )}
                          </div>

                          {(frame.color_code || frame.color_name) && (
                            <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-700">
                              {frame.color_code && (
                                <span className="font-mono font-semibold text-slate-900">
                                  {frame.color_code}
                                </span>
                              )}
                              {frame.color_name && <span>{frame.color_name}</span>}
                            </span>
                          )}
                        </div>

                        {/* 居中高清产品大图（object-contain，白底无裁剪） */}
                        <div className="relative flex-1 min-h-0 flex items-center justify-center bg-white my-1.5 overflow-hidden">
                          <img
                            src={frame.image_url || "/placeholder-frame.svg"}
                            alt={frame.model_number}
                            className="max-h-full max-w-full object-contain"
                          />

                          {/* 右下角轻量化「+ 选款 / 数量」按钮（打印 PDF 时自动隐藏） */}
                          <div className="print:hidden no-print absolute bottom-1 right-1 z-10 flex items-center">
                            {selectedQty === 0 ? (
                              <button
                                type="button"
                                onClick={() => handleUpdateCartQty(frame.id, 1)}
                                className="px-2.5 py-1 text-[11px] font-medium bg-white/95 hover:bg-blue-600 hover:text-white text-slate-700 border border-slate-300 rounded-full shadow-sm transition cursor-pointer"
                              >
                                + 选款
                              </button>
                            ) : (
                              <div className="flex items-center gap-1 bg-blue-600 text-white rounded-full px-1.5 py-0.5 shadow text-[11px]">
                                <button
                                  type="button"
                                  onClick={() => handleUpdateCartQty(frame.id, selectedQty - 1)}
                                  className="w-5 h-5 flex items-center justify-center hover:bg-blue-700 rounded-full cursor-pointer"
                                >
                                  -
                                </button>
                                <span className="min-w-[16px] text-center font-semibold">
                                  {selectedQty}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleUpdateCartQty(frame.id, selectedQty + 1)}
                                  className="w-5 h-5 flex items-center justify-center hover:bg-blue-700 rounded-full cursor-pointer"
                                >
                                  +
                                </button>
                              </div>
                            )}
                          </div>
                        </div>

                        {/* 底部参数与价格栏 */}
                        <div className="shrink-0 pt-2 border-t border-slate-100 space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-mono font-medium text-slate-700">
                              {dim || "尺寸待补充"}
                            </span>
                            {frame.material && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                {frame.material}
                              </span>
                            )}
                          </div>

                          {priceMode !== "none" && (
                            <div className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1 text-[11px]">
                              {(priceMode === "both" || priceMode === "wholesale") && (
                                <div className="flex items-baseline gap-1">
                                  <span className="text-slate-500">批发价:</span>
                                  <span className="font-mono font-bold text-slate-900">
                                    {formatPrice(frame.wholesale_price)}
                                  </span>
                                </div>
                              )}
                              {(priceMode === "both" || priceMode === "retail") && (
                                <div className="flex items-baseline gap-1">
                                  <span className="text-slate-500">
                                    {priceMode === "retail" ? "建议零售价:" : "零售价:"}
                                  </span>
                                  <span className="font-mono font-semibold text-slate-700">
                                    {formatPrice(frame.retail_price)}
                                  </span>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>

                {/* 页脚 */}
                <footer className="flex items-center justify-between border-t border-slate-200 pt-2 mt-3 text-[10px] text-slate-400 shrink-0">
                  <span>{contact}</span>
                  <span className="font-medium text-slate-500">
                    第 {currentPageNumber} 页 / 共 {totalPages} 页
                  </span>
                </footer>
              </section>
            );
          })
        )}
      </main>

      {/* 底部悬浮订货车 + 订货意向单弹窗（打印 PDF 时自动隐藏） */}
      <CatalogOrderModal
        frames={frames}
        cart={orderCart}
        priceMode={priceMode === "retail" ? "retail" : "wholesale"}
        onUpdateQty={handleUpdateCartQty}
        onClearCart={() => setOrderCart({})}
      />
    </div>
  );
}