import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  CheckCircle2,
  Crop,
  ImagePlus,
  Loader2,
  Lock,
  LockOpen,
  Maximize2,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import {
  SLOTS_CANVAS_SPEC,
  SLOTS_HUD_MASKS,
  SLOTS_IPHONE_CROP_BANDS,
  SLOTS_LAYOUT_GUIDES,
  SLOTS_LAYOUT_PRESET_LABELS,
  SLOTS_VIEW_MODE_LABELS,
} from '../../constants/slotsSpecs';
import { isSupportedSlotsImageFile } from '../../lib/slots/uploadSlotsImage';
import { resolveSlotsAssetImage, useSlotsStore } from '../../store/useSlotsStore';
import { cn } from '../../lib/utils';
import type { SlotsRect } from '../../types/slots';
import { SlotsPhonePreviewPip } from './SlotsPhonePreviewPip';

type ZoomMode = 'fit' | 0.5 | 0.75 | 1;
type ResizeHandle = 'nw' | 'ne' | 'sw' | 'se';

const ZOOM_OPTIONS: Array<{ value: ZoomMode; label: string }> = [
  { value: 'fit', label: '适应' },
  { value: 0.5, label: '50%' },
  { value: 0.75, label: '75%' },
  { value: 1, label: '100%' },
];

const SNAP_THRESHOLD_PX = 8;

function toPercentBox(rect: SlotsRect): React.CSSProperties {
  return {
    left: `${((rect.x / SLOTS_CANVAS_SPEC.width) * 100).toFixed(3)}%`,
    top: `${((rect.y / SLOTS_CANVAS_SPEC.height) * 100).toFixed(3)}%`,
    width: `${((rect.width / SLOTS_CANVAS_SPEC.width) * 100).toFixed(3)}%`,
    height: `${((rect.height / SLOTS_CANVAS_SPEC.height) * 100).toFixed(3)}%`,
  };
}

function findNearestSnap(value: number, candidates: number[]): { snapped: number; hit: number | null } {
  let bestDist = SNAP_THRESHOLD_PX + 0.001;
  let bestTarget: number | null = null;
  for (const c of candidates) {
    const d = Math.abs(value - c);
    if (d < bestDist) {
      bestDist = d;
      bestTarget = c;
    }
  }
  return bestTarget !== null ? { snapped: bestTarget, hit: bestTarget } : { snapped: value, hit: null };
}

export const SlotsStageCanvas = memo(function SlotsStageCanvas({
  onUploadFile,
  uploading = false,
  conceptCropMode = false,
  onCancelConceptCrop,
  onCompleteConceptCrop,
}: {
  onUploadFile: (file: File) => void | Promise<void>;
  uploading?: boolean;
  conceptCropMode?: boolean;
  onCancelConceptCrop?: () => void;
  onCompleteConceptCrop?: (rect: SlotsRect) => void | Promise<void>;
}) {
  const stageDisplayMode = useSlotsStore((s) => s.stageDisplayMode);
  const viewMode = useSlotsStore((s) => s.viewMode);
  const layoutPreset = useSlotsStore((s) => s.layoutPreset);
  const activeHudMasks = useSlotsStore((s) => s.activeHudMasks);
  const showLayoutGuides = useSlotsStore((s) => s.showLayoutGuides);
  const grayscaleCheck = useSlotsStore((s) => s.grayscaleCheck);
  const hudAssets = useSlotsStore((s) => s.hudAssets);
  const guideLines = useSlotsStore((s) => s.guideLines);
  const conceptTrace = useSlotsStore((s) => s.conceptTrace);
  const showJpPlaceholder = useSlotsStore((s) => s.showJpPlaceholder);
  const showPhonePreview = useSlotsStore((s) => s.showPhonePreview);
  const assets = useSlotsStore((s) => s.assets);
  const selectedAssetId = useSlotsStore((s) => s.selectedAssetId);
  const selectedVariantId = useSlotsStore((s) => s.selectedVariantId);

  const selectAsset = useSlotsStore((s) => s.selectAsset);
  const setAssetBounds = useSlotsStore((s) => s.setAssetBounds);
  const addGuideLine = useSlotsStore((s) => s.addGuideLine);
  const updateGuideLine = useSlotsStore((s) => s.updateGuideLine);
  const removeGuideLine = useSlotsStore((s) => s.removeGuideLine);
  const clearGuideLines = useSlotsStore((s) => s.clearGuideLines);

  const [zoom, setZoom] = useState<ZoomMode>('fit');
  const [dragOver, setDragOver] = useState(false);
  const [unlockBgDrag, setUnlockBgDrag] = useState(false);
  const [hudImgFailed, setHudImgFailed] = useState<{ top: boolean; bottom: boolean }>({
    top: false,
    bottom: false,
  });

  const [draftTransform, setDraftTransform] = useState<{
    assetId: string;
    bounds: SlotsRect;
  } | null>(null);
  const [snapLine, setSnapLine] = useState<{ x: number | null; y: number | null }>({
    x: null,
    y: null,
  });
  const [draftGuide, setDraftGuide] = useState<{ id: string; axis: 'x' | 'y'; pos: number } | null>(
    null,
  );
  const [cropDraftRect, setCropDraftRect] = useState<SlotsRect | null>(null);

  const boardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!conceptCropMode) {
      setCropDraftRect(null);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancelConceptCrop?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [conceptCropMode, onCancelConceptCrop]);

  useEffect(() => {
    setHudImgFailed((prev) => ({ ...prev, top: false }));
  }, [hudAssets.topBarUrl]);

  useEffect(() => {
    setHudImgFailed((prev) => ({ ...prev, bottom: false }));
  }, [hudAssets.bottomBarUrl]);

  const selectedAsset = useMemo(
    () => assets.find((a) => a.id === selectedAssetId) || assets[0] || null,
    [assets, selectedAssetId],
  );

  const getDisplayBounds = (asset: typeof assets[number]): SlotsRect => {
    if (draftTransform && draftTransform.assetId === asset.id) {
      return draftTransform.bounds;
    }
    return asset.targetBounds;
  };

  // 严格按 asset.zIndex 升序排列当前视图可见图层
  const visibleLayers = useMemo(() => {
    return assets
      .filter((asset) => asset.visible && asset.viewModes.includes(viewMode))
      .map((asset) => {
        const url = resolveSlotsAssetImage(
          asset,
          asset.id === selectedAssetId ? selectedVariantId : undefined,
        );
        return { asset, url };
      })
      .filter((entry): entry is { asset: typeof entry.asset; url: string } => Boolean(entry.url))
      .sort((a, b) => (a.asset.zIndex ?? 0) - (b.asset.zIndex ?? 0));
  }, [assets, viewMode, selectedAssetId, selectedVariantId]);

  const activeGuides = SLOTS_LAYOUT_GUIDES[layoutPreset] || [];
  const primaryReelRect = activeGuides[0] || null;

  // 磁吸候选线（画布边与中轴 + 布局框边与中轴 + 用户青色参考线）
  const snapCandidates = useMemo(() => {
    const xs = new Set<number>([0, SLOTS_CANVAS_SPEC.width / 2, SLOTS_CANVAS_SPEC.width]);
    const ys = new Set<number>([0, SLOTS_CANVAS_SPEC.height / 2, SLOTS_CANVAS_SPEC.height]);
    for (const g of activeGuides) {
      xs.add(Math.round(g.x));
      xs.add(Math.round(g.x + g.width / 2));
      xs.add(Math.round(g.x + g.width));
      ys.add(Math.round(g.y));
      ys.add(Math.round(g.y + g.height / 2));
      ys.add(Math.round(g.y + g.height));
    }
    for (const line of guideLines) {
      if (line.axis === 'x') xs.add(line.pos);
      else ys.add(line.pos);
    }
    return { x: Array.from(xs), y: Array.from(ys) };
  }, [activeGuides, guideLines]);

  const realHudMode: 'iphone' | 'ipad' | null = useMemo(() => {
    if (!hudAssets.showRealHud) return null;
    if (activeHudMasks.includes('iphone')) return 'iphone';
    if (activeHudMasks.includes('ipad')) return 'ipad';
    return null;
  }, [hudAssets.showRealHud, activeHudMasks]);

  const topHudReady = Boolean(realHudMode && hudAssets.topBarUrl && !hudImgFailed.top);
  const bottomHudReady = Boolean(realHudMode && hudAssets.bottomBarUrl && !hudImgFailed.bottom);

  const symbolAssets = useMemo(
    () => assets.filter((a) => a.category === 'symbol'),
    [assets],
  );
  const matrixPrimarySymbols = useMemo(() => symbolAssets.slice(0, 15), [symbolAssets]);
  const matrixExtraSymbols = useMemo(() => symbolAssets.slice(15), [symbolAssets]);

  const jpPlaceholderRect: SlotsRect = useMemo(() => {
    const jpAsset = assets.find((a) => a.id === 'header_jackpot' && a.viewModes.includes(viewMode));
    if (jpAsset) return jpAsset.targetBounds;
    const jpGuide = activeGuides.find((g) => /JP|奖池/i.test(g.label || ''));
    if (jpGuide) return jpGuide;
    return { x: 337, y: 236, width: 1017, height: 185 };
  }, [assets, viewMode, activeGuides]);

  const startAssetInteraction = (
    e: React.PointerEvent,
    asset: typeof assets[number],
    mode: 'move' | 'resize',
    handle?: ResizeHandle,
  ) => {
    if (e.button !== 0) return;
    if (asset.category === 'bg' && !unlockBgDrag) return;
    const board = boardRef.current;
    if (!board) return;

    e.preventDefault();
    e.stopPropagation();
    selectAsset(asset.id);

    const rect = board.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startBounds = { ...asset.targetBounds };
    const aspect = startBounds.width / Math.max(1, startBounds.height);
    let latestBounds: SlotsRect = { ...startBounds };

    setDraftTransform({ assetId: asset.id, bounds: startBounds });

    const onMove = (ev: PointerEvent) => {
      const dx = ((ev.clientX - startClientX) / rect.width) * SLOTS_CANVAS_SPEC.width;
      const dy = ((ev.clientY - startClientY) / rect.height) * SLOTS_CANVAS_SPEC.height;
      const disableSnap = ev.altKey;

      if (mode === 'move') {
        let nextX = startBounds.x + dx;
        let nextY = startBounds.y + dy;
        let hitX: number | null = null;
        let hitY: number | null = null;

        if (!disableSnap) {
          const leftSnap = findNearestSnap(nextX, snapCandidates.x);
          const centerSnap = findNearestSnap(nextX + startBounds.width / 2, snapCandidates.x);
          const rightSnap = findNearestSnap(nextX + startBounds.width, snapCandidates.x);

          const xChoices = [
            { delta: leftSnap.hit !== null ? leftSnap.snapped - nextX : Infinity, hit: leftSnap.hit },
            {
              delta: centerSnap.hit !== null ? centerSnap.snapped - (nextX + startBounds.width / 2) : Infinity,
              hit: centerSnap.hit,
            },
            {
              delta: rightSnap.hit !== null ? rightSnap.snapped - (nextX + startBounds.width) : Infinity,
              hit: rightSnap.hit,
            },
          ].sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta));

          if (xChoices[0].hit !== null) {
            nextX += xChoices[0].delta;
            hitX = xChoices[0].hit;
          }

          const topSnap = findNearestSnap(nextY, snapCandidates.y);
          const midSnap = findNearestSnap(nextY + startBounds.height / 2, snapCandidates.y);
          const botSnap = findNearestSnap(nextY + startBounds.height, snapCandidates.y);

          const yChoices = [
            { delta: topSnap.hit !== null ? topSnap.snapped - nextY : Infinity, hit: topSnap.hit },
            {
              delta: midSnap.hit !== null ? midSnap.snapped - (nextY + startBounds.height / 2) : Infinity,
              hit: midSnap.hit,
            },
            {
              delta: botSnap.hit !== null ? botSnap.snapped - (nextY + startBounds.height) : Infinity,
              hit: botSnap.hit,
            },
          ].sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta));

          if (yChoices[0].hit !== null) {
            nextY += yChoices[0].delta;
            hitY = yChoices[0].hit;
          }
        }

        latestBounds = {
          ...startBounds,
          x: Math.round(nextX),
          y: Math.round(nextY),
        };
        setSnapLine({ x: hitX, y: hitY });
        setDraftTransform({ assetId: asset.id, bounds: latestBounds });
        return;
      }

      // 四角缩放（默认锁比例，按住 Shift 自由拉伸）
      const minSize = 24;
      const keepRatio = !ev.shiftKey;
      const anchorRight = startBounds.x + startBounds.width;
      const anchorBottom = startBounds.y + startBounds.height;

      let rawW = startBounds.width + (handle === 'ne' || handle === 'se' ? dx : -dx);
      let rawH = startBounds.height + (handle === 'sw' || handle === 'se' ? dy : -dy);

      rawW = Math.max(minSize, rawW);
      rawH = Math.max(minSize, rawH);

      if (keepRatio) {
        if (Math.abs(rawW - startBounds.width) >= Math.abs(rawH - startBounds.height) * aspect) {
          rawH = Math.max(minSize, rawW / aspect);
        } else {
          rawW = Math.max(minSize, rawH * aspect);
        }
      }

      let edgeX = handle === 'ne' || handle === 'se' ? startBounds.x + rawW : anchorRight - rawW;
      let edgeY = handle === 'sw' || handle === 'se' ? startBounds.y + rawH : anchorBottom - rawH;
      let hitX: number | null = null;
      let hitY: number | null = null;

      if (!disableSnap) {
        const sx = findNearestSnap(edgeX, snapCandidates.x);
        const sy = findNearestSnap(edgeY, snapCandidates.y);
        if (sx.hit !== null) {
          hitX = sx.hit;
          rawW = Math.max(
            minSize,
            handle === 'ne' || handle === 'se' ? sx.snapped - startBounds.x : anchorRight - sx.snapped,
          );
          if (keepRatio) rawH = Math.max(minSize, rawW / aspect);
        } else if (sy.hit !== null) {
          hitY = sy.hit;
          rawH = Math.max(
            minSize,
            handle === 'sw' || handle === 'se' ? sy.snapped - startBounds.y : anchorBottom - sy.snapped,
          );
          if (keepRatio) rawW = Math.max(minSize, rawH * aspect);
        }
      }

      const finalW = Math.round(rawW);
      const finalH = Math.round(rawH);
      const finalX =
        handle === 'ne' || handle === 'se' ? startBounds.x : Math.round(anchorRight - finalW);
      const finalY =
        handle === 'sw' || handle === 'se' ? startBounds.y : Math.round(anchorBottom - finalH);

      latestBounds = {
        ...startBounds,
        x: finalX,
        y: finalY,
        width: finalW,
        height: finalH,
      };
      setSnapLine({ x: hitX, y: hitY });
      setDraftTransform({ assetId: asset.id, bounds: latestBounds });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setSnapLine({ x: null, y: null });
      setDraftTransform(null);
      setAssetBounds(asset.id, {
        x: latestBounds.x,
        y: latestBounds.y,
        width: latestBounds.width,
        height: latestBounds.height,
      });
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const clientToCanvasCoord = (clientX: number, clientY: number): { x: number; y: number } => {
    const board = boardRef.current;
    if (!board) return { x: 0, y: 0 };
    const rect = board.getBoundingClientRect();
    const x = ((clientX - rect.left) / Math.max(1, rect.width)) * SLOTS_CANVAS_SPEC.width;
    const y = ((clientY - rect.top) / Math.max(1, rect.height)) * SLOTS_CANVAS_SPEC.height;
    return { x, y };
  };

  const startGuideDrag = (
    e: React.PointerEvent,
    axis: 'x' | 'y',
    existingId?: string,
  ) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const initCoord = clientToCanvasCoord(e.clientX, e.clientY);
    const maxPos = axis === 'x' ? SLOTS_CANVAS_SPEC.width : SLOTS_CANVAS_SPEC.height;
    const initRaw = axis === 'x' ? initCoord.x : initCoord.y;
    const guideId = existingId || addGuideLine(axis, initRaw);
    let latestRaw = initRaw;

    setDraftGuide({
      id: guideId,
      axis,
      pos: Math.max(0, Math.min(maxPos, Math.round(initRaw))),
    });

    const onMove = (ev: PointerEvent) => {
      const c = clientToCanvasCoord(ev.clientX, ev.clientY);
      latestRaw = axis === 'x' ? c.x : c.y;
      setDraftGuide({
        id: guideId,
        axis,
        pos: Math.max(0, Math.min(maxPos, Math.round(latestRaw))),
      });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setDraftGuide(null);
      if (latestRaw < 3 || latestRaw > maxPos - 3) {
        removeGuideLine(guideId);
      } else {
        updateGuideLine(guideId, Math.round(latestRaw));
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    if (!dragOver) setDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const file = Array.from(e.dataTransfer.files || []).find((f) => isSupportedSlotsImageFile(f));
    if (file) {
      void onUploadFile(file);
    }
  };

  const boardFrameStyle: React.CSSProperties =
    zoom === 'fit'
      ? { width: '100%', maxWidth: '1100px' }
      : {
          width: `${Math.round(SLOTS_CANVAS_SPEC.width * zoom) + 20}px`,
          flexShrink: 0,
        };

  if (stageDisplayMode === 'symbol_matrix') {
    return (
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--color-surface)]">
        <div className="flex items-center justify-between border-b border-[var(--color-outline-variant)]/35 bg-[var(--color-surface-container-low)]/70 px-4 py-2 text-xs">
          <span className="font-medium text-[var(--color-on-surface)]/85">
            5×3 符号实机对照棋盘 · 检验色彩区分度、剪影清晰度与单格比例（173×157）
          </span>
          <span className="text-[11px] text-[var(--color-on-surface)]/60">
            共 {symbolAssets.length} 个符号节点 · 点击任意格子编辑
            {grayscaleCheck ? ' · 已开启黑白明度检查' : ''}
          </span>
        </div>

        <div className="flex-1 overflow-auto p-4 md:p-6">
          <motion.div
            initial={{ opacity: 0.85, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            style={grayscaleCheck ? { filter: 'grayscale(100%)' } : undefined}
            className="mx-auto max-w-[1060px] space-y-5"
          >
            <div className="rounded-2xl border border-[var(--color-outline-variant)]/55 bg-[#101216] p-4 shadow-xl md:p-5">
              <div className="mb-3 flex items-center justify-between text-[11px] text-white/65">
                <span>主盘面 5×3 网格（暗色转轮底板实机模拟）</span>
                <span>标准单格 173×157</span>
              </div>
              <div className="grid grid-cols-5 gap-2.5 md:gap-3">
                {Array.from({ length: 15 }).map((_, idx) => {
                  const sym = matrixPrimarySymbols[idx];
                  if (!sym) {
                    return (
                      <div
                        key={`empty-${idx}`}
                        className="flex aspect-[173/157] items-center justify-center rounded-xl border border-dashed border-white/15 bg-white/[0.02] text-[11px] text-white/35"
                      >
                        空槽 #{idx + 1}
                      </div>
                    );
                  }
                  const imgUrl = resolveSlotsAssetImage(
                    sym,
                    sym.id === selectedAssetId ? selectedVariantId : undefined,
                  );
                  const isSel = sym.id === selectedAsset?.id;
                  return (
                    <button
                      key={sym.id}
                      type="button"
                      onClick={() => selectAsset(sym.id)}
                      className={cn(
                        'group relative flex aspect-[173/157] flex-col items-center justify-center overflow-hidden rounded-xl border p-2 transition-all',
                        isSel
                          ? 'border-[var(--color-primary)] bg-[var(--color-primary)]/12 ring-2 ring-[var(--color-primary)]/35'
                          : 'border-white/12 bg-white/[0.04] hover:border-white/35 hover:bg-white/[0.07]',
                      )}
                    >
                      {imgUrl ? (
                        <img
                          src={imgUrl}
                          alt={sym.name}
                          className="h-full w-full object-contain drop-shadow-[0_4px_10px_rgba(0,0,0,0.65)]"
                        />
                      ) : (
                        <div className="flex flex-col items-center gap-1 text-center text-white/40">
                          <ImagePlus className="h-5 w-5 opacity-70" />
                          <span className="text-[10px]">待生成</span>
                        </div>
                      )}
                      <div className="pointer-events-none absolute inset-x-1.5 bottom-1.5 flex items-center justify-between rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white/90 backdrop-blur-sm">
                        <span className="truncate">{sym.name}</span>
                        {sym.approved ? (
                          <CheckCircle2 className="h-3 w-3 shrink-0 text-[var(--color-primary)]" />
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {matrixExtraSymbols.length > 0 ? (
              <div className="rounded-2xl border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-low)] p-4">
                <div className="mb-2.5 text-xs font-semibold text-[var(--color-on-surface)]/75">
                  扩展符号槽位（{matrixExtraSymbols.length} 项）
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5">
                  {matrixExtraSymbols.map((sym) => {
                    const imgUrl = resolveSlotsAssetImage(
                      sym,
                      sym.id === selectedAssetId ? selectedVariantId : undefined,
                    );
                    const isSel = sym.id === selectedAsset?.id;
                    return (
                      <button
                        key={sym.id}
                        type="button"
                        onClick={() => selectAsset(sym.id)}
                        className={cn(
                          'relative flex aspect-square flex-col items-center justify-center overflow-hidden rounded-xl border p-2 transition-all',
                          isSel
                            ? 'border-[var(--color-primary)] bg-[var(--color-primary)]/12'
                            : 'border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] hover:border-[var(--color-outline)]',
                        )}
                      >
                        {imgUrl ? (
                          <img src={imgUrl} alt={sym.name} className="h-full w-full object-contain" />
                        ) : (
                          <span className="text-[11px] text-[var(--color-on-surface)]/45">
                            待上传/生成
                          </span>
                        )}
                        <div className="mt-1 w-full truncate text-center text-[10px] font-medium text-[var(--color-on-surface)]/80">
                          {sym.name}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </motion.div>
        </div>
      </main>
    );
  }

  const xTicks = [0, 200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800];
  const yTicks = [0, 200, 400, 600, 800, 1000];

  const selectedBounds = selectedAsset ? getDisplayBounds(selectedAsset) : null;
  const selectedHasRenderedImage = Boolean(
    selectedAsset && visibleLayers.some((l) => l.asset.id === selectedAsset.id),
  );
  const canInteractiveSelected = Boolean(
    selectedAsset &&
      selectedAsset.visible &&
      selectedAsset.viewModes.includes(viewMode) &&
      (selectedAsset.category !== 'bg' || unlockBgDrag),
  );

  const startConceptCrop = (e: React.PointerEvent) => {
    if (!conceptCropMode || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const startPt = clientToCanvasCoord(e.clientX, e.clientY);
    const clampPt = (pt: { x: number; y: number }) => ({
      x: Math.max(0, Math.min(SLOTS_CANVAS_SPEC.width, Math.round(pt.x))),
      y: Math.max(0, Math.min(SLOTS_CANVAS_SPEC.height, Math.round(pt.y))),
    });
    const p0 = clampPt(startPt);
    let latestRect: SlotsRect = { x: p0.x, y: p0.y, width: 0, height: 0 };
    setCropDraftRect(latestRect);

    const onMove = (ev: PointerEvent) => {
      const p1 = clampPt(clientToCanvasCoord(ev.clientX, ev.clientY));
      latestRect = {
        x: Math.min(p0.x, p1.x),
        y: Math.min(p0.y, p1.y),
        width: Math.abs(p1.x - p0.x),
        height: Math.abs(p1.y - p0.y),
      };
      setCropDraftRect(latestRect);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setCropDraftRect(null);
      if (latestRect.width >= 12 && latestRect.height >= 12) {
        void onCompleteConceptCrop?.(latestRect);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const jpTiers = [
    { label: 'GRAND', amount: '250,000,000', color: '#fbbf24', border: '#f59e0b' },
    { label: 'MAJOR', amount: '80,000,000', color: '#f87171', border: '#ef4444' },
    { label: 'MINOR', amount: '12,000,000', color: '#c084fc', border: '#a855f7' },
    { label: 'MINI', amount: '1,000,000', color: '#60a5fa', border: '#3b82f6' },
  ];

  return (
    <main
      className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--color-surface)]"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 舞台顶部控制条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-outline-variant)]/35 bg-[var(--color-surface-container-low)]/75 px-4 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--color-on-surface)]/75">
          <span className="font-semibold text-[var(--color-on-surface)]">
            {SLOTS_VIEW_MODE_LABELS[viewMode]}
          </span>
          <span>·</span>
          <span>{SLOTS_LAYOUT_PRESET_LABELS[layoutPreset]}</span>
          <span>·</span>
          <span>已叠放 {visibleLayers.length} 层</span>
          {grayscaleCheck ? (
            <span className="rounded bg-zinc-700/80 px-1.5 py-0.5 text-[10px] font-medium text-white">
              黑白检查中
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          {selectedAsset?.category === 'bg' ? (
            <button
              type="button"
              onClick={() => setUnlockBgDrag((v) => !v)}
              className={cn(
                'inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-medium transition-colors',
                unlockBgDrag
                  ? 'border-amber-400/60 bg-amber-400/15 text-amber-300'
                  : 'border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/70',
              )}
              title="背景默认锁定防止误拖，点此可解锁拖拽与缩放"
            >
              {unlockBgDrag ? <LockOpen className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
              {unlockBgDrag ? '背景已解锁' : '背景已锁定'}
            </button>
          ) : null}

          {guideLines.length > 0 ? (
            <button
              type="button"
              onClick={clearGuideLines}
              className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/45 bg-cyan-400/10 px-2 py-0.5 text-[11px] font-medium text-cyan-300 hover:bg-cyan-400/20"
              title="清空全部自由参考线（也可双击单条参考线或拖回标尺删除）"
            >
              <Trash2 className="h-3 w-3" />
              清空参考线 ({guideLines.length})
            </button>
          ) : null}

          <div className="flex items-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] p-0.5">
            {ZOOM_OPTIONS.map((opt) => {
              const active = zoom === opt.value;
              return (
                <button
                  key={String(opt.value)}
                  type="button"
                  onClick={() => setZoom(opt.value)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors',
                    active
                      ? 'bg-[var(--color-primary)] text-[var(--color-on-primary-fixed)]'
                      : 'text-[var(--color-on-surface)]/70 hover:text-[var(--color-on-surface)]',
                  )}
                >
                  {opt.value === 'fit' ? <Maximize2 className="h-2.5 w-2.5" /> : null}
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 1960×1200 等比合成视口（含 20px 标尺框，支持 100% 缩放完整滚动到 (0,0)） */}
      <div className="flex flex-1 overflow-auto p-3 md:p-5">
        <div
          style={boardFrameStyle}
          className="m-auto grid grid-cols-[20px_1fr] grid-rows-[20px_1fr] select-none"
        >
          {/* 左上角刻度原点 */}
          <div className="flex items-center justify-center rounded-tl-lg border-b border-r border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-low)] font-mono text-[8px] text-[var(--color-on-surface)]/55">
            px
          </div>

          {/* 顶部 20px X 标尺（向下拖出水平青色参考线） */}
          <div
            onPointerDown={(e) => startGuideDrag(e, 'y')}
            className="relative cursor-row-resize overflow-hidden rounded-tr-lg border-b border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-low)]"
            title="按住向下拖出水平青色参考线"
          >
            {xTicks.map((tick) => (
              <div
                key={`xt-${tick}`}
                style={{ left: `${(tick / SLOTS_CANVAS_SPEC.width) * 100}%` }}
                className="pointer-events-none absolute bottom-0 top-0 border-l border-[var(--color-outline-variant)]/55 pl-0.5 font-mono text-[9px] leading-[18px] text-[var(--color-on-surface)]/55"
              >
                {tick}
              </div>
            ))}
          </div>

          {/* 左侧 20px Y 标尺（向右拖出垂直青色参考线） */}
          <div
            onPointerDown={(e) => startGuideDrag(e, 'x')}
            className="relative cursor-col-resize overflow-hidden rounded-bl-lg border-r border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-low)]"
            title="按住向右拖出垂直青色参考线"
          >
            {yTicks.map((tick) => (
              <div
                key={`yt-${tick}`}
                style={{ top: `${(tick / SLOTS_CANVAS_SPEC.height) * 100}%` }}
                className="pointer-events-none absolute left-0 right-0 border-t border-[var(--color-outline-variant)]/55 pt-0.5 text-center font-mono text-[8px] leading-none text-[var(--color-on-surface)]/55"
              >
                {tick}
              </div>
            ))}
          </div>

          {/* 1960×1200 主画布区域 */}
          <motion.div
            ref={boardRef}
            key={`${viewMode}-${layoutPreset}`}
            initial={{ opacity: 0.92, scale: 0.992 }}
            animate={{ opacity: 1, scale: 1 }}
            style={
              zoom === 'fit'
                ? undefined
                : {
                    width: `${Math.round(SLOTS_CANVAS_SPEC.width * zoom)}px`,
                    height: `${Math.round(SLOTS_CANVAS_SPEC.height * zoom)}px`,
                  }
            }
            className={cn(
              'relative aspect-[1960/1200] overflow-hidden rounded-br-2xl border bg-[var(--color-surface-container-lowest)] shadow-2xl transition-colors',
              dragOver
                ? 'border-2 border-dashed border-[var(--color-primary)] ring-4 ring-[var(--color-primary)]/20'
                : 'border-[var(--color-outline-variant)]/60',
            )}
          >
            {/* 透明棋盘格底 */}
            <div
              className="pointer-events-none absolute inset-0 opacity-25"
              style={{
                backgroundImage:
                  'linear-gradient(45deg, var(--color-surface-container-high) 25%, transparent 25%, transparent 75%, var(--color-surface-container-high) 75%), linear-gradient(45deg, var(--color-surface-container-high) 25%, transparent 25%, transparent 75%, var(--color-surface-container-high) 75%)',
                backgroundSize: '24px 24px',
                backgroundPosition: '0 0, 12px 12px',
              }}
            />

            {/* 隔离图层栈（按 zIndex 升序 + 黑白明度滤镜，不污染上层 HUD 与参考线） */}
            <div
              className="absolute inset-0 z-[10] isolate"
              style={grayscaleCheck ? { filter: 'grayscale(100%)' } : undefined}
            >
              {conceptTrace.imageUrl &&
              conceptTrace.visible &&
              conceptTrace.placement === 'under' ? (
                <img
                  src={conceptTrace.imageUrl}
                  alt="整机概念底稿（垫底）"
                  draggable={false}
                  style={{ zIndex: 150, opacity: conceptTrace.opacity }}
                  className="pointer-events-none absolute inset-0 h-full w-full object-cover select-none"
                />
              ) : null}

              {visibleLayers.map(({ asset, url }) => {
                const isBg = asset.category === 'bg';
                const isSel = asset.id === selectedAsset?.id;
                const bounds = getDisplayBounds(asset);
                const canDragDirectly = !isBg || unlockBgDrag;

                return (
                  <div
                    key={asset.id}
                    role="button"
                    tabIndex={0}
                    onPointerDown={(e) => {
                      if (canDragDirectly) {
                        startAssetInteraction(e, asset, 'move');
                      } else {
                        e.stopPropagation();
                        selectAsset(asset.id);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectAsset(asset.id);
                      }
                    }}
                    style={{
                      ...toPercentBox(bounds),
                      zIndex: asset.zIndex,
                    }}
                    className={cn(
                      'group absolute overflow-hidden transition-shadow',
                      canDragDirectly ? 'cursor-move' : 'cursor-pointer',
                      isSel && !isBg && 'ring-1 ring-[var(--color-primary)]/70',
                    )}
                    title={`${asset.name} (${bounds.width}×${bounds.height}) · Z:${asset.zIndex}`}
                  >
                    <img
                      src={url}
                      alt={asset.name}
                      draggable={false}
                      className={cn(
                        'pointer-events-none h-full w-full select-none',
                        isBg ? 'object-cover' : 'object-contain',
                      )}
                    />
                  </div>
                );
              })}
            </div>

            {/* 整机概念底稿叠顶描摹层 */}
            {conceptTrace.imageUrl &&
            conceptTrace.visible &&
            conceptTrace.placement === 'over' ? (
              <img
                src={conceptTrace.imageUrl}
                alt="整机概念底稿（叠顶）"
                draggable={false}
                style={{ opacity: conceptTrace.opacity }}
                className="pointer-events-none absolute inset-0 z-[60] h-full w-full object-cover select-none"
              />
            ) : null}

            {/* 真实平台 HUD 贴图叠加层（自动按 iPad / iPhone 变位，加载失败静默降级为斜线框） */}
            {realHudMode === 'iphone' ? (
              <div className="pointer-events-none absolute inset-0 z-[62]">
                <div
                  style={toPercentBox(SLOTS_IPHONE_CROP_BANDS.top)}
                  className="absolute bg-black/70"
                />
                <div
                  style={toPercentBox(SLOTS_IPHONE_CROP_BANDS.bottom)}
                  className="absolute bg-black/70"
                />
              </div>
            ) : null}

            {realHudMode ? (
              <div
                style={{ opacity: hudAssets.hudOpacity }}
                className="pointer-events-none absolute inset-0 z-[65]"
              >
                {hudAssets.topBarUrl && !hudImgFailed.top ? (
                  <img
                    src={hudAssets.topBarUrl}
                    alt={`${realHudMode} 顶部平台 UI`}
                    onError={() => setHudImgFailed((prev) => ({ ...prev, top: true }))}
                    style={toPercentBox(SLOTS_HUD_MASKS[realHudMode].top)}
                    className="absolute object-fill"
                  />
                ) : null}
                {hudAssets.bottomBarUrl && !hudImgFailed.bottom ? (
                  <img
                    src={hudAssets.bottomBarUrl}
                    alt={`${realHudMode} 底部 Spin UI`}
                    onError={() => setHudImgFailed((prev) => ({ ...prev, bottom: true }))}
                    style={toPercentBox(SLOTS_HUD_MASKS[realHudMode].bottom)}
                    className="absolute object-fill"
                  />
                ) : null}
              </div>
            ) : null}

            {/* 精准 SVG 辅助线、HUD 降级斜线遮罩与磁吸线（1960×1200 原生坐标系） */}
            <svg
              viewBox={`0 0 ${SLOTS_CANVAS_SPEC.width} ${SLOTS_CANVAS_SPEC.height}`}
              className="pointer-events-none absolute inset-0 z-[70] h-full w-full"
              preserveAspectRatio="none"
            >
              <defs>
                <pattern
                  id="slots-hatch-ipad"
                  width="24"
                  height="24"
                  patternUnits="userSpaceOnUse"
                  patternTransform="rotate(45)"
                >
                  <rect width="24" height="24" fill="rgba(245, 158, 11, 0.14)" />
                  <line x1="0" y1="0" x2="0" y2="24" stroke="rgba(245, 158, 11, 0.42)" strokeWidth="6" />
                </pattern>
                <pattern
                  id="slots-hatch-iphone"
                  width="22"
                  height="22"
                  patternUnits="userSpaceOnUse"
                  patternTransform="rotate(-45)"
                >
                  <rect width="22" height="22" fill="rgba(239, 68, 68, 0.14)" />
                  <line x1="0" y1="0" x2="0" y2="22" stroke="rgba(239, 68, 68, 0.44)" strokeWidth="6" />
                </pattern>
              </defs>

              {showLayoutGuides ? (
                <g>
                  {activeGuides.map((rect, idx) => (
                    <g key={`guide-${layoutPreset}-${idx}`}>
                      <rect
                        x={rect.x}
                        y={rect.y}
                        width={rect.width}
                        height={rect.height}
                        fill="rgba(141, 205, 255, 0.04)"
                        stroke="#8dcdff"
                        strokeOpacity="0.72"
                        strokeWidth="3"
                        strokeDasharray="12 8"
                      />
                      <rect
                        x={rect.x}
                        y={Math.max(0, rect.y - 30)}
                        width={Math.min(rect.width, 320)}
                        height="28"
                        rx="4"
                        fill="rgba(14, 14, 14, 0.8)"
                      />
                      <text
                        x={rect.x + 10}
                        y={Math.max(20, rect.y - 10)}
                        fill="#8dcdff"
                        fontSize="16"
                        fontWeight="600"
                      >
                        {rect.label} ({rect.width}×{rect.height})
                      </text>
                    </g>
                  ))}

                  {primaryReelRect &&
                  (layoutPreset === 'left_5x3_with_side' ||
                    layoutPreset === 'center_5x3' ||
                    layoutPreset === 'fs_split_jp_stash') ? (
                    <g stroke="#8dcdff" strokeOpacity="0.45" strokeWidth="2" strokeDasharray="6 6">
                      {[1, 2, 3, 4].map((col) => {
                        const gx = primaryReelRect.x + (primaryReelRect.width * col) / 5;
                        return (
                          <line
                            key={`v-${col}`}
                            x1={gx}
                            y1={primaryReelRect.y}
                            x2={gx}
                            y2={primaryReelRect.y + primaryReelRect.height}
                          />
                        );
                      })}
                      {[1, 2].map((row) => {
                        const gy = primaryReelRect.y + (primaryReelRect.height * row) / 3;
                        return (
                          <line
                            key={`h-${row}`}
                            x1={primaryReelRect.x}
                            y1={gy}
                            x2={primaryReelRect.x + primaryReelRect.width}
                            y2={gy}
                          />
                        );
                      })}
                    </g>
                  ) : null}

                  {primaryReelRect && layoutPreset === 'fs_6x5_expanded' ? (
                    <g>
                      {[1, 2, 3, 4].map((col) => {
                        const gx = primaryReelRect.x + (primaryReelRect.width * col) / 5;
                        return (
                          <line
                            key={`fsv-${col}`}
                            x1={gx}
                            y1={primaryReelRect.y}
                            x2={gx}
                            y2={primaryReelRect.y + primaryReelRect.height}
                            stroke="#8dcdff"
                            strokeOpacity="0.42"
                            strokeWidth="2"
                            strokeDasharray="6 6"
                          />
                        );
                      })}
                      {[1, 2, 3, 4, 5].map((row) => {
                        const gy = primaryReelRect.y + (primaryReelRect.height * row) / 6;
                        const isSealDivider = row === 3;
                        return (
                          <line
                            key={`fsh-${row}`}
                            x1={primaryReelRect.x}
                            y1={gy}
                            x2={primaryReelRect.x + primaryReelRect.width}
                            y2={gy}
                            stroke={isSealDivider ? '#ffb866' : '#8dcdff'}
                            strokeOpacity={isSealDivider ? '0.9' : '0.42'}
                            strokeWidth={isSealDivider ? '4' : '2'}
                            strokeDasharray={isSealDivider ? '14 8' : '6 6'}
                          />
                        );
                      })}
                    </g>
                  ) : null}

                  {primaryReelRect && layoutPreset === 'wheel_standard' ? (
                    (() => {
                      const cx = primaryReelRect.x + primaryReelRect.width / 2;
                      const cy = primaryReelRect.y + primaryReelRect.height / 2;
                      const r = Math.min(primaryReelRect.width, primaryReelRect.height) / 2;
                      return (
                        <g>
                          <circle
                            cx={cx}
                            cy={cy}
                            r={r}
                            fill="none"
                            stroke="#ffb866"
                            strokeOpacity="0.82"
                            strokeWidth="3"
                          />
                          <circle
                            cx={cx}
                            cy={cy}
                            r={r * 0.24}
                            fill="none"
                            stroke="#8dcdff"
                            strokeOpacity="0.65"
                            strokeWidth="2.5"
                            strokeDasharray="8 6"
                          />
                          {Array.from({ length: 10 }).map((_, idx) => {
                            const rad = (idx * Math.PI * 2) / 10 - Math.PI / 2;
                            return (
                              <line
                                key={`spoke-${idx}`}
                                x1={cx}
                                y1={cy}
                                x2={cx + Math.cos(rad) * r}
                                y2={cy + Math.sin(rad) * r}
                                stroke="#8dcdff"
                                strokeOpacity="0.45"
                                strokeWidth="2"
                              />
                            );
                          })}
                          <line x1={cx - 32} y1={cy} x2={cx + 32} y2={cy} stroke="#ffb866" strokeWidth="3" />
                          <line x1={cx} y1={cy - 32} x2={cx} y2={cy + 32} stroke="#ffb866" strokeWidth="3" />
                        </g>
                      );
                    })()
                  ) : null}
                </g>
              ) : null}

              {/* iPad HUD 斜线警示（未启用真实贴图或贴图失效时呈现） */}
              {activeHudMasks.includes('ipad') &&
              (realHudMode === null || (realHudMode === 'ipad' && (!topHudReady || !bottomHudReady)))
                ? [
                    ...(realHudMode === 'ipad' && topHudReady ? [] : [SLOTS_HUD_MASKS.ipad.top]),
                    ...(realHudMode === 'ipad' && bottomHudReady ? [] : [SLOTS_HUD_MASKS.ipad.bottom]),
                  ].map((mask, idx) => (
                    <g key={`ipad-${idx}`}>
                      <rect
                        x={mask.x}
                        y={mask.y}
                        width={mask.width}
                        height={mask.height}
                        fill="url(#slots-hatch-ipad)"
                        stroke="#f59e0b"
                        strokeOpacity="0.8"
                        strokeWidth="2"
                      />
                      <text
                        x={mask.x + 28}
                        y={mask.y + mask.height / 2 + 7}
                        fill="#fbbf24"
                        fontSize="20"
                        fontWeight="700"
                      >
                        {mask.label} ({mask.width}×{mask.height})
                      </text>
                    </g>
                  ))
                : null}

              {/* iPhone HUD 斜线警示（未启用真实贴图或贴图失效时呈现） */}
              {activeHudMasks.includes('iphone') &&
              (realHudMode === null || (realHudMode === 'iphone' && (!topHudReady || !bottomHudReady)))
                ? [
                    ...(realHudMode === 'iphone' && topHudReady ? [] : [SLOTS_HUD_MASKS.iphone.top]),
                    ...(realHudMode === 'iphone' && bottomHudReady ? [] : [SLOTS_HUD_MASKS.iphone.bottom]),
                  ].map((mask, idx) => (
                    <g key={`iphone-${idx}`}>
                      <rect
                        x={mask.x}
                        y={mask.y}
                        width={mask.width}
                        height={mask.height}
                        fill="url(#slots-hatch-iphone)"
                        stroke="#ef4444"
                        strokeOpacity="0.82"
                        strokeWidth="2"
                      />
                      <text
                        x={mask.x + mask.width - 360}
                        y={mask.y + mask.height / 2 + 7}
                        fill="#fca5a5"
                        fontSize="20"
                        fontWeight="700"
                      >
                        {mask.label} ({mask.width}×{mask.height})
                      </text>
                    </g>
                  ))
                : null}

              {activeHudMasks.includes('activity_icons')
                ? [SLOTS_HUD_MASKS.activity_icons.left, SLOTS_HUD_MASKS.activity_icons.right].map(
                    (mask, idx) => (
                      <g key={`act-${idx}`}>
                        <rect
                          x={mask.x}
                          y={mask.y}
                          width={mask.width}
                          height={mask.height}
                          fill="rgba(236, 192, 113, 0.1)"
                          stroke="#ecc071"
                          strokeWidth="3"
                          strokeDasharray="10 6"
                        />
                        <text
                          x={mask.x + mask.width / 2}
                          y={mask.y + 32}
                          textAnchor="middle"
                          fill="#ecc071"
                          fontSize="15"
                          fontWeight="700"
                        >
                          {mask.label}
                        </text>
                      </g>
                    ),
                  )
                : null}

              {activeHudMasks.includes('popup_safe') ? (
                <g>
                  <rect
                    x={SLOTS_HUD_MASKS.popup_safe.outer.x}
                    y={SLOTS_HUD_MASKS.popup_safe.outer.y}
                    width={SLOTS_HUD_MASKS.popup_safe.outer.width}
                    height={SLOTS_HUD_MASKS.popup_safe.outer.height}
                    fill="rgba(255, 184, 102, 0.04)"
                    stroke="#ffb866"
                    strokeWidth="3"
                    strokeDasharray="12 8"
                  />
                  <rect
                    x={SLOTS_HUD_MASKS.popup_safe.settlement.x}
                    y={SLOTS_HUD_MASKS.popup_safe.settlement.y}
                    width={SLOTS_HUD_MASKS.popup_safe.settlement.width}
                    height={SLOTS_HUD_MASKS.popup_safe.settlement.height}
                    fill="none"
                    stroke="#f472b6"
                    strokeWidth="3"
                    strokeDasharray="8 6"
                  />
                  <text
                    x={SLOTS_HUD_MASKS.popup_safe.outer.x + 14}
                    y={SLOTS_HUD_MASKS.popup_safe.outer.y + 28}
                    fill="#ffb866"
                    fontSize="18"
                    fontWeight="700"
                  >
                    {SLOTS_HUD_MASKS.popup_safe.outer.label}
                  </text>
                  <text
                    x={SLOTS_HUD_MASKS.popup_safe.settlement.x + 14}
                    y={SLOTS_HUD_MASKS.popup_safe.settlement.y + 28}
                    fill="#f472b6"
                    fontSize="18"
                    fontWeight="700"
                  >
                    {SLOTS_HUD_MASKS.popup_safe.settlement.label}
                  </text>
                </g>
              ) : null}

              {/* 实时磁吸对齐引导线 */}
              {snapLine.x !== null ? (
                <line
                  x1={snapLine.x}
                  y1={0}
                  x2={snapLine.x}
                  y2={SLOTS_CANVAS_SPEC.height}
                  stroke="#f43f5e"
                  strokeWidth="2.5"
                />
              ) : null}
              {snapLine.y !== null ? (
                <line
                  x1={0}
                  y1={snapLine.y}
                  x2={SLOTS_CANVAS_SPEC.width}
                  y2={snapLine.y}
                  stroke="#f43f5e"
                  strokeWidth="2.5"
                />
              ) : null}

              {/* 虚拟 JP 假字留白占位检查层（绝不写入导出 PSD） */}
              {showJpPlaceholder ? (
                <g>
                  <rect
                    x={jpPlaceholderRect.x}
                    y={jpPlaceholderRect.y}
                    width={jpPlaceholderRect.width}
                    height={jpPlaceholderRect.height}
                    rx="14"
                    fill="rgba(10, 12, 18, 0.56)"
                    stroke="#fbbf24"
                    strokeOpacity="0.65"
                    strokeWidth="2.5"
                    strokeDasharray="8 5"
                  />
                  {jpTiers.map((tier, idx) => {
                    const useFourCols = jpPlaceholderRect.width >= 560;
                    const cols = useFourCols ? 4 : 2;
                    const rows = useFourCols ? 1 : 2;
                    const col = idx % cols;
                    const row = Math.floor(idx / cols);
                    const pad = 12;
                    const cellW = (jpPlaceholderRect.width - pad * (cols + 1)) / cols;
                    const cellH = (jpPlaceholderRect.height - pad * (rows + 1)) / rows;
                    const bx = jpPlaceholderRect.x + pad + col * (cellW + pad);
                    const by = jpPlaceholderRect.y + pad + row * (cellH + pad);
                    return (
                      <g key={tier.label}>
                        <rect
                          x={bx}
                          y={by}
                          width={cellW}
                          height={cellH}
                          rx="10"
                          fill="rgba(15, 18, 26, 0.78)"
                          stroke={tier.border}
                          strokeOpacity="0.85"
                          strokeWidth="2"
                        />
                        <text
                          x={bx + cellW / 2}
                          y={by + cellH * 0.36}
                          textAnchor="middle"
                          fill={tier.color}
                          fontSize={useFourCols ? 18 : 15}
                          fontWeight="800"
                          letterSpacing="1.5"
                        >
                          {tier.label}
                        </text>
                        <text
                          x={bx + cellW / 2}
                          y={by + cellH * 0.72}
                          textAnchor="middle"
                          fill="#ffffff"
                          fontSize={useFourCols ? 24 : 18}
                          fontWeight="700"
                        >
                          {tier.amount}
                        </text>
                      </g>
                    );
                  })}
                </g>
              ) : null}

              {/* 当前选中资产坐标高亮框与像素角标 */}
              {selectedAsset && selectedBounds ? (
                <g>
                  <rect
                    x={selectedBounds.x}
                    y={selectedBounds.y}
                    width={selectedBounds.width}
                    height={selectedBounds.height}
                    fill="rgba(255, 184, 102, 0.08)"
                    stroke="#ffb866"
                    strokeWidth="4"
                  />
                  <rect
                    x={selectedBounds.x}
                    y={Math.max(0, selectedBounds.y - 34)}
                    width={Math.min(540, Math.max(240, selectedAsset.name.length * 22 + 170))}
                    height="32"
                    rx="6"
                    fill="#ffb866"
                  />
                  <text
                    x={selectedBounds.x + 10}
                    y={Math.max(22, selectedBounds.y - 12)}
                    fill="#2b1700"
                    fontSize="17"
                    fontWeight="700"
                  >
                    {selectedAsset.name} · ({selectedBounds.x}, {selectedBounds.y}) {selectedBounds.width}×{selectedBounds.height}
                  </text>
                </g>
              ) : null}
            </svg>

            {/* 自由青色参考线图层（可拖动、双击删除、拖回标尺自动删除） */}
            <div className="pointer-events-none absolute inset-0 z-[74]">
              {guideLines.map((line) => {
                const activePos =
                  draftGuide && draftGuide.id === line.id ? draftGuide.pos : line.pos;
                if (line.axis === 'x') {
                  const leftPct = `${((activePos / SLOTS_CANVAS_SPEC.width) * 100).toFixed(3)}%`;
                  return (
                    <div
                      key={line.id}
                      style={{ left: leftPct }}
                      onPointerDown={(e) => startGuideDrag(e, 'x', line.id)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        removeGuideLine(line.id);
                      }}
                      title={`垂直参考线 X=${activePos}（拖动调整，双击或拖回左标尺删除）`}
                      className="pointer-events-auto absolute bottom-0 top-0 -ml-[5px] w-[10px] cursor-ew-resize group"
                    >
                      <div className="mx-auto h-full w-[1.5px] bg-[#22d3ee] shadow-[0_0_6px_rgba(34,211,238,0.85)]" />
                      <span className="pointer-events-none absolute left-2 top-2 rounded bg-[#083344]/90 px-1 py-0.5 font-mono text-[9px] text-[#67e8f9] opacity-0 transition-opacity group-hover:opacity-100">
                        X:{activePos}
                      </span>
                    </div>
                  );
                }
                const topPct = `${((activePos / SLOTS_CANVAS_SPEC.height) * 100).toFixed(3)}%`;
                return (
                  <div
                    key={line.id}
                    style={{ top: topPct }}
                    onPointerDown={(e) => startGuideDrag(e, 'y', line.id)}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      removeGuideLine(line.id);
                    }}
                    title={`水平参考线 Y=${activePos}（拖动调整，双击或拖回顶标尺删除）`}
                    className="pointer-events-auto absolute left-0 right-0 -mt-[5px] h-[10px] cursor-ns-resize group"
                  >
                    <div className="my-auto h-[1.5px] w-full bg-[#22d3ee] shadow-[0_0_6px_rgba(34,211,238,0.85)]" />
                    <span className="pointer-events-none absolute left-2 top-1.5 rounded bg-[#083344]/90 px-1 py-0.5 font-mono text-[9px] text-[#67e8f9] opacity-0 transition-opacity group-hover:opacity-100">
                      Y:{activePos}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* 选中节点交互 Gizmo（已有图时外框点选穿透不挡上层符号，仅四角手柄可抓；空槽位外框可拖） */}
            {selectedAsset && selectedBounds && canInteractiveSelected && !conceptCropMode ? (
              <div
                style={toPercentBox(selectedBounds)}
                onPointerDown={
                  selectedHasRenderedImage
                    ? undefined
                    : (e) => startAssetInteraction(e, selectedAsset, 'move')
                }
                className={cn(
                  'absolute z-[76] border border-amber-400/90',
                  selectedHasRenderedImage ? 'pointer-events-none' : 'pointer-events-auto cursor-move',
                )}
                title="拖动调整位置（按 Alt 临时关闭磁吸，拖四角默认等比缩放、按 Shift 自由缩放）"
              >
                {(['nw', 'ne', 'sw', 'se'] as const).map((handle) => {
                  const posCls =
                    handle === 'nw'
                      ? '-left-1.5 -top-1.5 cursor-nwse-resize'
                      : handle === 'ne'
                        ? '-right-1.5 -top-1.5 cursor-nesw-resize'
                        : handle === 'sw'
                          ? '-bottom-1.5 -left-1.5 cursor-nesw-resize'
                          : '-bottom-1.5 -right-1.5 cursor-nwse-resize';
                  return (
                    <div
                      key={handle}
                      onPointerDown={(e) =>
                        startAssetInteraction(e, selectedAsset, 'resize', handle)
                      }
                      className={cn(
                        'pointer-events-auto absolute h-3 w-3 rounded-[2px] border border-[#2b1700] bg-[#ffb866] shadow',
                        posCls,
                      )}
                    />
                  );
                })}
              </div>
            ) : null}

            {/* 整机概念底稿框选截取参考图交互层 */}
            {conceptCropMode ? (
              <div
                onPointerDown={startConceptCrop}
                className="absolute inset-0 z-[79] cursor-crosshair bg-black/25"
              >
                <div className="pointer-events-none absolute left-1/2 top-3 -translate-x-1/2 rounded-full border border-cyan-400/60 bg-black/80 px-3.5 py-1 text-xs font-medium text-cyan-200 shadow-lg backdrop-blur-sm">
                  <Crop className="mr-1.5 inline h-3.5 w-3.5 text-cyan-300" />
                  拖出框选区域截取为「{selectedAsset?.name || '当前节点'}」构图参考图（按 Esc 取消）
                </div>
                {cropDraftRect && cropDraftRect.width > 0 && cropDraftRect.height > 0 ? (
                  <div
                    style={toPercentBox(cropDraftRect)}
                    className="pointer-events-none absolute border-2 border-cyan-300 bg-cyan-400/15 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]"
                  >
                    <span className="absolute -top-6 left-0 rounded bg-cyan-400 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                      {cropDraftRect.width}×{cropDraftRect.height}
                    </span>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* 拖拽上传覆盖提示 */}
            {dragOver || uploading ? (
              <div className="pointer-events-none absolute inset-0 z-[80] flex flex-col items-center justify-center gap-2 bg-black/55 text-white backdrop-blur-sm">
                {uploading ? (
                  <>
                    <Loader2 className="h-8 w-8 animate-spin text-[var(--color-primary)]" />
                    <span className="text-sm font-medium">正在上传图片并绑定到「{selectedAsset?.name}」…</span>
                  </>
                ) : (
                  <>
                    <UploadCloud className="h-9 w-9 text-[var(--color-primary)]" />
                    <span className="text-sm font-semibold">
                      松开鼠标，立即上传至「{selectedAsset?.name || '当前选中节点'}」
                    </span>
                  </>
                )}
              </div>
            ) : null}
          </motion.div>
        </div>
      </div>

      {/* 手机小屏实机缩略预览窗 */}
      <AnimatePresence>
        {showPhonePreview ? <SlotsPhonePreviewPip /> : null}
      </AnimatePresence>
    </main>
  );
});
