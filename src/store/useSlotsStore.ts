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
  SlotsViewMode,
} from '../types/slots';

export type SlotsStoreState = {
  projectTitle: string;
  themeDescription: string;
  styleAnchorUrl: string;
  styleAnchorLocked: boolean;
  viewMode: SlotsViewMode;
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
  setLayoutPreset: (preset: SlotsLayoutPreset) => void;
  toggleHudMask: (mask: SlotsHudMaskKind) => void;
  setShowLayoutGuides: (show: boolean) => void;
  selectAsset: (assetId: string, variantId?: string | null) => void;
  updateAssetImage: (
    assetId: string,
    imageUrl: string,
    opts?: { prompt?: string; variantId?: string | null },
  ) => void;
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
    layoutPreset: SLOTS_VIEW_DEFAULT_PRESET.base,
    activeHudMasks: ['ipad'] as SlotsHudMaskKind[],
    showLayoutGuides: true,
    assets,
    selectedAssetId: assets[0]?.id || '',
    selectedVariantId: null as string | null,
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

  selectAsset: (assetId, variantId = null) =>
    set({ selectedAssetId: assetId, selectedVariantId: variantId }),

  updateAssetImage: (assetId, imageUrl, opts) =>
    set((state) => {
      const now = Date.now();
      const variantId = opts?.variantId ?? null;
      return {
        assets: state.assets.map((asset) => {
          if (asset.id !== assetId) return asset;
          const historyEntry: SlotsAssetHistoryItem = {
            id: `hist_${now}_${Math.random().toString(36).slice(2, 7)}`,
            imageUrl,
            prompt: opts?.prompt ?? asset.prompt,
            createdAt: now,
            ...(variantId ? { variantId } : {}),
          };
          const nextVariants = variantId
            ? asset.variants.map((v) =>
                v.id === variantId
                  ? {
                      ...v,
                      imageUrl,
                      ...(opts?.prompt !== undefined ? { prompt: opts.prompt } : {}),
                      updatedAt: now,
                    }
                  : v,
              )
            : asset.variants;
          return {
            ...asset,
            ...(variantId ? {} : { imageUrl }),
            ...(opts?.prompt !== undefined && !variantId ? { prompt: opts.prompt } : {}),
            variants: nextVariants,
            history: [historyEntry, ...asset.history].slice(0, 30),
            status: 'idle',
            error: undefined,
          };
        }),
      };
    }),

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
