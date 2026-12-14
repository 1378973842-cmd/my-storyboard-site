import React, { memo, useMemo } from 'react';
import { motion } from 'motion/react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Folder,
  Grid,
  Layers,
  Lock,
  LockOpen,
  RotateCcw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import {
  SLOTS_ASSET_CATEGORIES,
  SLOTS_CANVAS_SPEC,
  SLOTS_HUD_MASKS,
  SLOTS_HUD_MASK_LABELS,
  SLOTS_LAYOUT_GUIDES,
  SLOTS_LAYOUT_PRESET_LABELS,
  SLOTS_VIEW_MODE_LABELS,
} from '../constants/slotsSpecs';
import { useSlotsStore } from '../store/useSlotsStore';
import { cn } from '../lib/utils';
import type {
  SlotsAssetCategory,
  SlotsHudMaskKind,
  SlotsLayoutPreset,
  SlotsViewMode,
} from '../types/slots';

const VIEW_MODES: SlotsViewMode[] = ['base', 'free_spin', 'wheel', 'popup'];
const LAYOUT_PRESETS: SlotsLayoutPreset[] = [
  'left_5x3_with_side',
  'center_5x3',
  'fs_6x5_expanded',
  'fs_split_jp_stash',
  'wheel_standard',
];
const HUD_MASK_KINDS: SlotsHudMaskKind[] = ['ipad', 'iphone', 'activity_icons', 'popup_safe'];

const spring = { type: 'spring' as const, stiffness: 320, damping: 32 };

export const SlotsWorkspacePage = memo(function SlotsWorkspacePage({
  shellActive,
}: {
  shellActive: boolean;
}) {
  const projectTitle = useSlotsStore((s) => s.projectTitle);
  const styleAnchorUrl = useSlotsStore((s) => s.styleAnchorUrl);
  const styleAnchorLocked = useSlotsStore((s) => s.styleAnchorLocked);
  const viewMode = useSlotsStore((s) => s.viewMode);
  const layoutPreset = useSlotsStore((s) => s.layoutPreset);
  const activeHudMasks = useSlotsStore((s) => s.activeHudMasks);
  const showLayoutGuides = useSlotsStore((s) => s.showLayoutGuides);
  const assets = useSlotsStore((s) => s.assets);
  const selectedAssetId = useSlotsStore((s) => s.selectedAssetId);
  const selectedVariantId = useSlotsStore((s) => s.selectedVariantId);

  const setViewMode = useSlotsStore((s) => s.setViewMode);
  const setLayoutPreset = useSlotsStore((s) => s.setLayoutPreset);
  const toggleHudMask = useSlotsStore((s) => s.toggleHudMask);
  const setShowLayoutGuides = useSlotsStore((s) => s.setShowLayoutGuides);
  const selectAsset = useSlotsStore((s) => s.selectAsset);
  const toggleAssetVisible = useSlotsStore((s) => s.toggleAssetVisible);
  const toggleAssetApproved = useSlotsStore((s) => s.toggleAssetApproved);
  const updateAssetPrompt = useSlotsStore((s) => s.updateAssetPrompt);
  const toggleStyleAnchorLock = useSlotsStore((s) => s.toggleStyleAnchorLock);
  const resetWorkspace = useSlotsStore((s) => s.resetWorkspace);

  const groupedAssets = useMemo(() => {
    const map = new Map<SlotsAssetCategory, typeof assets>();
    for (const cat of SLOTS_ASSET_CATEGORIES) map.set(cat.id, []);
    for (const item of assets) {
      map.get(item.category)?.push(item);
    }
    return SLOTS_ASSET_CATEGORIES.map((cat) => ({
      ...cat,
      items: map.get(cat.id) || [],
    }));
  }, [assets]);

  const selectedAsset = useMemo(
    () => assets.find((a) => a.id === selectedAssetId) || assets[0] || null,
    [assets, selectedAssetId],
  );

  const activeVariant = useMemo(() => {
    if (!selectedAsset || !selectedVariantId) return null;
    return selectedAsset.variants.find((v) => v.id === selectedVariantId) || null;
  }, [selectedAsset, selectedVariantId]);

  const activeGuideRects = SLOTS_LAYOUT_GUIDES[layoutPreset] || [];

  const boundsPercentStyle = useMemo(() => {
    if (!selectedAsset) return null;
    const { x, y, width, height } = selectedAsset.targetBounds;
    return {
      left: `${((x / SLOTS_CANVAS_SPEC.width) * 100).toFixed(2)}%`,
      top: `${((y / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
      width: `${((width / SLOTS_CANVAS_SPEC.width) * 100).toFixed(2)}%`,
      height: `${((height / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
    };
  }, [selectedAsset]);

  return (
    <div
      aria-hidden={!shellActive}
      className="flex h-[100dvh] w-full flex-col overflow-hidden bg-[var(--color-surface)] text-[var(--color-on-surface)] pt-16 md:pt-[4.25rem]"
    >
      {/* 顶部模式与安全区工具条 */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-low)] px-4 py-2.5 md:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-md bg-[var(--color-primary)]/15 px-2 py-0.5 text-[11px] font-semibold text-[var(--color-primary)]">
              Slots 1960×1200
            </span>
            <h1 className="text-sm font-semibold tracking-tight text-[var(--color-on-surface)]">
              {projectTitle}
            </h1>
          </div>

          <div
            className="flex items-center gap-1 rounded-xl border border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] p-1"
            role="tablist"
            aria-label="Slots 视图模式"
          >
            {VIEW_MODES.map((mode) => {
              const active = viewMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setViewMode(mode)}
                  className={cn(
                    'rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                    active
                      ? 'bg-[var(--color-primary)] text-[var(--color-on-primary-fixed)]'
                      : 'text-[var(--color-on-surface)]/70 hover:bg-[var(--color-surface-container-high)] hover:text-[var(--color-on-surface)]',
                  )}
                >
                  {SLOTS_VIEW_MODE_LABELS[mode]}
                </button>
              );
            })}
          </div>

          <select
            aria-label="布局预设"
            value={layoutPreset}
            onChange={(e) => setLayoutPreset(e.target.value as SlotsLayoutPreset)}
            className="rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] px-2.5 py-1.5 text-xs text-[var(--color-on-surface)] outline-none focus:border-[var(--color-primary)]"
          >
            {LAYOUT_PRESETS.map((preset) => (
              <option key={preset} value={preset}>
                {SLOTS_LAYOUT_PRESET_LABELS[preset]}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {HUD_MASK_KINDS.map((kind) => {
            const active = activeHudMasks.includes(kind);
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={active}
                onClick={() => toggleHudMask(kind)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
                  active
                    ? 'border-[var(--color-primary)]/60 bg-[var(--color-primary)]/15 text-[var(--color-primary)]'
                    : 'border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/70 hover:text-[var(--color-on-surface)]',
                )}
              >
                <ShieldAlert className="h-3 w-3" />
                {SLOTS_HUD_MASK_LABELS[kind]}
              </button>
            );
          })}

          <button
            type="button"
            aria-pressed={showLayoutGuides}
            onClick={() => setShowLayoutGuides(!showLayoutGuides)}
            className={cn(
              'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
              showLayoutGuides
                ? 'border-[var(--color-secondary)]/50 bg-[var(--color-secondary)]/12 text-[var(--color-secondary)]'
                : 'border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/70',
            )}
          >
            <Grid className="h-3 w-3" />
            辅助线
          </button>

          <button
            type="button"
            onClick={toggleStyleAnchorLock}
            className={cn(
              'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
              styleAnchorLocked
                ? 'border-[var(--color-tertiary)]/50 bg-[var(--color-tertiary)]/12 text-[var(--color-tertiary)]'
                : 'border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/70',
            )}
            title={styleAnchorUrl ? `已绑定画风锚点: ${styleAnchorUrl}` : '全局画风锁定开关'}
          >
            {styleAnchorLocked ? <Lock className="h-3 w-3" /> : <LockOpen className="h-3 w-3" />}
            画风锁
          </button>

          <button
            type="button"
            onClick={resetWorkspace}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] px-2 py-1 text-[11px] text-[var(--color-on-surface)]/70 hover:bg-[var(--color-surface-container-high)] hover:text-[var(--color-on-surface)]"
            title="重置工程默认清单"
          >
            <RotateCcw className="h-3 w-3" />
            重置
          </button>
        </div>
      </div>

      {/* 三栏主工作区 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左栏：6 大类资产清单树 */}
        <aside className="flex w-[272px] shrink-0 flex-col border-r border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-low)]">
          <div className="flex items-center justify-between border-b border-[var(--color-outline-variant)]/30 px-3.5 py-2.5">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-on-surface)]">
              <Layers className="h-3.5 w-3.5 text-[var(--color-primary)]" />
              机台资产清单
            </span>
            <span className="rounded-full bg-[var(--color-surface-container-high)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-on-surface)]/75">
              {assets.length} 项
            </span>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto px-2.5 py-3">
            {groupedAssets.map((group) => (
              <div key={group.id} className="space-y-1">
                <div className="flex items-center justify-between px-1.5 py-1 text-[11px] font-semibold text-[var(--color-on-surface)]/60">
                  <span>{group.label}</span>
                  <span className="inline-flex items-center gap-1 text-[10px] opacity-80">
                    <Folder className="h-2.5 w-2.5" />
                    {group.psdFolderHint}
                  </span>
                </div>

                <div className="space-y-1">
                  {group.items.map((item) => {
                    const isSelected = selectedAsset?.id === item.id;
                    const inCurrentView = item.viewModes.includes(viewMode);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => selectAsset(item.id, item.variants[0]?.id ?? null)}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition-all',
                          isSelected
                            ? 'border-[var(--color-primary)]/65 bg-[var(--color-primary)]/12 text-[var(--color-on-surface)]'
                            : 'border-transparent bg-[var(--color-surface-container-lowest)]/60 text-[var(--color-on-surface)]/85 hover:border-[var(--color-outline-variant)]/40 hover:bg-[var(--color-surface-container-high)]/60',
                          !inCurrentView && 'opacity-55',
                        )}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium">{item.name}</div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--color-on-surface)]/55">
                            <span>{item.aspectRatio}</span>
                            <span>·</span>
                            <span>{item.psdFolder}</span>
                            {item.variants.length > 0 ? (
                              <>
                                <span>·</span>
                                <span>{item.variants.length} 变体</span>
                              </>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {item.approved ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-[var(--color-primary)]" />
                          ) : null}
                          {!item.visible ? (
                            <EyeOff className="h-3.5 w-3.5 text-[var(--color-on-surface)]/45" />
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </aside>

        {/* 中栏：1960×1200 等比舞台占位框 */}
        <main className="flex min-w-0 flex-1 flex-col items-center justify-center overflow-auto bg-[var(--color-surface)] p-4 md:p-6">
          <motion.div
            key={`${viewMode}-${layoutPreset}`}
            initial={{ opacity: 0.85, scale: 0.99 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={spring}
            className="relative aspect-[1960/1200] w-full max-w-[1060px] overflow-hidden rounded-2xl border border-[var(--color-outline-variant)]/60 bg-[var(--color-surface-container-lowest)] shadow-xl"
          >
            {/* 舞台基础网格底纹 */}
            <div
              className="pointer-events-none absolute inset-0 opacity-20"
              style={{
                backgroundImage:
                  'radial-gradient(var(--color-outline-variant) 1px, transparent 1px)',
                backgroundSize: '20px 20px',
              }}
            />

            {/* 激活的布局预设边界占位 */}
            {showLayoutGuides
              ? activeGuideRects.map((rect, idx) => (
                  <div
                    key={`${layoutPreset}-${idx}`}
                    style={{
                      left: `${((rect.x / SLOTS_CANVAS_SPEC.width) * 100).toFixed(2)}%`,
                      top: `${((rect.y / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
                      width: `${((rect.width / SLOTS_CANVAS_SPEC.width) * 100).toFixed(2)}%`,
                      height: `${((rect.height / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
                    }}
                    className="pointer-events-none absolute rounded-md border border-dashed border-[var(--color-secondary)]/55 bg-[var(--color-secondary)]/5"
                  >
                    <span className="inline-block rounded-br bg-[var(--color-surface-container-high)]/90 px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-secondary)]">
                      {rect.label}
                    </span>
                  </div>
                ))
              : null}

            {/* HUD 安全区简要占位预览 */}
            {activeHudMasks.includes('ipad') ? (
              <>
                <div
                  style={{
                    height: `${((SLOTS_HUD_MASKS.ipad.top.height / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
                  }}
                  className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-center border-b border-[var(--color-primary)]/40 bg-[var(--color-primary)]/10 text-[10px] font-medium text-[var(--color-primary)]"
                >
                  {SLOTS_HUD_MASKS.ipad.top.label}
                </div>
                <div
                  style={{
                    height: `${((SLOTS_HUD_MASKS.ipad.bottom.height / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
                  }}
                  className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center border-t border-[var(--color-primary)]/40 bg-[var(--color-primary)]/10 text-[10px] font-medium text-[var(--color-primary)]"
                >
                  {SLOTS_HUD_MASKS.ipad.bottom.label}
                </div>
              </>
            ) : null}

            {activeHudMasks.includes('iphone') ? (
              <>
                <div
                  style={{
                    top: `${((SLOTS_HUD_MASKS.iphone.top.y / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
                    height: `${((SLOTS_HUD_MASKS.iphone.top.height / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
                  }}
                  className="pointer-events-none absolute inset-x-0 flex items-center justify-center border-y border-amber-500/45 bg-amber-500/10 text-[10px] font-medium text-amber-500"
                >
                  {SLOTS_HUD_MASKS.iphone.top.label}
                </div>
                <div
                  style={{
                    top: `${((SLOTS_HUD_MASKS.iphone.bottom.y / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
                    height: `${((SLOTS_HUD_MASKS.iphone.bottom.height / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
                  }}
                  className="pointer-events-none absolute inset-x-0 flex items-center justify-center border-y border-amber-500/45 bg-amber-500/10 text-[10px] font-medium text-amber-500"
                >
                  {SLOTS_HUD_MASKS.iphone.bottom.label}
                </div>
              </>
            ) : null}

            {activeHudMasks.includes('activity_icons') ? (
              <>
                {[SLOTS_HUD_MASKS.activity_icons.left, SLOTS_HUD_MASKS.activity_icons.right].map(
                  (area, idx) => (
                    <div
                      key={`act-${idx}`}
                      style={{
                        left: `${((area.x / SLOTS_CANVAS_SPEC.width) * 100).toFixed(2)}%`,
                        top: `${((area.y / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
                        width: `${((area.width / SLOTS_CANVAS_SPEC.width) * 100).toFixed(2)}%`,
                        height: `${((area.height / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
                      }}
                      className="pointer-events-none absolute flex items-center justify-center rounded border border-dashed border-[var(--color-tertiary)]/55 bg-[var(--color-tertiary)]/10 px-1 text-center text-[10px] text-[var(--color-tertiary)]"
                    >
                      {area.label}
                    </div>
                  ),
                )}
              </>
            ) : null}

            {activeHudMasks.includes('popup_safe') ? (
              <div
                style={{
                  left: `${((SLOTS_HUD_MASKS.popup_safe.outer.x / SLOTS_CANVAS_SPEC.width) * 100).toFixed(2)}%`,
                  top: `${((SLOTS_HUD_MASKS.popup_safe.outer.y / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
                  width: `${((SLOTS_HUD_MASKS.popup_safe.outer.width / SLOTS_CANVAS_SPEC.width) * 100).toFixed(2)}%`,
                  height: `${((SLOTS_HUD_MASKS.popup_safe.outer.height / SLOTS_CANVAS_SPEC.height) * 100).toFixed(2)}%`,
                }}
                className="pointer-events-none absolute rounded-lg border border-[var(--color-primary)]/45 bg-[var(--color-primary)]/5"
              >
                <span className="inline-block rounded-br bg-[var(--color-surface-container-high)]/90 px-1.5 py-0.5 text-[10px] text-[var(--color-primary)]">
                  {SLOTS_HUD_MASKS.popup_safe.outer.label}
                </span>
              </div>
            ) : null}

            {/* 当前选中资产目标坐标框高亮 */}
            {selectedAsset && boundsPercentStyle ? (
              <div
                style={boundsPercentStyle}
                className="pointer-events-none absolute rounded-md border-2 border-[var(--color-primary)] bg-[var(--color-primary)]/12"
              >
                <span className="inline-flex items-center gap-1 rounded-br bg-[var(--color-primary)] px-2 py-0.5 text-[10px] font-semibold text-[var(--color-on-primary-fixed)]">
                  {selectedAsset.name}
                  <span className="opacity-75">
                    ({selectedAsset.targetBounds.width}×{selectedAsset.targetBounds.height})
                  </span>
                </span>
              </div>
            ) : null}

            <div className="pointer-events-none absolute bottom-3 right-3 rounded-lg border border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-high)]/85 px-2.5 py-1 text-[11px] text-[var(--color-on-surface)]/80 backdrop-blur">
              {SLOTS_VIEW_MODE_LABELS[viewMode]} · {SLOTS_LAYOUT_PRESET_LABELS[layoutPreset]} ·{' '}
              {SLOTS_CANVAS_SPEC.width}×{SLOTS_CANVAS_SPEC.height}
            </div>
          </motion.div>
        </main>

        {/* 右栏：当前选中节点详情卡 */}
        <aside className="flex w-[308px] shrink-0 flex-col border-l border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-low)]">
          <div className="flex items-center justify-between border-b border-[var(--color-outline-variant)]/30 px-4 py-2.5">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-on-surface)]">
              <Sparkles className="h-3.5 w-3.5 text-[var(--color-primary)]" />
              节点属性与提示词
            </span>
          </div>

          {selectedAsset ? (
            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              <div>
                <div className="text-sm font-semibold text-[var(--color-on-surface)]">
                  {selectedAsset.name}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--color-on-surface)]/65">
                  <span className="rounded bg-[var(--color-surface-container-high)] px-1.5 py-0.5">
                    PSD: {selectedAsset.psdFolder}
                  </span>
                  <span className="rounded bg-[var(--color-surface-container-high)] px-1.5 py-0.5">
                    比例: {selectedAsset.aspectRatio}
                  </span>
                  {selectedAsset.transparentBackground ? (
                    <span className="rounded bg-[var(--color-primary)]/15 px-1.5 py-0.5 text-[var(--color-primary)]">
                      透明底
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--color-outline-variant)]/35 bg-[var(--color-surface-container-lowest)] p-2.5 text-[11px]">
                <div>
                  <div className="text-[var(--color-on-surface)]/55">坐标 (X, Y)</div>
                  <div className="mt-0.5 font-mono font-medium">
                    {selectedAsset.targetBounds.x}, {selectedAsset.targetBounds.y}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--color-on-surface)]/55">目标尺寸 (W×H)</div>
                  <div className="mt-0.5 font-mono font-medium">
                    {selectedAsset.targetBounds.width} × {selectedAsset.targetBounds.height}
                  </div>
                </div>
              </div>

              {selectedAsset.variants.length > 0 ? (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold text-[var(--color-on-surface)]/70">
                    状态变体 ({selectedAsset.variants.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedAsset.variants.map((variant) => {
                      const active = (selectedVariantId || selectedAsset.variants[0]?.id) === variant.id;
                      return (
                        <button
                          key={variant.id}
                          type="button"
                          onClick={() => selectAsset(selectedAsset.id, variant.id)}
                          className={cn(
                            'rounded-lg border px-2 py-1 text-[11px] transition-colors',
                            active
                              ? 'border-[var(--color-primary)] bg-[var(--color-primary)]/15 font-medium text-[var(--color-primary)]'
                              : 'border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/75 hover:text-[var(--color-on-surface)]',
                          )}
                        >
                          {variant.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => toggleAssetVisible(selectedAsset.id)}
                  className={cn(
                    'flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors',
                    selectedAsset.visible
                      ? 'border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]'
                      : 'border-[var(--color-outline-variant)]/30 bg-[var(--color-surface-container-high)]/50 text-[var(--color-on-surface)]/55',
                  )}
                >
                  {selectedAsset.visible ? (
                    <>
                      <Eye className="h-3.5 w-3.5" /> 已显示
                    </>
                  ) : (
                    <>
                      <EyeOff className="h-3.5 w-3.5" /> 已隐藏
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => toggleAssetApproved(selectedAsset.id)}
                  className={cn(
                    'flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors',
                    selectedAsset.approved
                      ? 'border-[var(--color-primary)] bg-[var(--color-primary)]/15 text-[var(--color-primary)]'
                      : 'border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/80',
                  )}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {selectedAsset.approved ? '已通过' : '待审核'}
                </button>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="slots-asset-prompt"
                  className="block text-[11px] font-semibold text-[var(--color-on-surface)]/70"
                >
                  {activeVariant ? `变体提示词 · ${activeVariant.label}` : '默认生成提示词'}
                </label>
                <textarea
                  id="slots-asset-prompt"
                  rows={5}
                  value={activeVariant?.prompt ?? selectedAsset.prompt ?? ''}
                  onChange={(e) =>
                    updateAssetPrompt(
                      selectedAsset.id,
                      e.target.value,
                      activeVariant ? activeVariant.id : null,
                    )
                  }
                  className="w-full resize-y rounded-xl border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] p-2.5 text-xs leading-relaxed text-[var(--color-on-surface)] outline-none focus:border-[var(--color-primary)]"
                />
              </div>
            </div>
          ) : (
            <div className="p-4 text-xs text-[var(--color-on-surface)]/60">
              请在左侧选择一个资产节点
            </div>
          )}
        </aside>
      </div>
    </div>
  );
});
