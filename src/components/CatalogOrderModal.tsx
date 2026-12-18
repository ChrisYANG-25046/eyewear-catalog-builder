"use client";

import React, { useMemo, useState } from "react";

export interface OrderCartFrame {
  id: string;
  model_number: string;
  brand?: string | null;
  color_code?: string | null;
  color_name?: string | null;
  lens_width?: number | null;
  bridge_width?: number | null;
  temple_length?: number | null;
  image_url?: string | null;
  wholesale_price?: number | null;
  retail_price?: number | null;
}

interface CatalogOrderModalProps {
  frames: OrderCartFrame[];
  cart: Record<string, number>;
  priceMode: "wholesale" | "retail";
  onUpdateQty: (id: string, qty: number) => void;
  onClearCart: () => void;
}

function formatSize(f: OrderCartFrame): string {
  if (f.lens_width && f.bridge_width && f.temple_length) {
    return `${f.lens_width}-${f.bridge_width}-${f.temple_length}`;
  }
  return "-";
}

function getUnitPrice(f: OrderCartFrame, mode: "wholesale" | "retail"): number {
  if (mode === "wholesale") {
    return Number(f.wholesale_price ?? f.retail_price ?? 0);
  }
  return Number(f.retail_price ?? f.wholesale_price ?? 0);
}

export default function CatalogOrderModal({
  frames,
  cart,
  priceMode,
  onUpdateQty,
  onClearCart,
}: CatalogOrderModalProps) {
  const [open, setOpen] = useState(false);
  const [storeName, setStoreName] = useState("");
  const [contact, setContact] = useState("");
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);

  const selectedItems = useMemo(() => {
    return frames
      .filter((f) => (cart[f.id] || 0) > 0)
      .map((f) => {
        const qty = cart[f.id] || 0;
        const unitPrice = getUnitPrice(f, priceMode);
        return {
          frame: f,
          qty,
          unitPrice,
          subtotal: unitPrice * qty,
          size: formatSize(f),
        };
      });
  }, [frames, cart, priceMode]);

  const totalStyles = selectedItems.length;
  const totalQty = selectedItems.reduce((sum, item) => sum + item.qty, 0);
  const totalAmount = selectedItems.reduce((sum, item) => sum + item.subtotal, 0);

  if (totalQty === 0) return null;

  const priceLabel = priceMode === "wholesale" ? "批发价" : "建议零售价";

  // 一键复制微信订货文本
  const handleCopyWeChatText = async () => {
    const today = new Date().toLocaleDateString("zh-CN");
    const lines: string[] = [
      `【眼镜采购订货意向单】`,
      `日期：${today}`,
    ];
    if (storeName.trim()) lines.push(`客户门店：${storeName.trim()}`);
    if (contact.trim()) lines.push(`联系方式：${contact.trim()}`);
    lines.push(`价格类型：${priceLabel}`);
    lines.push(`------------------------`);

    selectedItems.forEach((item, idx) => {
      const { frame, qty, unitPrice, subtotal, size } = item;
      const colorText = [frame.color_code, frame.color_name].filter(Boolean).join(" ") || "-";
      lines.push(
        `${idx + 1}. ${frame.model_number} | 色号:${colorText} | 尺寸:${size} | 单价:¥${unitPrice} × ${qty}副 = ¥${subtotal}`
      );
    });

    lines.push(`------------------------`);
    lines.push(`汇总：共 ${totalStyles} 款 / ${totalQty} 副 / 合计金额 ¥${totalAmount.toLocaleString()}`);
    if (note.trim()) lines.push(`备注：${note.trim()}`);

    const text = lines.join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  // 导出带 UTF-8 BOM 的 CSV（Excel 双击直接打开不乱码）
  const handleExportCsv = () => {
    const headers = ["序号", "型号", "品牌", "色号", "颜色", "尺寸", `单价(${priceLabel})`, "数量(副)", "小计(元)"];
    const rows = selectedItems.map((item, idx) => [
      idx + 1,
      item.frame.model_number,
      item.frame.brand || "",
      item.frame.color_code || "",
      item.frame.color_name || "",
      item.size,
      item.unitPrice,
      item.qty,
      item.subtotal,
    ]);

    rows.push([]);
    rows.push(["客户门店", storeName || "", "联系方式", contact || "", "汇总", `共${totalStyles}款`, "", totalQty, totalAmount]);
    if (note.trim()) {
      rows.push(["备注", note.trim()]);
    }

    const csvContent =
      "\uFEFF" +
      [headers, ...rows]
        .map((row) =>
          row
            .map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`)
            .join(",")
        )
        .join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeStore = storeName.trim() ? `-${storeName.trim()}` : "";
    a.href = url;
    a.download = `眼镜订货意向单${safeStore}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      {/* 底部悬浮订货车摘要条（打印 PDF 时自动隐藏） */}
      <div className="print:hidden fixed bottom-5 left-1/2 -translate-x-1/2 z-40 w-[92%] max-w-2xl bg-slate-900/95 text-white backdrop-blur-md shadow-2xl rounded-2xl px-5 py-3.5 flex items-center justify-between gap-4 border border-slate-700/80">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <span>
            已选 <strong className="text-amber-400 text-base">{totalStyles}</strong> 款
          </span>
          <span>
            共 <strong className="text-amber-400 text-base">{totalQty}</strong> 副
          </span>
          <span>
            合计{" "}
            <strong className="text-emerald-400 text-base">
              ¥{totalAmount.toLocaleString()}
            </strong>
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onClearCart}
            className="px-3 py-1.5 text-xs text-slate-300 hover:text-white border border-slate-600 rounded-lg transition cursor-pointer"
          >
            清空
          </button>
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="px-4 py-1.5 text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg shadow transition cursor-pointer"
          >
            查看并生成订货单
          </button>
        </div>
      </div>

      {/* 订货意向单预览弹窗（打印 PDF 时自动隐藏） */}
      {open && (
        <div className="print:hidden fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden">
            {/* 头部 */}
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-900">订货意向单汇总</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  当前价格口径：{priceLabel} · 核对数量后可直接复制发微信或导出表格
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-slate-400 hover:text-slate-700 text-xl px-2 cursor-pointer"
              >
                ×
              </button>
            </div>

            {/* 客户信息输入区 */}
            <div className="px-6 py-3 bg-slate-50 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                placeholder="客户门店名称（选填）"
                value={storeName}
                onChange={(e) => setStoreName(e.target.value)}
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <input
                type="text"
                placeholder="联系人 / 电话（选填）"
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <input
                type="text"
                placeholder="备注（如：加急发货）"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            {/* 列表区 */}
            <div className="flex-1 overflow-y-auto px-6 py-3">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs text-slate-500">
                    <th className="py-2 pr-2">图片</th>
                    <th className="py-2 px-2">型号 / 色号</th>
                    <th className="py-2 px-2">尺寸</th>
                    <th className="py-2 px-2 text-right">单价</th>
                    <th className="py-2 px-2 text-center">数量</th>
                    <th className="py-2 px-2 text-right">小计</th>
                    <th className="py-2 pl-2 text-center">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {selectedItems.map(({ frame, qty, unitPrice, subtotal, size }) => (
                    <tr key={frame.id} className="hover:bg-slate-50/70">
                      <td className="py-2 pr-2">
                        {frame.image_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={frame.image_url}
                            alt={frame.model_number}
                            className="w-16 h-10 object-contain bg-white border border-slate-200 rounded"
                          />
                        ) : (
                          <div className="w-16 h-10 bg-slate-100 rounded flex items-center justify-center text-[10px] text-slate-400">
                            无图
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2">
                        <div className="font-semibold text-slate-900">{frame.model_number}</div>
                        <div className="text-xs text-slate-500">
                          {[frame.color_code, frame.color_name].filter(Boolean).join(" ") || "-"}
                        </div>
                      </td>
                      <td className="py-2 px-2 text-xs text-slate-600">{size}</td>
                      <td className="py-2 px-2 text-right font-medium">¥{unitPrice}</td>
                      <td className="py-2 px-2">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onUpdateQty(frame.id, qty - 1)}
                            className="w-6 h-6 rounded border border-slate-300 text-slate-600 hover:bg-slate-100 cursor-pointer"
                          >
                            -
                          </button>
                          <span className="w-6 text-center font-medium">{qty}</span>
                          <button
                            type="button"
                            onClick={() => onUpdateQty(frame.id, qty + 1)}
                            className="w-6 h-6 rounded border border-slate-300 text-slate-600 hover:bg-slate-100 cursor-pointer"
                          >
                            +
                          </button>
                        </div>
                      </td>
                      <td className="py-2 px-2 text-right font-semibold text-slate-900">
                        ¥{subtotal.toLocaleString()}
                      </td>
                      <td className="py-2 pl-2 text-center">
                        <button
                          type="button"
                          onClick={() => onUpdateQty(frame.id, 0)}
                          className="text-xs text-rose-500 hover:text-rose-700 cursor-pointer"
                        >
                          删除
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* 底部操作按钮 */}
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm text-slate-700">
                合计：<strong className="text-slate-900">{totalStyles}</strong> 款 /{" "}
                <strong className="text-slate-900">{totalQty}</strong> 副 /{" "}
                <strong className="text-emerald-600 text-lg">
                  ¥{totalAmount.toLocaleString()}
                </strong>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="px-4 py-2 text-sm font-medium bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg transition cursor-pointer"
                >
                  导出 Excel (.csv)
                </button>
                <button
                  type="button"
                  onClick={handleCopyWeChatText}
                  className="px-4 py-2 text-sm font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg shadow transition cursor-pointer"
                >
                  {copied ? "已复制！快去粘贴发微信" : "一键复制微信订货文本"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}