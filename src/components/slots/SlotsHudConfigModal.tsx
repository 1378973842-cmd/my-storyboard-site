import React, { memo, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Eye, EyeOff, ImagePlus, Info, Loader2, RotateCcw, Upload, X } from 'lucide-react';
import { SLOTS_DEFAULT_HUD_PATHS } from '../../constants/slotsSpecs';
import { uploadSlotsImage } from '../../lib/slots/uploadSlotsImage';
import { useSlotsStore } from '../../store/useSlotsStore';
import { cn } from '../../lib/utils';

type HudSlot = 'top' | 'bottom';

export const SlotsHudConfigModal = memo(function SlotsHudConfigModal({
  open,
  onClose,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  onNotify?: (text: string, level?: 'info' | 'success' | 'error') => void;
}) {
  const hudAssets = useSlotsStore((s) => s.hudAssets);
  const setHudAssets = useSlotsStore((s) => s.setHudAssets);
  const resetHudAssetsToDefault = useSlotsStore((s) => s.resetHudAssetsToDefault);

  const topInputRef = useRef<HTMLInputElement | null>(null);
  const bottomInputRef = useRef<HTMLInputElement | null>(null);

  const [uploadingSlot, setUploadingSlot] = useState<HudSlot | null>(null);
  const [previewFailed, setPreviewFailed] = useState<{ top: boolean; bottom: boolean }>({
    top: false,
    bottom: false,
  });

  useEffect(() => {
    setPreviewFailed((prev) => ({ ...prev, top: false }));
  }, [hudAssets.topBarUrl]);

  useEffect(() => {
    setPreviewFailed((prev) => ({ ...prev, bottom: false }));
  }, [hudAssets.bottomBarUrl]);

  const handleUpload = async (slot: HudSlot, file: File) => {
    setUploadingSlot(slot);
    try {
      const res = await uploadSlotsImage(file);
      if (slot === 'top') {
        setHudAssets({ topBarUrl: res.url, showRealHud: true });
      } else {
        setHudAssets({ bottomBarUrl: res.url, showRealHud: true });
      }
      onNotify?.(`已更新平台 ${slot === 'top' ? '顶部' : '底部'} UI 贴图`, 'success');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : '平台 UI 贴图上传失败', 'error');
    } finally {
      setUploadingSlot(null);
    }
  };

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="slots-hud-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
        >
          <motion.div
            key="slots-hud-modal-panel"
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 10 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl overflow-hidden rounded-2xl border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] text-[var(--color-on-surface)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--color-outline-variant)]/35 px-5 py-3.5">
              <div>
                <h2 className="text-sm font-semibold">平台 UI 贴图配置（iPad / iPhone 自动变位）</h2>
                <p className="mt-0.5 text-[11px] text-[var(--color-on-surface)]/60">
                  同时服务于舞台实机叠加预览与分层 PSD 导出时的 ipad / iphone 顶层参考组
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg p-1.5 text-[var(--color-on-surface)]/60 hover:bg-[var(--color-surface-container-high)] hover:text-[var(--color-on-surface)]"
                aria-label="关闭平台 UI 配置"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              {/* 显示模式与透明度控制 */}
              <div className="grid gap-3 rounded-xl border border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] p-3.5 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold">舞台叠加模式</div>
                    <div className="text-[11px] text-[var(--color-on-surface)]/60">
                      贴图加载失败时自动降级为斜线警示框
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setHudAssets({ showRealHud: !hudAssets.showRealHud })}
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors',
                      hudAssets.showRealHud
                        ? 'border-[var(--color-primary)]/60 bg-[var(--color-primary)]/15 text-[var(--color-primary)]'
                        : 'border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] text-[var(--color-on-surface)]/75',
                    )}
                  >
                    {hudAssets.showRealHud ? (
                      <>
                        <Eye className="h-3.5 w-3.5" />
                        真实 UI 贴图
                      </>
                    ) : (
                      <>
                        <EyeOff className="h-3.5 w-3.5" />
                        纯斜线安全框
                      </>
                    )}
                  </button>
                </div>

                <div className="flex flex-col justify-center gap-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold">HUD 预览不透明度</span>
                    <span className="font-mono text-[11px] text-[var(--color-primary)]">
                      {Math.round(hudAssets.hudOpacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={30}
                    max={100}
                    step={5}
                    value={Math.round(hudAssets.hudOpacity * 100)}
                    onChange={(e) =>
                      setHudAssets({ hudOpacity: Math.max(0.3, Math.min(1, Number(e.target.value) / 100)) })
                    }
                    className="w-full accent-[var(--color-primary)]"
                  />
                </div>
              </div>

              {/* 顶部 UI 栏 (1960×96) */}
              <div className="space-y-2 rounded-xl border border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold">顶部平台 UI 栏（1960×96）</div>
                    <div className="truncate text-[10px] text-[var(--color-on-surface)]/55">
                      iPad: (0, 0) 1960×96 · iPhone: (0, 149) 1960×98
                    </div>
                  </div>
                  <input
                    ref={topInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUpload('top', f);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploadingSlot === 'top'}
                    onClick={() => topInputRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] px-2.5 py-1 text-xs font-medium hover:border-[var(--color-primary)]"
                  >
                    {uploadingSlot === 'top' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Upload className="h-3.5 w-3.5" />
                    )}
                    上传 / 替换顶部栏
                  </button>
                </div>

                <div className="flex h-12 items-center justify-center overflow-hidden rounded-lg border border-[var(--color-outline-variant)]/40 bg-[#111318]">
                  {hudAssets.topBarUrl && !previewFailed.top ? (
                    <img
                      src={hudAssets.topBarUrl}
                      alt="顶部平台 UI 栏"
                      onError={() => setPreviewFailed((p) => ({ ...p, top: true }))}
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-white/55">
                      <ImagePlus className="h-3.5 w-3.5" />
                      暂未检测到 {hudAssets.topBarUrl || SLOTS_DEFAULT_HUD_PATHS.topBarUrl}，已自动降级为斜线框
                    </span>
                  )}
                </div>
              </div>

              {/* 底部 Spin UI 栏 (1960×149) */}
              <div className="space-y-2 rounded-xl border border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold">底部 Spin UI 栏（1960×149）</div>
                    <div className="truncate text-[10px] text-[var(--color-on-surface)]/55">
                      iPad: (0, 1051) 1960×149 · iPhone: (0, 901) 1960×149
                    </div>
                  </div>
                  <input
                    ref={bottomInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUpload('bottom', f);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    disabled={uploadingSlot === 'bottom'}
                    onClick={() => bottomInputRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] px-2.5 py-1 text-xs font-medium hover:border-[var(--color-primary)]"
                  >
                    {uploadingSlot === 'bottom' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Upload className="h-3.5 w-3.5" />
                    )}
                    上传 / 替换底部栏
                  </button>
                </div>

                <div className="flex h-16 items-center justify-center overflow-hidden rounded-lg border border-[var(--color-outline-variant)]/40 bg-[#111318]">
                  {hudAssets.bottomBarUrl && !previewFailed.bottom ? (
                    <img
                      src={hudAssets.bottomBarUrl}
                      alt="底部 Spin UI 栏"
                      onError={() => setPreviewFailed((p) => ({ ...p, bottom: true }))}
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-white/55">
                      <ImagePlus className="h-3.5 w-3.5" />
                      暂未检测到 {hudAssets.bottomBarUrl || SLOTS_DEFAULT_HUD_PATHS.bottomBarUrl}，已自动降级为斜线框
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-start gap-2 rounded-xl border border-[var(--color-secondary)]/30 bg-[var(--color-secondary)]/10 px-3 py-2 text-[11px] text-[var(--color-on-surface)]/80">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-secondary)]" />
                <span>
                  提示：也可直接将透明背景 PNG 命名为 <code className="font-mono">top-bar.png</code> 与{' '}
                  <code className="font-mono">bottom-bar.png</code> 放入服务端{' '}
                  <code className="font-mono">public/slots-hud/</code> 目录即可对全工程永久生效。
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between border-t border-[var(--color-outline-variant)]/35 bg-[var(--color-surface-container-lowest)]/60 px-5 py-3">
              <button
                type="button"
                onClick={() => {
                  resetHudAssetsToDefault();
                  onNotify?.('已恢复默认 /slots-hud/*.png 路径', 'info');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--color-outline-variant)]/50 px-3 py-1.5 text-xs font-medium text-[var(--color-on-surface)]/80 hover:border-[var(--color-primary)] hover:text-[var(--color-on-surface)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                恢复默认路径
              </button>

              <button
                type="button"
                onClick={onClose}
                className="rounded-xl bg-[var(--color-primary)] px-4 py-1.5 text-xs font-semibold text-[var(--color-on-primary-fixed)] hover:opacity-95"
              >
                完成
              </button>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
});
