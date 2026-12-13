"use client";

import { useEffect, useState, useCallback } from "react";
import type { User } from "@supabase/supabase-js";
import {
  Glasses,
  Layers,
  BookOpenCheck,
  LogIn,
  LogOut,
  ShieldCheck,
  RefreshCw,
} from "lucide-react";
import { supabase, type EyewearFrame } from "@/lib/supabase";
import { AuthModal } from "@/components/AuthModal";
import { FrameManagerView } from "@/components/FrameManagerView";
import { CatalogPreviewView } from "@/components/CatalogPreviewView";

type ActiveTab = "manage" | "preview";

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("manage");
  const [frames, setFrames] = useState<EyewearFrame[]>([]);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [user, setUser] = useState<User | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const fetchFrames = useCallback(async () => {
    setLoading(true);
    setFetchError(null);
    try {
      const { data, error } = await supabase
        .from("eyewear_frames")
        .select("*")
        .order("sort_order", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: false });

      if (error) throw error;
      setFrames((data as EyewearFrame[]) ?? []);
    } catch (err) {
      setFetchError(
        err instanceof Error ? err.message : "加载眼镜架数据失败，请检查 Supabase 配置。"
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;

    const loadInitial = async () => {
      try {
        const { data, error } = await supabase
          .from("eyewear_frames")
          .select("*")
          .order("sort_order", { ascending: true, nullsFirst: false })
          .order("created_at", { ascending: false });

        if (!active) return;
        if (error) throw error;
        setFrames((data as EyewearFrame[]) ?? []);
      } catch (err) {
        if (!active) return;
        setFetchError(
          err instanceof Error ? err.message : "加载眼镜架数据失败，请检查 Supabase 配置。"
        );
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadInitial();

    supabase.auth.getSession().then(({ data }) => {
      if (active) setUser(data.session?.user ?? null);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  const handleLogout = async () => {
    await supabase.auth.signOut();
    setUser(null);
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* 顶部导航栏（打印时自动隐藏） */}
      <header className="no-print sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          {/* 左侧品牌标识 */}
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-slate-900 text-white">
              <Glasses className="h-5 w-5" />
            </div>
            <div className="hidden sm:block">
              <div className="text-sm font-bold tracking-tight text-slate-900">
                Eyewear Catalog Builder
              </div>
              <div className="text-[11px] text-slate-500">
                眼镜架 PDF 价格手册生成器
              </div>
            </div>
          </div>

          {/* 中间两大核心工作台切换 */}
          <nav className="flex items-center rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setActiveTab("manage")}
              className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs sm:text-sm font-medium transition-all cursor-pointer ${
                activeTab === "manage"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Layers className="h-4 w-4" />
              <span>1. 批量传图与参数管理</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("preview")}
              className={`flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs sm:text-sm font-medium transition-all cursor-pointer ${
                activeTab === "preview"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <BookOpenCheck className="h-4 w-4" />
              <span>2. PDF 画册排版预览与导出</span>
            </button>
          </nav>

          {/* 右侧登录 / 管理模式 */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={fetchFrames}
              title="刷新数据"
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 transition-colors cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>

            {user ? (
              <div className="flex items-center gap-2">
                <span className="hidden md:inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 text-xs font-medium text-emerald-700">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {user.email}
                </span>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">退出</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <LogIn className="h-3.5 w-3.5" />
                <span>登录 / 管理模式</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* 数据加载错误提示 */}
      {fetchError && (
        <div className="no-print max-w-7xl mx-auto w-full px-4 sm:px-6 lg:px-8 pt-4">
          <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700">
            数据读取错误：{fetchError}
          </div>
        </div>
      )}

      {/* 核心工作台内容 */}
      <div className="flex-1">
        {activeTab === "manage" ? (
          <FrameManagerView
            frames={frames}
            loading={loading}
            user={user}
            onRefresh={fetchFrames}
            onRequireAuth={() => setAuthModalOpen(true)}
          />
        ) : (
          <CatalogPreviewView frames={frames} />
        )}
      </div>

      {/* 登录 / 注册弹窗 */}
      <AuthModal
        isOpen={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onSuccess={fetchFrames}
      />
    </div>
  );
}
