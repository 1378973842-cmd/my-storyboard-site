import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  Anchor,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Coins,
  Copy,
  Eye,
  EyeOff,
  Flame,
  History,
  ImagePlus,
  Loader2,
  Lock,
  LockOpen,
  Paintbrush,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type {
  SlotsNb3Resolution,
  SlotsNb3ThinkingLevel,
} from '../../lib/slots/slotsNb3Client';
import {
  SLOTS_NB3_ASPECT_RATIOS,
  isSupportedSlotsImageFile,
} from '../../lib/slots/uploadSlotsImage';
import { resolveSlotsAssetImage, useSlotsStore } from '../../store/useSlotsStore';
import { cn } from '../../lib/utils';

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, var(--color-surface-container-high) 25%, transparent 25%, transparent 75%, var(--color-surface-container-high) 75%), linear-gradient(45deg, var(--color-surface-container-high) 25%, transparent 25%, transparent 75%, var(--color-surface-container-high) 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 8px 8px',
};

type AnchorSlotCardProps = {
  title: string;
  subtitle: string;
  imageUrl: string;
  locked: boolean;
  uploading: boolean;
  dragActive: boolean;
  onDragEnterZone: () => void;
  onDragLeaveZone: () => void;
  onDropFile: (file: File) => void | Promise<void>;
  onUploadFile: (file: File) => void | Promise<void>;
  onToggleLock: () => void;
  onClear: () => void;
};

const AnchorSlotCard = memo(function AnchorSlotCard({
  title,
  subtitle,
  imageUrl,
  locked,
  uploading,
  dragActive,
  onDragEnterZone,
  onDragLeaveZone,
  onDropFile,
  onUploadFile,
  onToggleLock,
  onClear,
}: AnchorSlotCardProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          onDragEnterZone();
        }
      }}
      onDragLeave={onDragLeaveZone}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onDragLeaveZone();
        const file = Array.from(e.dataTransfer?.files || []).find((f) =>
          isSupportedSlotsImageFile(f),
        );
        if (file) void onDropFile(file);
      }}
      className={cn(
        'rounded-xl border p-2.5 transition-colors',
        dragActive
          ? 'border-[var(--color-primary)] bg-[var(--color-primary)]/10'
          : 'border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)]',
      )}
    >
      <div className="mb-1.5 flex items-center justify-between gap-1">
        <div className="min-w-0">
          <div className="flex items-center gap-1 text-[11px] font-semibold text-[var(--color-on-surface)]/85">
            <Anchor className="h-3 w-3 shrink-0 text-[var(--color-tertiary)]" />
            <span className="truncate">{title}</span>
          </div>
          <div className="truncate text-[9px] text-[var(--color-on-surface)]/50">{subtitle}</div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onToggleLock}
            className={cn(
              'inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors',
              locked
                ? 'bg-[var(--color-tertiary)]/18 text-[var(--color-tertiary)]'
                : 'bg-[var(--color-surface-container-high)] text-[var(--color-on-surface)]/60',
            )}
          >
            {locked ? <Lock className="h-2.5 w-2.5" /> : <LockOpen className="h-2.5 w-2.5" />}
            {locked ? '锁定' : '未锁'}
          </button>
          {imageUrl ? (
            <button
              type="button"
              onClick={onClear}
              className="rounded p-1 text-[var(--color-on-surface)]/50 hover:bg-red-500/15 hover:text-red-400"
              title="清除锚点"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          ) : null}
        </div>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void onUploadFile(f);
          e.target.value = '';
        }}
      />

      {imageUrl ? (
        <div className="flex items-center gap-2">
          <div
            style={CHECKERBOARD_STYLE}
            className="h-10 w-12 shrink-0 overflow-hidden rounded-lg border border-[var(--color-outline-variant)]/40"
          >
            <img src={imageUrl} alt={title} className="h-full w-full object-cover" />
          </div>
          <button
            type="button"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] px-2 py-1 text-[10px] font-medium hover:border-[var(--color-primary)]"
          >
            {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />}
            替换
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
          className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-[var(--color-outline-variant)]/55 py-1.5 text-[10px] text-[var(--color-on-surface)]/60 hover:border-[var(--color-primary)] hover:text-[var(--color-on-surface)]"
        >
          {uploading ? (
            <Loader2 className="h-3 w-3 animate-spin text-[var(--color-primary)]" />
          ) : (
            <ImagePlus className="h-3 w-3" />
          )}
          上传 / 拖入锚点图
        </button>
      )}
    </div>
  );
});

export const SlotsAssetInspector = memo(function SlotsAssetInspector({
  onUploadAssetImage,
  onUploadSceneAnchor,
  onUploadIconAnchor,
  onUploadReferenceImage,
  uploadingTarget,
  resolution,
  onChangeResolution,
  thinkingLevel,
  onChangeThinkingLevel,
  onGenerate,
  onCancelGenerate,
  onDeriveGold,
  onConvertFsMood,
  onCutout,
  onUpscale,
  onOpenMaskRepaint,
  baseBgHasImage,
}: {
  onUploadAssetImage: (file: File) => void | Promise<void>;
  onUploadSceneAnchor: (file: File) => void | Promise<void>;
  onUploadIconAnchor: (file: File) => void | Promise<void>;
  onUploadReferenceImage: (file: File) => void | Promise<void>;
  uploadingTarget: 'asset' | 'scene_style' | 'icon_style' | 'ref' | null;
  resolution: SlotsNb3Resolution;
  onChangeResolution: (res: SlotsNb3Resolution) => void;
  thinkingLevel: SlotsNb3ThinkingLevel;
  onChangeThinkingLevel: (level: SlotsNb3ThinkingLevel) => void;
  onGenerate: () => void;
  onCancelGenerate: () => void;
  onDeriveGold: () => void;
  onConvertFsMood: () => void;
  onCutout: () => void;
  onUpscale: () => void;
  onOpenMaskRepaint: () => void;
  baseBgHasImage: boolean;
}) {
  const sceneStyleAnchorUrl = useSlotsStore((s) => s.sceneStyleAnchorUrl);
  const sceneStyleAnchorLocked = useSlotsStore((s) => s.sceneStyleAnchorLocked);
  const iconStyleAnchorUrl = useSlotsStore((s) => s.iconStyleAnchorUrl);
  const iconStyleAnchorLocked = useSlotsStore((s) => s.iconStyleAnchorLocked);
  const assets = useSlotsStore((s) => s.assets);
  const selectedAssetId = useSlotsStore((s) => s.selectedAssetId);
  const selectedVariantId = useSlotsStore((s) => s.selectedVariantId);

  const setSceneStyleAnchor = useSlotsStore((s) => s.setSceneStyleAnchor);
  const toggleSceneStyleAnchorLock = useSlotsStore((s) => s.toggleSceneStyleAnchorLock);
  const setIconStyleAnchor = useSlotsStore((s) => s.setIconStyleAnchor);
  const toggleIconStyleAnchorLock = useSlotsStore((s) => s.toggleIconStyleAnchorLock);
  const selectAsset = useSlotsStore((s) => s.selectAsset);
  const toggleAssetVisible = useSlotsStore((s) => s.toggleAssetVisible);
  const toggleAssetApproved = useSlotsStore((s) => s.toggleAssetApproved);
  const updateAssetPrompt = useSlotsStore((s) => s.updateAssetPrompt);
  const setAssetAspectRatio = useSlotsStore((s) => s.setAssetAspectRatio);
  const setAssetTransparent = useSlotsStore((s) => s.setAssetTransparent);
  const setAssetBounds = useSlotsStore((s) => s.setAssetBounds);
  const setAssetReferenceImage = useSlotsStore((s) => s.setAssetReferenceImage);
  const clearAssetImage = useSlotsStore((s) => s.clearAssetImage);
  const restoreHistoryItem = useSlotsStore((s) => s.restoreHistoryItem);
  const renameAsset = useSlotsStore((s) => s.renameAsset);
  const moveAssetOrder = useSlotsStore((s) => s.moveAssetOrder);
  const duplicateAsset = useSlotsStore((s) => s.duplicateAsset);
  const deleteAsset = useSlotsStore((s) => s.deleteAsset);

  const assetInputRef = useRef<HTMLInputElement | null>(null);
  const refInputRef = useRef<HTMLInputElement | null>(null);

  const [dragZone, setDragZone] = useState<
    'scene_style' | 'icon_style' | 'asset' | 'ref' | null
  >(null);
  const [nameDraft, setNameDraft] = useState('');

  const selectedAsset = useMemo(
    () => assets.find((a) => a.id === selectedAssetId) || assets[0] || null,
    [assets, selectedAssetId],
  );

  useEffect(() => {
    setNameDraft(selectedAsset?.name || '');
  }, [selectedAsset?.id, selectedAsset?.name]);

  const activeVariant = useMemo(() => {
    if (!selectedAsset || !selectedAsset.variants.length) return null;
    const vid = selectedVariantId || selectedAsset.variants[0]?.id;
    return selectedAsset.variants.find((v) => v.id === vid) || selectedAsset.variants[0] || null;
  }, [selectedAsset, selectedVariantId]);

  const activeImageUrl = useMemo(() => {
    if (!selectedAsset) return undefined;
    if (activeVariant) {
      if (activeVariant.imageUrl) return activeVariant.imageUrl;
      return activeVariant.id === selectedAsset.variants[0]?.id ? selectedAsset.imageUrl : undefined;
    }
    return resolveSlotsAssetImage(selectedAsset, null);
  }, [selectedAsset, activeVariant]);

  const isGenerating = selectedAsset?.status === 'generating';
  const isSceneCategory = Boolean(
    selectedAsset && (selectedAsset.category === 'bg' || selectedAsset.category === 'popup_wheel'),
  );
  const hasMainSymbolImage = Boolean(
    selectedAsset && (selectedAsset.variants[0]?.imageUrl || selectedAsset.imageUrl),
  );
  const canDeriveGold = Boolean(
    selectedAsset?.category === 'symbol' && hasMainSymbolImage && !isGenerating,
  );
  const canConvertFsMood = Boolean(
    selectedAsset &&
      !isGenerating &&
      ((selectedAsset.id === 'bg_fs' && baseBgHasImage) || Boolean(activeImageUrl)),
  );
  const canPostProcess = Boolean(activeImageUrl && !isGenerating);

  const commitRename = () => {
    if (!selectedAsset) return;
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setNameDraft(selectedAsset.name);
      return;
    }
    if (trimmed !== selectedAsset.name) {
      renameAsset(selectedAsset.id, trimmed);
    }
  };

  const handleZoneDrop = (
    zone: 'asset' | 'ref',
    e: React.DragEvent,
    handler: (file: File) => void | Promise<void>,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setDragZone(null);
    const file = Array.from(e.dataTransfer?.files || []).find((f) => isSupportedSlotsImageFile(f));
    if (file) void handler(file);
  };

  return (
    <aside className="flex w-[336px] shrink-0 flex-col border-l border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-low)]">
      <div className="flex items-center justify-between border-b border-[var(--color-outline-variant)]/30 px-4 py-2.5">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-on-surface)]">
          <Sparkles className="h-3.5 w-3.5 text-[var(--color-primary)]" />
          节点精修控制台
        </span>
        {selectedAsset ? (
          <span className="rounded bg-[var(--color-surface-container-high)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-on-surface)]/75">
            PSD: {selectedAsset.psdFolder}
          </span>
        ) : null}
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3.5">
        {/* 1. 双轨画风锚点卡 */}
        <section className="space-y-2">
          <AnchorSlotCard
            title="场景氛围锚点"
            subtitle="作用于 背景 / 转盘弹窗（中景空气感）"
            imageUrl={sceneStyleAnchorUrl}
            locked={sceneStyleAnchorLocked}
            uploading={uploadingTarget === 'scene_style'}
            dragActive={dragZone === 'scene_style'}
            onDragEnterZone={() => setDragZone('scene_style')}
            onDragLeaveZone={() => setDragZone(null)}
            onDropFile={onUploadSceneAnchor}
            onUploadFile={onUploadSceneAnchor}
            onToggleLock={toggleSceneStyleAnchorLock}
            onClear={() => setSceneStyleAnchor('')}
          />

          <AnchorSlotCard
            title="图标 / UI 笔触锚点"
            subtitle="作用于 符号 / 转轮框 / 顶冠 / 挂件"
            imageUrl={iconStyleAnchorUrl}
            locked={iconStyleAnchorLocked}
            uploading={uploadingTarget === 'icon_style'}
            dragActive={dragZone === 'icon_style'}
            onDragEnterZone={() => setDragZone('icon_style')}
            onDragLeaveZone={() => setDragZone(null)}
            onDropFile={onUploadIconAnchor}
            onUploadFile={onUploadIconAnchor}
            onToggleLock={toggleIconStyleAnchorLock}
            onClear={() => setIconStyleAnchor('')}
          />
        </section>

        {selectedAsset ? (
          <motion.div
            key={selectedAsset.id}
            initial={{ opacity: 0.75, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            className="space-y-4"
          >
            {/* 标题编辑、图层叠序与复制/删除 */}
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <input
                    type="text"
                    aria-label="当前槽位名称"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      } else if (e.key === 'Escape') {
                        setNameDraft(selectedAsset.name);
                        e.currentTarget.blur();
                      }
                    }}
                    className="w-full rounded-lg border border-transparent bg-transparent px-1 py-0.5 text-sm font-semibold text-[var(--color-on-surface)] outline-none hover:border-[var(--color-outline-variant)]/45 focus:border-[var(--color-primary)] focus:bg-[var(--color-surface-container-lowest)]"
                  />
                  <div className="mt-0.5 flex items-center gap-1.5 px-1 text-[10px] text-[var(--color-on-surface)]/55">
                    <span className="truncate">{selectedAsset.id}</span>
                    <span>·</span>
                    <span>{selectedAsset.aspectRatio}</span>
                    <span>·</span>
                    <span className="font-mono text-[var(--color-primary)]">
                      Z:{selectedAsset.zIndex}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => toggleAssetVisible(selectedAsset.id)}
                    className={cn(
                      'rounded-lg border p-1.5 transition-colors',
                      selectedAsset.visible
                        ? 'border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]'
                        : 'border-[var(--color-outline-variant)]/30 bg-[var(--color-surface-container-high)] text-[var(--color-on-surface)]/45',
                    )}
                    title={selectedAsset.visible ? '舞台中已显示' : '舞台中已隐藏'}
                  >
                    {selectedAsset.visible ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleAssetApproved(selectedAsset.id)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition-colors',
                      selectedAsset.approved
                        ? 'border-[var(--color-primary)] bg-[var(--color-primary)]/15 text-[var(--color-primary)]'
                        : 'border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/75',
                    )}
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {selectedAsset.approved ? '已通过' : '审核'}
                  </button>
                </div>
              </div>

              {/* 图层顺序 + 复制 + 删除自定义槽位 */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => moveAssetOrder(selectedAsset.id, 'up')}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-lowest)] px-2 py-1 text-[10px] font-medium text-[var(--color-on-surface)]/80 hover:border-[var(--color-primary)]"
                  title="在当前视图图层叠序中上移一层"
                >
                  <ArrowUp className="h-3 w-3" />
                  上移一层
                </button>
                <button
                  type="button"
                  onClick={() => moveAssetOrder(selectedAsset.id, 'down')}
                  className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-lowest)] px-2 py-1 text-[10px] font-medium text-[var(--color-on-surface)]/80 hover:border-[var(--color-primary)]"
                  title="在当前视图图层叠序中下移一层"
                >
                  <ArrowDown className="h-3 w-3" />
                  下移一层
                </button>
                <button
                  type="button"
                  onClick={() => duplicateAsset(selectedAsset.id)}
                  className="inline-flex items-center justify-center gap-1 rounded-lg border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-lowest)] px-2 py-1 text-[10px] font-medium text-[var(--color-on-surface)]/80 hover:border-[var(--color-primary)]"
                  title="复制当前槽位为新自定义节点"
                >
                  <Copy className="h-3 w-3" />
                  复制
                </button>
                {selectedAsset.isCustom ? (
                  <button
                    type="button"
                    onClick={() => deleteAsset(selectedAsset.id)}
                    className="inline-flex items-center justify-center rounded-lg border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-lowest)] px-2 py-1 text-[10px] font-medium text-red-400 hover:border-red-400/60 hover:bg-red-500/10"
                    title="删除此自定义槽位"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                ) : null}
              </div>
            </div>

            {/* 2. 当前资产/变体大图预览区 */}
            <div
              onDragOver={(e) => {
                if (e.dataTransfer?.types?.includes('Files')) {
                  e.preventDefault();
                  setDragZone('asset');
                }
              }}
              onDragLeave={() => setDragZone(null)}
              onDrop={(e) => handleZoneDrop('asset', e, onUploadAssetImage)}
              className="space-y-2"
            >
              <input
                ref={assetInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void onUploadAssetImage(f);
                  e.target.value = '';
                }}
              />

              <div
                style={CHECKERBOARD_STYLE}
                onClick={() => {
                  if (!activeImageUrl && uploadingTarget !== 'asset') {
                    assetInputRef.current?.click();
                  }
                }}
                className={cn(
                  'relative flex h-40 w-full items-center justify-center overflow-hidden rounded-2xl border transition-all',
                  !activeImageUrl && 'cursor-pointer',
                  dragZone === 'asset'
                    ? 'border-2 border-dashed border-[var(--color-primary)] ring-2 ring-[var(--color-primary)]/25'
                    : 'border-[var(--color-outline-variant)]/45',
                )}
              >
                {uploadingTarget === 'asset' ? (
                  <div className="flex flex-col items-center gap-1.5 text-xs text-[var(--color-on-surface)]/80">
                    <Loader2 className="h-6 w-6 animate-spin text-[var(--color-primary)]" />
                    <span>正在上传…</span>
                  </div>
                ) : activeImageUrl ? (
                  <img
                    src={activeImageUrl}
                    alt={selectedAsset.name}
                    className="h-full w-full object-contain p-1.5"
                  />
                ) : (
                  <div className="flex flex-col items-center gap-1.5 px-4 text-center text-[var(--color-on-surface)]/55">
                    <ImagePlus className="h-6 w-6" />
                    <span className="text-[11px] font-medium">
                      点击上传、拖拽图片，或按 Ctrl+V 直接贴图
                    </span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  disabled={uploadingTarget === 'asset'}
                  onClick={() => assetInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] px-2 py-1.5 text-[11px] font-medium hover:border-[var(--color-primary)]"
                >
                  <Upload className="h-3 w-3" />
                  {activeImageUrl ? '替换图片' : '上传图片'}
                </button>
                <button
                  type="button"
                  disabled={!activeImageUrl}
                  onClick={() => {
                    if (!activeImageUrl) return;
                    if (isSceneCategory) {
                      setSceneStyleAnchor(activeImageUrl);
                    } else {
                      setIconStyleAnchor(activeImageUrl);
                    }
                  }}
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] px-2 py-1.5 text-[10px] font-medium hover:border-[var(--color-tertiary)] disabled:opacity-40"
                >
                  <Anchor className="h-3 w-3 shrink-0" />
                  {isSceneCategory ? '设为场景锚点' : '设为图标锚点'}
                </button>
                <button
                  type="button"
                  disabled={!activeImageUrl}
                  onClick={() =>
                    clearAssetImage(selectedAsset.id, activeVariant ? activeVariant.id : null)
                  }
                  className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] px-2 py-1.5 text-[11px] font-medium hover:border-red-400/60 hover:text-red-400 disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" />
                  清空
                </button>
              </div>
            </div>

            {/* 3. 状态变体切换胶囊 */}
            {selectedAsset.variants.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-[var(--color-on-surface)]/70">
                  状态变体 ({selectedAsset.variants.length})
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selectedAsset.variants.map((variant, idx) => {
                    const isAct = activeVariant?.id === variant.id;
                    const hasImg = Boolean(
                      variant.imageUrl || (idx === 0 && selectedAsset.imageUrl),
                    );
                    return (
                      <button
                        key={variant.id}
                        type="button"
                        onClick={() => selectAsset(selectedAsset.id, variant.id)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] transition-colors',
                          isAct
                            ? 'border-[var(--color-primary)] bg-[var(--color-primary)]/15 font-medium text-[var(--color-primary)]'
                            : 'border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-lowest)] text-[var(--color-on-surface)]/75 hover:text-[var(--color-on-surface)]',
                        )}
                      >
                        <span
                          className={cn(
                            'h-1.5 w-1.5 rounded-full',
                            hasImg ? 'bg-emerald-400' : 'bg-[var(--color-outline)]/50',
                          )}
                        />
                        {variant.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* 4. 构图 / 线框参考图槽 */}
            <div
              onDragOver={(e) => {
                if (e.dataTransfer?.types?.includes('Files')) {
                  e.preventDefault();
                  setDragZone('ref');
                }
              }}
              onDragLeave={() => setDragZone(null)}
              onDrop={(e) => handleZoneDrop('ref', e, onUploadReferenceImage)}
              className={cn(
                'rounded-xl border p-2.5 transition-colors',
                dragZone === 'ref'
                  ? 'border-[var(--color-primary)] bg-[var(--color-primary)]/10'
                  : 'border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)]',
              )}
            >
              <div className="mb-1.5 flex items-center justify-between text-[11px]">
                <span className="font-semibold text-[var(--color-on-surface)]/75">
                  局部构图 / 线框参考图
                </span>
                {selectedAsset.referenceImageUrl ? (
                  <button
                    type="button"
                    onClick={() => setAssetReferenceImage(selectedAsset.id, '')}
                    className="text-[10px] text-red-400 hover:underline"
                  >
                    移除
                  </button>
                ) : null}
              </div>

              <input
                ref={refInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void onUploadReferenceImage(f);
                  e.target.value = '';
                }}
              />

              {selectedAsset.referenceImageUrl ? (
                <div className="flex items-center gap-2">
                  <img
                    src={selectedAsset.referenceImageUrl}
                    alt="Reference"
                    className="h-10 w-10 rounded-lg border border-[var(--color-outline-variant)]/40 object-cover"
                  />
                  <button
                    type="button"
                    disabled={uploadingTarget === 'ref'}
                    onClick={() => refInputRef.current?.click()}
                    className="rounded-lg border border-[var(--color-outline-variant)]/50 px-2 py-1 text-[10px] font-medium hover:border-[var(--color-primary)]"
                  >
                    替换参考图
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={uploadingTarget === 'ref'}
                  onClick={() => refInputRef.current?.click()}
                  className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-[var(--color-outline-variant)]/50 py-1.5 text-[10px] text-[var(--color-on-surface)]/60 hover:border-[var(--color-primary)] hover:text-[var(--color-on-surface)]"
                >
                  {uploadingTarget === 'ref' ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Upload className="h-3 w-3" />
                  )}
                  上传草图 / 占位线框供图生图对齐
                </button>
              )}
            </div>

            {/* 5. 参数微调区：比例 / 透明底 / 像素坐标 */}
            <div className="space-y-2 rounded-xl border border-[var(--color-outline-variant)]/40 bg-[var(--color-surface-container-lowest)] p-3">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--color-on-surface)]/60">
                    NB3 画幅比例
                  </label>
                  <select
                    value={selectedAsset.aspectRatio}
                    onChange={(e) => setAssetAspectRatio(selectedAsset.id, e.target.value)}
                    className="w-full rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] px-2 py-1 text-xs outline-none focus:border-[var(--color-primary)]"
                  >
                    {SLOTS_NB3_ASPECT_RATIOS.map((ratio) => (
                      <option key={ratio} value={ratio}>
                        {ratio}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--color-on-surface)]/60">
                    背景通道
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setAssetTransparent(selectedAsset.id, !selectedAsset.transparentBackground)
                    }
                    className={cn(
                      'w-full rounded-lg border px-2 py-1 text-xs font-medium transition-colors',
                      selectedAsset.transparentBackground
                        ? 'border-[var(--color-primary)]/60 bg-[var(--color-primary)]/15 text-[var(--color-primary)]'
                        : 'border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-low)] text-[var(--color-on-surface)]/75',
                    )}
                  >
                    {selectedAsset.transparentBackground ? '透明背景 (PNG)' : '实底不透明'}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-1.5 pt-1">
                {(['x', 'y', 'width', 'height'] as const).map((field) => {
                  const labels = { x: 'X', y: 'Y', width: '宽 W', height: '高 H' };
                  return (
                    <div key={field}>
                      <label className="mb-0.5 block text-[10px] text-[var(--color-on-surface)]/55">
                        {labels[field]}
                      </label>
                      <input
                        type="number"
                        value={selectedAsset.targetBounds[field]}
                        onChange={(e) =>
                          setAssetBounds(selectedAsset.id, {
                            [field]: Number(e.target.value) || 0,
                          })
                        }
                        className="w-full rounded-md border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-low)] px-1.5 py-1 font-mono text-[11px] outline-none focus:border-[var(--color-primary)]"
                      />
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 6. NB3 生图参数、主生成与高频快捷派生区 */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="slots-inspector-prompt"
                  className="block text-[11px] font-semibold text-[var(--color-on-surface)]/75"
                >
                  {activeVariant ? `提示词 · ${activeVariant.label}` : '生成提示词'}
                </label>
                <span className="text-[10px] text-[var(--color-on-surface)]/50">
                  Nano Banana 3
                </span>
              </div>

              <textarea
                id="slots-inspector-prompt"
                rows={4}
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

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--color-on-surface)]/60">
                    输出分辨率
                  </label>
                  <select
                    value={resolution}
                    disabled={isGenerating}
                    onChange={(e) => onChangeResolution(e.target.value as SlotsNb3Resolution)}
                    className="w-full rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] px-2 py-1 text-xs outline-none focus:border-[var(--color-primary)] disabled:opacity-50"
                  >
                    <option value="1K">1K（快速预览）</option>
                    <option value="2K">2K（商用标准）</option>
                    <option value="4K">4K（超清母版）</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-[var(--color-on-surface)]/60">
                    思考深度
                  </label>
                  <select
                    value={thinkingLevel}
                    disabled={isGenerating}
                    onChange={(e) => onChangeThinkingLevel(e.target.value as SlotsNb3ThinkingLevel)}
                    className="w-full rounded-lg border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] px-2 py-1 text-xs outline-none focus:border-[var(--color-primary)] disabled:opacity-50"
                  >
                    <option value="minimal">极速（minimal）</option>
                    <option value="medium">均衡（medium）</option>
                    <option value="high">高精细（high）</option>
                  </select>
                </div>
              </div>

              {selectedAsset.status === 'error' && selectedAsset.error ? (
                <div className="flex items-start gap-1.5 rounded-xl border border-red-500/40 bg-red-500/10 px-2.5 py-2 text-[11px] text-red-400">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-words">{selectedAsset.error}</span>
                </div>
              ) : null}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={onGenerate}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--color-primary)] px-3 py-2 text-xs font-semibold text-[var(--color-on-primary-fixed)] transition-opacity hover:opacity-95 disabled:cursor-wait disabled:opacity-75"
                >
                  {isGenerating ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      NB3 正在生成 / 处理中…
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3.5 w-3.5" />
                      NB3 生成当前槽位
                    </>
                  )}
                </button>
                {isGenerating ? (
                  <button
                    type="button"
                    onClick={onCancelGenerate}
                    className="inline-flex items-center gap-1 rounded-xl border border-[var(--color-outline-variant)]/50 bg-[var(--color-surface-container-lowest)] px-2.5 py-2 text-xs font-medium text-[var(--color-on-surface)]/80 hover:border-red-400/60 hover:text-red-400"
                    title="取消当前生成"
                  >
                    <X className="h-3.5 w-3.5" />
                    取消
                  </button>
                ) : null}
              </div>

              {/* Slots 高频快捷指令芯片 */}
              <div className="space-y-1.5 pt-1">
                <div className="text-[10px] font-semibold text-[var(--color-on-surface)]/60">
                  Slots 高频快捷派生与后处理
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    disabled={!canDeriveGold}
                    onClick={onDeriveGold}
                    title={canDeriveGold ? '基于主图派生 _gold 金卡变体' : '需先选中含主图的棋盘符号'}
                    className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-lowest)] px-2 py-1.5 text-[11px] font-medium text-[var(--color-on-surface)]/85 transition-colors hover:border-[var(--color-tertiary)] hover:text-[var(--color-tertiary)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Coins className="h-3 w-3" />
                    派生 _gold 金卡
                  </button>
                  <button
                    type="button"
                    disabled={!canConvertFsMood}
                    onClick={onConvertFsMood}
                    title={canConvertFsMood ? '转为 Free Spin 狂暴/高潮氛围' : '需有底图或 Base 主背景图'}
                    className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-lowest)] px-2 py-1.5 text-[11px] font-medium text-[var(--color-on-surface)]/85 transition-colors hover:border-[var(--color-primary)] hover:text-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Flame className="h-3 w-3" />
                    转 FS 狂暴氛围
                  </button>
                  <button
                    type="button"
                    disabled={!canPostProcess}
                    onClick={onCutout}
                    title={canPostProcess ? '调用 NB3 一键精确去除背景' : '当前槽位暂无图片'}
                    className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-lowest)] px-2 py-1.5 text-[11px] font-medium text-[var(--color-on-surface)]/85 transition-colors hover:border-[var(--color-secondary)] hover:text-[var(--color-secondary)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Scissors className="h-3 w-3" />
                    一键去底抠图
                  </button>
                  <button
                    type="button"
                    disabled={!canPostProcess}
                    onClick={onUpscale}
                    title={canPostProcess ? '调用 NB3 2K 高清超分精修' : '当前槽位暂无图片'}
                    className="inline-flex items-center justify-center gap-1 rounded-xl border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-lowest)] px-2 py-1.5 text-[11px] font-medium text-[var(--color-on-surface)]/85 transition-colors hover:border-[var(--color-primary)] hover:text-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Wand2 className="h-3 w-3" />
                    2K 超分精修
                  </button>
                  <button
                    type="button"
                    disabled={!canPostProcess}
                    onClick={onOpenMaskRepaint}
                    title={canPostProcess ? '打开画笔蒙版弹窗对局部区域进行重绘精修' : '当前槽位暂无图片'}
                    className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--color-outline-variant)]/45 bg-[var(--color-surface-container-lowest)] px-2 py-1.5 text-[11px] font-medium text-[var(--color-on-surface)]/85 transition-colors hover:border-[var(--color-primary)] hover:text-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Paintbrush className="h-3 w-3" />
                    局部涂抹重绘
                  </button>
                </div>
              </div>
            </div>

            {/* 7. 历史版本回溯条 */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--color-on-surface)]/75">
                <span className="flex items-center gap-1">
                  <History className="h-3.5 w-3.5" />
                  历史版本 ({selectedAsset.history.length})
                </span>
                <span className="text-[10px] font-normal text-[var(--color-on-surface)]/50">
                  点击恢复
                </span>
              </div>
              {selectedAsset.history.length > 0 ? (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {selectedAsset.history.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => restoreHistoryItem(selectedAsset.id, item.id)}
                      style={CHECKERBOARD_STYLE}
                      className="group relative h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-[var(--color-outline-variant)]/50 hover:border-[var(--color-primary)]"
                      title={`恢复于 ${new Date(item.createdAt).toLocaleTimeString()}`}
                    >
                      <img
                        src={item.imageUrl}
                        alt="History"
                        className="h-full w-full object-contain"
                      />
                    </button>
                  ))}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-[var(--color-outline-variant)]/40 py-2.5 text-center text-[10px] text-[var(--color-on-surface)]/45">
                  暂无历史记录（上传或生成后自动保存）
                </div>
              )}
            </div>
          </motion.div>
        ) : (
          <div className="p-4 text-xs text-[var(--color-on-surface)]/60">
            请在左侧选择一个资产节点
          </div>
        )}
      </div>
    </aside>
  );
});
