import React, { memo, useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  Eraser,
  Loader2,
  Paintbrush,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { runSlotsNb3MaskRepaint } from '../../lib/slots/slotsNb3Client';
import { uploadSlotsImage } from '../../lib/slots/uploadSlotsImage';
import { cn } from '../../lib/utils';

const MAX_UNDO_STEPS = 20;

const CHECKERBOARD_BG: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, var(--color-surface-container-high) 25%, transparent 25%, transparent 75%, var(--color-surface-container-high) 75%), linear-gradient(45deg, var(--color-surface-container-high) 25%, transparent 25%, transparent 75%, var(--color-surface-container-high) 75%)',
  backgroundSize: '18px 18px',
  backgroundPosition: '0 0, 9px 9px',
};

export const SlotsMaskRepaintModal = memo(function SlotsMaskRepaintModal({
  open,
  imageUrl,
  assetName,
  onClose,
  onCompleted,
  onNotify,
}: {
  open: boolean;
  imageUrl: string;
  assetName: string;
  onClose: () => void;
  onCompleted: (newImageUrl: string) => void;
  onNotify?: (text: string, level?: 'info' | 'success' | 'error') => void;
}) {
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const undoStackRef = useRef<ImageData[]>([]);
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [imgSize, setImgSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [loadingImage, setLoadingImage] = useState(false);
  const [imageError, setImageError] = useState('');
  const [tool, setTool] = useState<'brush' | 'eraser'>('brush');
  const [brushSize, setBrushSize] = useState(44);
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [undoCount, setUndoCount] = useState(0);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number; visible: boolean }>({
    x: 0,
    y: 0,
    visible: false,
  });

  // 打开弹窗或切换图片时重置状态并同步加载原图到常驻双层画板
  useEffect(() => {
    setPrompt('');
    setTool('brush');
    setSubmitError('');
    setImageError('');
    setCursorPos({ x: 0, y: 0, visible: false });
    undoStackRef.current = [];
    setUndoCount(0);

    if (!open || !imageUrl) {
      setLoadingImage(false);
      setImgSize({ w: 0, h: 0 });
      return;
    }

    let cancelled = false;
    let objUrl = '';
    setLoadingImage(true);

    (async () => {
      try {
        const res = await fetch(imageUrl, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`拉取原图失败（HTTP ${res.status}）`);
        const blob = await res.blob();
        if (cancelled) return;

        objUrl = URL.createObjectURL(blob);
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('原图解码失败'));
          el.src = objUrl;
        });
        if (cancelled) return;

        const w = Math.max(1, img.naturalWidth || img.width);
        const h = Math.max(1, img.naturalHeight || img.height);
        const base = baseCanvasRef.current;
        const mask = maskCanvasRef.current;
        if (!base || !mask) {
          throw new Error('画板初始化失败，请重试');
        }

        base.width = w;
        base.height = h;
        mask.width = w;
        mask.height = h;

        const bCtx = base.getContext('2d');
        if (bCtx) {
          bCtx.clearRect(0, 0, w, h);
          bCtx.drawImage(img, 0, 0, w, h);
        }
        const mCtx = mask.getContext('2d');
        if (mCtx) {
          mCtx.clearRect(0, 0, w, h);
        }
        setImgSize({ w, h });
      } catch (err) {
        if (!cancelled) {
          setImageError(err instanceof Error ? err.message : '加载原图失败');
        }
      } finally {
        if (objUrl) URL.revokeObjectURL(objUrl);
        if (!cancelled) setLoadingImage(false);
      }
    })();

    return () => {
      cancelled = true;
      abortRef.current?.abort();
    };
  }, [open, imageUrl]);

  const pushUndoSnapshot = useCallback(() => {
    const mask = maskCanvasRef.current;
    const ctx = mask?.getContext('2d');
    if (!mask || !ctx || !mask.width || !mask.height) return;
    const snap = ctx.getImageData(0, 0, mask.width, mask.height);
    const next = [...undoStackRef.current, snap].slice(-MAX_UNDO_STEPS);
    undoStackRef.current = next;
    setUndoCount(next.length);
  }, []);

  const handleUndo = useCallback(() => {
    const mask = maskCanvasRef.current;
    const ctx = mask?.getContext('2d');
    if (!mask || !ctx || undoStackRef.current.length === 0) return;
    const stack = [...undoStackRef.current];
    const prev = stack.pop();
    undoStackRef.current = stack;
    setUndoCount(stack.length);
    if (prev) ctx.putImageData(prev, 0, 0);
  }, []);

  const handleClearMask = useCallback(() => {
    const mask = maskCanvasRef.current;
    const ctx = mask?.getContext('2d');
    if (!mask || !ctx) return;
    pushUndoSnapshot();
    ctx.clearRect(0, 0, mask.width, mask.height);
  }, [pushUndoSnapshot]);

  // 支持 Ctrl+Z 撤销
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        const tag = ((e.target as HTMLElement | null)?.tagName || '').toLowerCase();
        if (tag === 'textarea' || tag === 'input') return;
        e.preventDefault();
        handleUndo();
      } else if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, handleUndo, onClose, submitting]);

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const mask = maskCanvasRef.current!;
    const rect = mask.getBoundingClientRect();
    const scaleX = mask.width / Math.max(1, rect.width);
    const scaleY = mask.height / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const drawSegment = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const mask = maskCanvasRef.current;
    const ctx = mask?.getContext('2d');
    if (!mask || !ctx) return;
    const rect = mask.getBoundingClientRect();
    const scale = mask.width / Math.max(1, rect.width);
    const strokePx = Math.max(4, brushSize * scale);

    ctx.save();
    ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
    ctx.strokeStyle = '#ef4444';
    ctx.fillStyle = '#ef4444';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = strokePx;

    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || loadingImage || submitting) return;
    const mask = maskCanvasRef.current;
    if (!mask) return;
    e.preventDefault();
    mask.setPointerCapture(e.pointerId);
    pushUndoSnapshot();
    setSubmitError('');
    drawingRef.current = true;
    const pt = getCanvasPoint(e);
    lastPtRef.current = pt;
    drawSegment(pt, { x: pt.x + 0.01, y: pt.y + 0.01 });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const mask = maskCanvasRef.current;
    if (mask) {
      const rect = mask.getBoundingClientRect();
      setCursorPos({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        visible: true,
      });
    }
    if (!drawingRef.current || !lastPtRef.current) return;
    const pt = getCanvasPoint(e);
    drawSegment(lastPtRef.current, pt);
    lastPtRef.current = pt;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPtRef.current = null;
    try {
      maskCanvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  const handleSubmit = async () => {
    const mask = maskCanvasRef.current;
    const mCtx = mask?.getContext('2d');
    if (!mask || !mCtx || !imgSize.w || !imgSize.h) return;

    const cleanPrompt = prompt.trim();
    if (!cleanPrompt) {
      const msg = '请输入需要修改的局部提示词描述';
      setSubmitError(msg);
      onNotify?.(msg, 'error');
      return;
    }

    const srcData = mCtx.getImageData(0, 0, mask.width, mask.height);
    const px = srcData.data;
    let hasPaintedPixel = false;
    for (let i = 3; i < px.length; i += 4) {
      if (px[i] > 10) {
        hasPaintedPixel = true;
        break;
      }
    }
    if (!hasPaintedPixel) {
      const msg = '请先用画笔涂抹需要修改的局部区域';
      setSubmitError(msg);
      onNotify?.(msg, 'error');
      return;
    }

    // 合成与原图像素完全一致的黑白蒙版 PNG（黑底 #000000，修改区纯白 #FFFFFF）
    const outCanvas = document.createElement('canvas');
    outCanvas.width = mask.width;
    outCanvas.height = mask.height;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) return;

    const bwImg = outCtx.createImageData(mask.width, mask.height);
    const out = bwImg.data;
    for (let i = 0; i < px.length; i += 4) {
      const active = px[i + 3] > 10 ? 255 : 0;
      out[i] = active;
      out[i + 1] = active;
      out[i + 2] = active;
      out[i + 3] = 255;
    }
    outCtx.putImageData(bwImg, 0, 0);

    const blob = await new Promise<Blob | null>((resolve) =>
      outCanvas.toBlob((b) => resolve(b), 'image/png'),
    );
    if (!blob) {
      setSubmitError('蒙版 PNG 生成失败');
      return;
    }

    const maskFile = new File([blob], `slots-mask-${Date.now()}.png`, { type: 'image/png' });
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setSubmitting(true);
    setSubmitError('');
    onNotify?.(`正在上传蒙版并执行「${assetName}」局部重绘…`, 'info');
    try {
      const uploaded = await uploadSlotsImage(maskFile);
      const res = await runSlotsNb3MaskRepaint(
        {
          imageUrl,
          maskUrl: uploaded.url,
          prompt: cleanPrompt,
        },
        { signal: ctrl.signal },
      );
      onCompleted(res.url);
      onNotify?.(`「${assetName}」局部重绘完成`, 'success');
      onClose();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        onNotify?.('已取消局部重绘', 'info');
      } else {
        const msg = err instanceof Error ? err.message : '局部重绘失败';
        setSubmitError(msg);
        onNotify?.(msg, 'error');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="slots-mask-repaint-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => !submitting && onClose()}
          className="fixed inset-0 z-[125] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <motion.div
            key="slots-mask-repaint-panel"
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] text-[var(--color-on-surface)] shadow-2xl"
          >
            {/* 顶部标题 */}
            <div className="flex items-center justify-between border-b border-[var(--color-outline-variant)]/35 px-5 py-3">
              <div>
                <h2 className="flex items-center gap-2 text-sm font-semibold">
                  <Paintbrush className="h-4 w-4 text-[var(--color-primary)]" />
                  NB3 局部涂抹重绘 · {assetName}
                </h2>
                <p className="mt-0.5 text-[11px] text-[var(--color-on-surface)]/60">
                  涂抹红色遮罩区域并填写局部修改需求（原始像素 {imgSize.w || '-'}×{imgSize.h || '-'}，保持未涂抹区域像素完整不动）
                </p>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="rounded-lg p-1.5 text-[var(--color-on-surface)]/60 hover:bg-[var(--color-surface-container-high)] hover:text-[var(--color-on-surface)] disabled:opacity-40"
                aria-label="关闭局部重绘弹窗"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* 画笔工具条 */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-outline-variant)]/30 bg-[var(--color-surface-container-lowest)]/75 px-5 py-2.5">
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-0.5 rounded-xl border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-low)] p-0.5">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setTool('brush')}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                      tool === 'brush'
                        ? 'bg-[var(--color-primary)] text-[var(--color-on-primary-fixed)]'
                        : 'text-[var(--color-on-surface)]/75 hover:text-[var(--color-on-surface)]',
                    )}
                  >
                    <Paintbrush className="h-3.5 w-3.5" />
                    画笔涂抹
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setTool('eraser')}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                      tool === 'eraser'
                        ? 'bg-[var(--color-primary)] text-[var(--color-on-primary-fixed)]'
                        : 'text-[var(--color-on-surface)]/75 hover:text-[var(--color-on-surface)]',
                    )}
                  >
                    <Eraser className="h-3.5 w-3.5" />
                    橡皮擦
                  </button>
                </div>

                <div className="flex items-center gap-2 pl-2 text-xs">
                  <span className="text-[var(--color-on-surface)]/70">笔刷粗细</span>
                  <input
                    type="range"
                    min={12}
                    max={120}
                    step={2}
                    disabled={submitting}
                    value={brushSize}
                    onChange={(e) => setBrushSize(Number(e.target.value))}
                    className="w-28 accent-[var(--color-primary)]"
                  />
                  <span className="w-10 font-mono text-[11px] text-[var(--color-primary)]">
                    {brushSize}px
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={submitting || undoCount === 0}
                  onClick={handleUndo}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] px-2.5 py-1 text-xs font-medium hover:border-[var(--color-primary)] disabled:opacity-40"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                  撤销 ({undoCount})
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleClearMask}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] px-2.5 py-1 text-xs font-medium hover:border-red-400/60 hover:text-red-400 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  清空蒙版
                </button>
              </div>
            </div>

            {/* 主交互区：双层 Canvas + 提示词 */}
            <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-5 md:grid-cols-[1fr_280px]">
              <div
                style={CHECKERBOARD_BG}
                className="relative flex min-h-[340px] items-center justify-center overflow-hidden rounded-2xl border border-[var(--color-outline-variant)]/50 p-3"
              >
                <div
                  className={cn(
                    'relative flex max-h-[54vh] max-w-full items-center justify-center transition-opacity',
                    (loadingImage || Boolean(imageError)) && 'pointer-events-none opacity-0',
                  )}
                >
                  <canvas
                    ref={baseCanvasRef}
                    className="block max-h-[54vh] max-w-full rounded-lg object-contain shadow-lg"
                  />
                  <canvas
                    ref={maskCanvasRef}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={handlePointerUp}
                    onPointerLeave={() => setCursorPos((p) => ({ ...p, visible: false }))}
                    className="absolute inset-0 h-full w-full cursor-none touch-none rounded-lg opacity-55"
                  />
                  {cursorPos.visible && !submitting && !loadingImage && !imageError ? (
                    <div
                      style={{
                        left: cursorPos.x,
                        top: cursorPos.y,
                        width: brushSize,
                        height: brushSize,
                        transform: 'translate(-50%, -50%)',
                      }}
                      className={cn(
                        'pointer-events-none absolute rounded-full border-2 shadow',
                        tool === 'eraser'
                          ? 'border-white bg-black/25'
                          : 'border-red-300 bg-red-500/20',
                      )}
                    />
                  ) : null}
                </div>

                {loadingImage ? (
                  <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/25 text-xs text-[var(--color-on-surface)]/80 backdrop-blur-[1px]">
                    <Loader2 className="h-6 w-6 animate-spin text-[var(--color-primary)]" />
                    <span>正在加载高清原图…</span>
                  </div>
                ) : imageError ? (
                  <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-black/35 px-4 text-xs text-red-400">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{imageError}</span>
                  </div>
                ) : null}
              </div>

              {/* 右侧局部修改提示词与提交 */}
              <div className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] p-3.5">
                <div className="space-y-2.5">
                  <label
                    htmlFor="slots-mask-repaint-prompt"
                    className="block text-xs font-semibold text-[var(--color-on-surface)]"
                  >
                    局部修改提示词（必填）
                  </label>
                  <textarea
                    id="slots-mask-repaint-prompt"
                    rows={6}
                    disabled={submitting}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="例如：把人物眼神修自然 / 去掉多余手指 / 抹掉背景乱码文字 / 把此处宝石改为翡翠绿"
                    className="w-full resize-y rounded-xl border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] p-2.5 text-xs leading-relaxed text-[var(--color-on-surface)] outline-none focus:border-[var(--color-primary)]"
                  />
                  <p className="text-[11px] leading-relaxed text-[var(--color-on-surface)]/55">
                    说明：提交后将上传与原图等像素的黑白蒙版，并由后端按软羽化边缘将局部结果融合回原图。
                  </p>
                  {submitError ? (
                    <div className="flex items-start gap-1.5 rounded-xl border border-red-500/40 bg-red-500/10 p-2 text-[11px] text-red-400">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{submitError}</span>
                    </div>
                  ) : null}
                </div>

                <div className="space-y-2 pt-2">
                  <button
                    type="button"
                    disabled={submitting || loadingImage || Boolean(imageError)}
                    onClick={() => void handleSubmit()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--color-primary)] px-3 py-2.5 text-xs font-semibold text-[var(--color-on-primary-fixed)] transition-opacity hover:opacity-95 disabled:opacity-60"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        正在执行 NB3 局部重绘…
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-3.5 w-3.5" />
                        执行 NB3 局部重绘
                      </>
                    )}
                  </button>
                  {submitting ? (
                    <button
                      type="button"
                      onClick={() => abortRef.current?.abort()}
                      className="w-full rounded-xl border border-[var(--color-outline-variant)]/50 py-1.5 text-xs text-[var(--color-on-surface)]/80 hover:border-red-400/60 hover:text-red-400"
                    >
                      取消当前任务
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
});
