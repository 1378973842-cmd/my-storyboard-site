import { create } from 'zustand';
import {
  SLOTS_VIEW_DEFAULT_PRESET,
  createDefaultSlotsAssets,
} from '../constants/slotsSpecs';
import type {
  SlotsAssetHistoryItem,
  SlotsAssetNode,
  SlotsAssetStatus,
  SlotsAssetVariant,
  SlotsHudMaskKind,
  SlotsLayoutPreset,
  SlotsRect,
  SlotsStageDisplayMode,
  SlotsViewMode,
} from '../types/slots';

/** 解析资产当前应展示的图片 URL（变体优先，其次主图，再兜底首个有图变体） */
export function resolveSlotsAssetImage(
  asset: SlotsAssetNode,
  preferredVariantId?: string | null,
): string | undefined {
  if (preferredVariantId && asset.variants.length > 0) {
    const matched = asset.variants.find((v) => v.id === preferredVariantId);
    if (matched?.imageUrl) return matched.imageUrl;
  }
  if (asset.imageUrl) return asset.imageUrl;
  return asset.variants.find((v) => Boolean(v.imageUrl))?.imageUrl;
}

export type SlotsStoreState = {
  projectTitle: string;
  themeDescription: string;
  styleAnchorUrl: string;
  styleAnchorLocked: boolean;
  viewMode: SlotsViewMode;
  stageDisplayMode: SlotsStageDisplayMode;
  layoutPreset: SlotsLayoutPreset;
  activeHudMasks: SlotsHudMaskKind[];
  showLayoutGuides: boolean;
  assets: SlotsAssetNode[];
  selectedAssetId: string;
  selectedVariantId: string | null;

  setProjectMeta: (patch: { projectTitle?: string; themeDescription?: string }) => void;
  setStyleAnchor: (url: string) => void;
  toggleStyleAnchorLock: () => void;
  setViewMode: (mode: SlotsViewMode) => void;
  setStageDisplayMode: (mode: SlotsStageDisplayMode) => void;
  setLayoutPreset: (preset: SlotsLayoutPreset) => void;
  toggleHudMask: (mask: SlotsHudMaskKind) => void;
  setShowLayoutGuides: (show: boolean) => void;
  selectAsset: (assetId: string, variantId?: string | null) => void;
  updateAssetImage: (
    assetId: string,
    imageUrl: string,
    opts?: { prompt?: string; variantId?: string | null },
  ) => void;
  clearAssetImage: (assetId: string, variantId?: string | null) => void;
  restoreHistoryItem: (assetId: string, historyId: string) => void;
  setAssetReferenceImage: (assetId: string, url: string) => void;
  setAssetBounds: (assetId: string, patch: Partial<SlotsRect>) => void;
  setAssetAspectRatio: (assetId: string, aspectRatio: string) => void;
  setAssetTransparent: (assetId: string, transparent: boolean) => void;
  upsertAssetVariant: (assetId: string, variant: SlotsAssetVariant) => void;
  toggleAssetVisible: (assetId: string) => void;
  toggleAssetApproved: (assetId: string) => void;
  setAssetStatus: (assetId: string, status: SlotsAssetStatus, error?: string) => void;
  updateAssetPrompt: (assetId: string, prompt: string, variantId?: string | null) => void;
  resetWorkspace: () => void;
};

function makeInitialState() {
  const assets = createDefaultSlotsAssets();
  return {
    projectTitle: '未命名 Slots 机台工程',
    themeDescription: '',
    styleAnchorUrl: '',
    styleAnchorLocked: true,
    viewMode: 'base' as SlotsViewMode,
    stageDisplayMode: 'board' as SlotsStageDisplayMode,
    layoutPreset: SLOTS_VIEW_DEFAULT_PRESET.base,
    activeHudMasks: ['ipad'] as SlotsHudMaskKind[],
    showLayoutGuides: true,
    assets,
    selectedAssetId: assets[0]?.id || '',
    selectedVariantId: (assets[0]?.variants[0]?.id ?? null) as string | null,
  };
}

export const useSlotsStore = create<SlotsStoreState>((set) => ({
  ...makeInitialState(),

  setProjectMeta: (patch) =>
    set((state) => ({
      projectTitle: patch.projectTitle !== undefined ? patch.projectTitle : state.projectTitle,
      themeDescription:
        patch.themeDescription !== undefined ? patch.themeDescription : state.themeDescription,
    })),

  setStyleAnchor: (url) => set({ styleAnchorUrl: String(url || '').trim() }),

  toggleStyleAnchorLock: () =>
    set((state) => ({ styleAnchorLocked: !state.styleAnchorLocked })),

  setViewMode: (mode) =>
    set({
      viewMode: mode,
      layoutPreset: SLOTS_VIEW_DEFAULT_PRESET[mode],
    }),

  setStageDisplayMode: (mode) => set({ stageDisplayMode: mode }),

  setLayoutPreset: (preset) => set({ layoutPreset: preset }),

  toggleHudMask: (mask) =>
    set((state) => {
      const exists = state.activeHudMasks.includes(mask);
      return {
        activeHudMasks: exists
          ? state.activeHudMasks.filter((m) => m !== mask)
          : [...state.activeHudMasks, mask],
      };
    }),

  setShowLayoutGuides: (show) => set({ showLayoutGuides: show }),

  selectAsset: (assetId, variantId) =>
    set((state) => {
      if (variantId !== undefined) {
        return { selectedAssetId: assetId, selectedVariantId: variantId };
      }
      const target = state.assets.find((a) => a.id === assetId);
      return {
        selectedAssetId: assetId,
        selectedVariantId: target?.variants[0]?.id ?? null,
      };
    }),

  updateAssetImage: (assetId, imageUrl, opts) =>
    set((state) => {
      const now = Date.now();
      const cleanUrl = String(imageUrl || '').trim();
      if (!cleanUrl) return state;
      const variantId = opts?.variantId ?? null;
      return {
        assets: state.assets.map((asset) => {
          if (asset.id !== assetId) return asset;
          const firstVarId = asset.variants[0]?.id;
          const isUpdatingMainOrFirst = !variantId || (firstVarId && variantId === firstVarId);
          const historyEntry: SlotsAssetHistoryItem = {
            id: `hist_${now}_${Math.random().toString(36).slice(2, 7)}`,
            imageUrl: cleanUrl,
            prompt: opts?.prompt ?? asset.prompt,
            createdAt: now,
            ...(variantId ? { variantId } : {}),
          };
          const nextVariants = asset.variants.map((v, idx) => {
            const shouldUpdate =
              (variantId && v.id === variantId) || (!variantId && idx === 0);
            if (!shouldUpdate) return v;
            return {
              ...v,
              imageUrl: cleanUrl,
              ...(opts?.prompt !== undefined ? { prompt: opts.prompt } : {}),
              updatedAt: now,
            };
          });
          return {
            ...asset,
            ...(isUpdatingMainOrFirst ? { imageUrl: cleanUrl } : {}),
            ...(opts?.prompt !== undefined && !variantId ? { prompt: opts.prompt } : {}),
            variants: nextVariants,
            history: [historyEntry, ...asset.history].slice(0, 30),
            status: 'idle',
            error: undefined,
          };
        }),
      };
    }),

  clearAssetImage: (assetId, variantId = null) =>
    set((state) => ({
      assets: state.assets.map((asset) => {
        if (asset.id !== assetId) return asset;
        const firstVarId = asset.variants[0]?.id;
        const clearingMainOrFirst = !variantId || (firstVarId && variantId === firstVarId);
        const nextVariants = asset.variants.map((v, idx) => {
          const shouldClear = (variantId && v.id === variantId) || (!variantId && idx === 0);
          return shouldClear ? { ...v, imageUrl: undefined } : v;
        });
        return {
          ...asset,
          ...(clearingMainOrFirst ? { imageUrl: undefined } : {}),
          variants: nextVariants,
        };
      }),
    })),

  restoreHistoryItem: (assetId, historyId) =>
    set((state) => {
      const target = state.assets.find((a) => a.id === assetId);
      const item = target?.history.find((h) => h.id === historyId);
      if (!target || !item) return state;
      const now = Date.now();
      const firstVarId = target.variants[0]?.id;
      const variantId = item.variantId ?? null;
      const isMainOrFirst = !variantId || (firstVarId && variantId === firstVarId);
      return {
        assets: state.assets.map((asset) => {
          if (asset.id !== assetId) return asset;
          return {
            ...asset,
            ...(isMainOrFirst ? { imageUrl: item.imageUrl } : {}),
            variants: asset.variants.map((v, idx) => {
              const hit = (variantId && v.id === variantId) || (!variantId && idx === 0);
              return hit ? { ...v, imageUrl: item.imageUrl, updatedAt: now } : v;
            }),
            status: 'idle',
            error: undefined,
          };
        }),
        ...(variantId ? { selectedVariantId: variantId } : {}),
      };
    }),

  setAssetReferenceImage: (assetId, url) =>
    set((state) => ({
      assets: state.assets.map((asset) =>
        asset.id === assetId
          ? { ...asset, referenceImageUrl: String(url || '').trim() || undefined }
          : asset,
      ),
    })),

  setAssetBounds: (assetId, patch) =>
    set((state) => ({
      assets: state.assets.map((asset) =>
        asset.id === assetId
          ? {
              ...asset,
              targetBounds: {
                ...asset.targetBounds,
                ...patch,
                width: Math.max(16, Math.round(patch.width ?? asset.targetBounds.width)),
                height: Math.max(16, Math.round(patch.height ?? asset.targetBounds.height)),
                x: Math.round(patch.x ?? asset.targetBounds.x),
                y: Math.round(patch.y ?? asset.targetBounds.y),
              },
            }
          : asset,
      ),
    })),

  setAssetAspectRatio: (assetId, aspectRatio) =>
    set((state) => ({
      assets: state.assets.map((asset) =>
        asset.id === assetId ? { ...asset, aspectRatio } : asset,
      ),
    })),

  setAssetTransparent: (assetId, transparent) =>
    set((state) => ({
      assets: state.assets.map((asset) =>
        asset.id === assetId ? { ...asset, transparentBackground: transparent } : asset,
      ),
    })),

  upsertAssetVariant: (assetId, variant) =>
    set((state) => ({
      assets: state.assets.map((asset) => {
        if (asset.id !== assetId) return asset;
        const idx = asset.variants.findIndex((v) => v.id === variant.id);
        const nextVariants =
          idx >= 0
            ? asset.variants.map((v, i) => (i === idx ? { ...v, ...variant } : v))
            : [...asset.variants, variant];
        return { ...asset, variants: nextVariants };
      }),
    })),

  toggleAssetVisible: (assetId) =>
    set((state) => ({
      assets: state.assets.map((asset) =>
        asset.id === assetId ? { ...asset, visible: !asset.visible } : asset,
      ),
    })),

  toggleAssetApproved: (assetId) =>
    set((state) => ({
      assets: state.assets.map((asset) =>
        asset.id === assetId ? { ...asset, approved: !asset.approved } : asset,
      ),
    })),

  setAssetStatus: (assetId, status, error) =>
    set((state) => ({
      assets: state.assets.map((asset) =>
        asset.id === assetId ? { ...asset, status, error } : asset,
      ),
    })),

  updateAssetPrompt: (assetId, prompt, variantId = null) =>
    set((state) => ({
      assets: state.assets.map((asset) => {
        if (asset.id !== assetId) return asset;
        if (variantId) {
          return {
            ...asset,
            variants: asset.variants.map((v) =>
              v.id === variantId ? { ...v, prompt } : v,
            ),
          };
        }
        return { ...asset, prompt };
      }),
    })),

  resetWorkspace: () => set(makeInitialState()),
}));
