import React, { memo, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { CheckCircle2, ImagePlus, Loader2, Maximize2, UploadCloud } from 'lucide-react';
import {
  SLOTS_CANVAS_SPEC,
  SLOTS_HUD_MASKS,
  SLOTS_LAYOUT_GUIDES,
  SLOTS_LAYOUT_PRESET_LABELS,
  SLOTS_VIEW_MODE_LABELS,
} from '../../constants/slotsSpecs';
import { isSupportedSlotsImageFile } from '../../lib/slots/uploadSlotsImage';
import { resolveSlotsAssetImage, useSlotsStore } from '../../store/useSlotsStore';
import { cn } from '../../lib/utils';
import type { SlotsAssetCategory, SlotsRect } from '../../types/slots';

const LAYER_ORDER: Record<SlotsAssetCategory, number> = {
  bg: 10,
  frame: 20,
  header: 30,
  side_widget: 40,
  symbol: 50,
  popup_wheel: 60,
};

type ZoomMode = 'fit' | 0.5 | 0.75 | 1;

const ZOOM_OPTIONS: Array<{ value: ZoomMode; label: string }> = [
  { value: 'fit', label: '适应' },
  { value: 0.5, label: '50%' },
  { value: 0.75, label: '75%' },
  { value: 1, label: '100%' },
];

function toPercentBox(rect: SlotsRect) {
  return {
    left: `${((rect.x / SLOTS_CANVAS_SPEC.width) * 100).toFixed(3)}%`,
    top: `${((rect.y / SLOTS_CANVAS_SPEC.height) * 100).toFixed(3)}%`,
    width: `${((rect.width / SLOTS_CANVAS_SPEC.width) * 100).toFixed(3)}%`,
    height: `${((rect.height / SLOTS_CANVAS_SPEC.height) * 100).toFixed(3)}%`,
  };
}

export const SlotsStageCanvas = memo(function SlotsStageCanvas({
  onUploadFile,
  uploading = false,
}: {
  onUploadFile: (file: File) => void | Promise<void>;
  uploading?: boolean;
}) {
  const stageDisplayMode = useSlotsStore((s) => s.stageDisplayMode);
  const viewMode = useSlotsStore((s) => s.viewMode);
  const layoutPreset = useSlotsStore((s) => s.layoutPreset);
  const activeHudMasks = useSlotsStore((s) => s.activeHudMasks);
  const showLayoutGuides = useSlotsStore((s) => s.showLayoutGuides);
  const assets = useSlotsStore((s) => s.assets);
  const selectedAssetId = useSlotsStore((s) => s.selectedAssetId);
  const selectedVariantId = useSlotsStore((s) => s.selectedVariantId);
  const selectAsset = useSlotsStore((s) => s.selectAsset);

  const [zoom, setZoom] = useState<ZoomMode>('fit');
  const [dragOver, setDragOver] = useState(false);

  const selectedAsset = useMemo(
    () => assets.find((a) => a.id === selectedAssetId) || assets[0] || null,
    [assets, selectedAssetId],
  );

  // 当前模式下可见且已有图层的叠放顺序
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
      .sort((a, b) => LAYER_ORDER[a.asset.category] - LAYER_ORDER[b.asset.category]);
  }, [assets, viewMode, selectedAssetId, selectedVariantId]);

  const activeGuides = SLOTS_LAYOUT_GUIDES[layoutPreset] || [];
  const primaryReelRect = activeGuides[0] || null;

  // 5×3 符号对照模式：优先将核心 15 个符号排入 5 列×3 行转轮底板
  const symbolAssets = useMemo(
    () => assets.filter((a) => a.category === 'symbol'),
    [assets],
  );
  const matrixPrimarySymbols = useMemo(() => symbolAssets.slice(0, 15), [symbolAssets]);
  const matrixExtraSymbols = useMemo(() => symbolAssets.slice(15), [symbolAssets]);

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

  const boardStyle: React.CSSProperties =
    zoom === 'fit'
      ? { width: '100%', maxWidth: '1080px' }
      : {
          width: `${Math.round(SLOTS_CANVAS_SPEC.width * zoom)}px`,
          height: `${Math.round(SLOTS_CANVAS_SPEC.height * zoom)}px`,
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
          </span>
        </div>

        <div className="flex-1 overflow-auto p-4 md:p-6">
          <motion.div
            initial={{ opacity: 0.85, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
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

  return (
    <main
      className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--color-surface)]"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 舞台顶部缩放控制条 */}
      <div className="flex items-center justify-between border-b border-[var(--color-outline-variant)]/35 bg-[var(--color-surface-container-low)]/75 px-4 py-1.5 text-xs">
        <div className="flex items-center gap-2 text-[11px] text-[var(--color-on-surface)]/75">
          <span className="font-semibold text-[var(--color-on-surface)]">
            {SLOTS_VIEW_MODE_LABELS[viewMode]}
          </span>
          <span>·</span>
          <span>{SLOTS_LAYOUT_PRESET_LABELS[layoutPreset]}</span>
          <span>·</span>
          <span>已叠放 {visibleLayers.length} 层</span>
        </div>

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

      {/* 1960×1200 等比合成视口 */}
      <div className="flex flex-1 items-center justify-center overflow-auto p-4 md:p-6">
        <motion.div
          key={`${viewMode}-${layoutPreset}`}
          initial={{ opacity: 0.9, scale: 0.99 }}
          animate={{ opacity: 1, scale: 1 }}
          style={boardStyle}
          className={cn(
            'relative aspect-[1960/1200] overflow-hidden rounded-2xl border bg-[var(--color-surface-container-lowest)] shadow-2xl transition-colors',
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

          {/* 真实资产图层叠放 */}
          {visibleLayers.map(({ asset, url }) => {
            const isBg = asset.category === 'bg';
            const isSel = asset.id === selectedAsset?.id;
            return (
              <div
                key={asset.id}
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  e.stopPropagation();
                  selectAsset(asset.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    selectAsset(asset.id);
                  }
                }}
                style={{
                  ...toPercentBox(asset.targetBounds),
                  zIndex: LAYER_ORDER[asset.category],
                }}
                className={cn(
                  'group absolute cursor-pointer overflow-hidden transition-shadow',
                  isSel && !isBg && 'ring-2 ring-[var(--color-primary)]/85',
                )}
                title={`${asset.name} (${asset.targetBounds.width}×${asset.targetBounds.height})`}
              >
                <img
                  src={url}
                  alt={asset.name}
                  draggable={false}
                  className={cn(
                    'h-full w-full select-none',
                    isBg ? 'object-cover' : 'object-contain',
                  )}
                />
              </div>
            );
          })}

          {/* 精准 SVG 辅助线与 HUD 遮罩叠加层（1960×1200 原生坐标系） */}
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

            {/* 布局参考线与转轮/转盘细分刻度 */}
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

                {/* 5×3 标准转轮格子细分线 */}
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

                {/* FS 6×5 扩展网格细分线（5列×6行 + 上方3行封印分界） */}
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

                {/* 标准大转盘正圆 + 10 等分扇区 + 中心十字准星 */}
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

            {/* HUD 安全区斜线警示遮罩 */}
            {activeHudMasks.includes('ipad')
              ? [SLOTS_HUD_MASKS.ipad.top, SLOTS_HUD_MASKS.ipad.bottom].map((mask, idx) => (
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

            {activeHudMasks.includes('iphone')
              ? [SLOTS_HUD_MASKS.iphone.top, SLOTS_HUD_MASKS.iphone.bottom].map((mask, idx) => (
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

            {/* 当前选中资产坐标高亮框与实时像素角标 */}
            {selectedAsset ? (
              <g>
                <rect
                  x={selectedAsset.targetBounds.x}
                  y={selectedAsset.targetBounds.y}
                  width={selectedAsset.targetBounds.width}
                  height={selectedAsset.targetBounds.height}
                  fill="rgba(255, 184, 102, 0.08)"
                  stroke="#ffb866"
                  strokeWidth="4"
                />
                <rect
                  x={selectedAsset.targetBounds.x}
                  y={Math.max(0, selectedAsset.targetBounds.y - 34)}
                  width={Math.min(540, Math.max(240, selectedAsset.name.length * 22 + 170))}
                  height="32"
                  rx="6"
                  fill="#ffb866"
                />
                <text
                  x={selectedAsset.targetBounds.x + 10}
                  y={Math.max(22, selectedAsset.targetBounds.y - 12)}
                  fill="#2b1700"
                  fontSize="17"
                  fontWeight="700"
                >
                  {selectedAsset.name} · ({selectedAsset.targetBounds.x}, {selectedAsset.targetBounds.y}) {selectedAsset.targetBounds.width}×{selectedAsset.targetBounds.height}
                </text>
              </g>
            ) : null}
          </svg>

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
    </main>
  );
});
