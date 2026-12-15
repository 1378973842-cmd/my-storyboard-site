import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  SLOTS_CANVAS_SPEC,
  SLOTS_CATEGORY_BASE_ZINDEX,
  SLOTS_DEFAULT_HUD_PATHS,
  SLOTS_VIEW_DEFAULT_PRESET,
  computeSymbolGridBounds,
  createDefaultSlotsAssets,
} from '../constants/slotsSpecs';
import type {
  SlotsAssetCategory,
  SlotsAssetHistoryItem,
  SlotsAssetNode,
  SlotsAssetStatus,
  SlotsAssetVariant,
  SlotsConceptTrace,
  SlotsGuideLine,
  SlotsHudAssets,
  SlotsHudMaskKind,
  SlotsLayoutPreset,
  SlotsRect,
  SlotsStageDisplayMode,
  SlotsViewMode,
} from '../types/slots';

const SLOTS_WORKSPACE_STORAGE_KEY = 'dreamgrid-slots-workspace-v2';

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

function normalizeAssetsList(rawAssets: SlotsAssetNode[]): SlotsAssetNode[] {
  const counters: Record<SlotsAssetCategory, number> = { ...SLOTS_CATEGORY_BASE_ZINDEX };
  const usedZ = new Set<number>();

  return rawAssets.map((asset) => {
    const cat: SlotsAssetCategory = asset.category in counters ? asset.category : 'symbol';
    let z = typeof asset.zIndex === 'number' && Number.isFinite(asset.zIndex)
      ? Math.round(asset.zIndex)
      : counters[cat];
    while (usedZ.has(z)) {
      z += 1;
    }
    usedZ.add(z);
    counters[cat] = Math.max(counters[cat], z + 1);

    return {
      ...asset,
      zIndex: z,
      variants: Array.isArray(asset.variants) ? asset.variants : [],
      history: Array.isArray(asset.history) ? asset.history : [],
      viewModes: Array.isArray(asset.viewModes) && asset.viewModes.length > 0 ? asset.viewModes : ['base'],
      status: asset.status === 'generating' ? 'idle' : asset.status || 'idle',
      error: asset.status === 'generating' ? undefined : asset.error,
    };
  });
}

function clampGuidePos(axis: 'x' | 'y', pos: number): number {
  const max = axis === 'x' ? SLOTS_CANVAS_SPEC.width : SLOTS_CANVAS_SPEC.height;
  return Math.max(0, Math.min(max, Math.round(pos)));
}

function isMultiCellSpecialSymbol(asset: SlotsAssetNode): boolean {
  if (asset.id === 'sym_wild_1x3' || asset.aspectRatio === '9:16') return true;
  const { width, height } = asset.targetBounds;
  if (width <= 0 || height <= 0) return false;
  return height > width * 1.6 || width > height * 1.6;
}

export type AddCustomAssetInput = {
  name: string;
  category: SlotsAssetCategory;
  psdFolder: string;
  viewModes: SlotsViewMode[];
  targetBounds?: SlotsRect;
  aspectRatio?: string;
  transparentBackground?: boolean;
};

export type SlotsStoreState = {
  projectTitle: string;
  themeDescription: string;
  sceneStyleAnchorUrl: string;
  sceneStyleAnchorLocked: boolean;
  iconStyleAnchorUrl: string;
  iconStyleAnchorLocked: boolean;
  hudAssets: SlotsHudAssets;
  viewMode: SlotsViewMode;
  stageDisplayMode: SlotsStageDisplayMode;
  layoutPreset: SlotsLayoutPreset;
  activeHudMasks: SlotsHudMaskKind[];
  showLayoutGuides: boolean;
  grayscaleCheck: boolean;
  guideLines: SlotsGuideLine[];
  conceptTrace: SlotsConceptTrace;
  showJpPlaceholder: boolean;
  showPhonePreview: boolean;
  assets: SlotsAssetNode[];
  selectedAssetId: string;
  selectedVariantId: string | null;

  setProjectMeta: (patch: { projectTitle?: string; themeDescription?: string }) => void;
  setSceneStyleAnchor: (url: string) => void;
  toggleSceneStyleAnchorLock: () => void;
  setIconStyleAnchor: (url: string) => void;
  toggleIconStyleAnchorLock: () => void;
  setHudAssets: (patch: Partial<SlotsHudAssets>) => void;
  resetHudAssetsToDefault: () => void;
  setViewMode: (mode: SlotsViewMode) => void;
  setStageDisplayMode: (mode: SlotsStageDisplayMode) => void;
  setLayoutPreset: (preset: SlotsLayoutPreset) => void;
  toggleHudMask: (mask: SlotsHudMaskKind) => void;
  setShowLayoutGuides: (show: boolean) => void;
  toggleGrayscaleCheck: () => void;
  setConceptTrace: (patch: Partial<SlotsConceptTrace>) => void;
  clearConceptTrace: () => void;
  toggleJpPlaceholder: () => void;
  togglePhonePreview: () => void;
  addGuideLine: (axis: 'x' | 'y', pos: number) => string;
  updateGuideLine: (id: string, pos: number) => void;
  removeGuideLine: (id: string) => void;
  clearGuideLines: () => void;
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
  addCustomAsset: (input: AddCustomAssetInput) => string;
  duplicateAsset: (assetId: string) => void;
  deleteAsset: (assetId: string) => void;
  renameAsset: (assetId: string, name: string) => void;
  moveAssetOrder: (assetId: string, direction: 'up' | 'down') => void;
  reflowSymbolsToLayout: () => void;
  exportProjectJson: () => string;
  importProjectJson: (rawJson: string) => void;
  resetWorkspace: () => void;
};

function makeInitialHudAssets(): SlotsHudAssets {
  return {
    topBarUrl: SLOTS_DEFAULT_HUD_PATHS.topBarUrl,
    bottomBarUrl: SLOTS_DEFAULT_HUD_PATHS.bottomBarUrl,
    showRealHud: true,
    hudOpacity: 1,
  };
}

function makeInitialConceptTrace(): SlotsConceptTrace {
  return {
    imageUrl: '',
    visible: true,
    opacity: 0.45,
    placement: 'under',
  };
}

function makeInitialState() {
  const assets = createDefaultSlotsAssets();
  return {
    projectTitle: '未命名 Slots 机台工程',
    themeDescription: '',
    sceneStyleAnchorUrl: '',
    sceneStyleAnchorLocked: true,
    iconStyleAnchorUrl: '',
    iconStyleAnchorLocked: true,
    hudAssets: makeInitialHudAssets(),
    viewMode: 'base' as SlotsViewMode,
    stageDisplayMode: 'board' as SlotsStageDisplayMode,
    layoutPreset: SLOTS_VIEW_DEFAULT_PRESET.base,
    activeHudMasks: ['ipad'] as SlotsHudMaskKind[],
    showLayoutGuides: true,
    grayscaleCheck: false,
    guideLines: [] as SlotsGuideLine[],
    conceptTrace: makeInitialConceptTrace(),
    showJpPlaceholder: false,
    showPhonePreview: false,
    assets,
    selectedAssetId: assets[0]?.id || '',
    selectedVariantId: (assets[0]?.variants[0]?.id ?? null) as string | null,
  };
}

function pickNextZIndex(assets: SlotsAssetNode[], category: SlotsAssetCategory): number {
  const base = SLOTS_CATEGORY_BASE_ZINDEX[category] ?? 500;
  const maxSameCat = assets
    .filter((a) => a.category === category)
    .reduce((acc, item) => Math.max(acc, item.zIndex ?? base), base - 1);
  let candidate = maxSameCat + 1;
  const used = new Set(assets.map((a) => a.zIndex));
  while (used.has(candidate)) {
    candidate += 1;
  }
  return candidate;
}

export const useSlotsStore = create<SlotsStoreState>()(
  persist(
    (set, get) => ({
      ...makeInitialState(),

      setProjectMeta: (patch) =>
        set((state) => ({
          projectTitle: patch.projectTitle !== undefined ? patch.projectTitle : state.projectTitle,
          themeDescription:
            patch.themeDescription !== undefined ? patch.themeDescription : state.themeDescription,
        })),

      setSceneStyleAnchor: (url) => set({ sceneStyleAnchorUrl: String(url || '').trim() }),

      toggleSceneStyleAnchorLock: () =>
        set((state) => ({ sceneStyleAnchorLocked: !state.sceneStyleAnchorLocked })),

      setIconStyleAnchor: (url) => set({ iconStyleAnchorUrl: String(url || '').trim() }),

      toggleIconStyleAnchorLock: () =>
        set((state) => ({ iconStyleAnchorLocked: !state.iconStyleAnchorLocked })),

      setHudAssets: (patch) =>
        set((state) => ({
          hudAssets: {
            ...state.hudAssets,
            ...patch,
            hudOpacity:
              patch.hudOpacity !== undefined
                ? Math.max(0.1, Math.min(1, patch.hudOpacity))
                : state.hudAssets.hudOpacity,
          },
        })),

      resetHudAssetsToDefault: () =>
        set((state) => ({
          hudAssets: {
            ...state.hudAssets,
            topBarUrl: SLOTS_DEFAULT_HUD_PATHS.topBarUrl,
            bottomBarUrl: SLOTS_DEFAULT_HUD_PATHS.bottomBarUrl,
          },
        })),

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

      toggleGrayscaleCheck: () =>
        set((state) => ({ grayscaleCheck: !state.grayscaleCheck })),

      setConceptTrace: (patch) =>
        set((state) => ({
          conceptTrace: {
            ...state.conceptTrace,
            ...patch,
            opacity:
              patch.opacity !== undefined
                ? Math.max(0.05, Math.min(1, patch.opacity))
                : state.conceptTrace.opacity,
          },
        })),

      clearConceptTrace: () =>
        set(() => ({
          conceptTrace: makeInitialConceptTrace(),
        })),

      toggleJpPlaceholder: () =>
        set((state) => ({ showJpPlaceholder: !state.showJpPlaceholder })),

      togglePhonePreview: () =>
        set((state) => ({ showPhonePreview: !state.showPhonePreview })),

      addGuideLine: (axis, pos) => {
        const id = `guide_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const clamped = clampGuidePos(axis, pos);
        set((state) => ({
          guideLines: [...state.guideLines, { id, axis, pos: clamped }],
        }));
        return id;
      },

      updateGuideLine: (id, pos) =>
        set((state) => ({
          guideLines: state.guideLines.map((line) =>
            line.id === id ? { ...line, pos: clampGuidePos(line.axis, pos) } : line,
          ),
        })),

      removeGuideLine: (id) =>
        set((state) => ({
          guideLines: state.guideLines.filter((line) => line.id !== id),
        })),

      clearGuideLines: () => set({ guideLines: [] }),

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

      addCustomAsset: (input) => {
        const cleanName = String(input.name || '').trim() || '自定义槽位';
        const cleanFolder = String(input.psdFolder || '').trim() || '普通转';
        const viewModes: SlotsViewMode[] =
          Array.isArray(input.viewModes) && input.viewModes.length > 0
            ? input.viewModes
            : [get().viewMode];
        const id = `custom_${input.category}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;

        set((state) => {
          const zIndex = pickNextZIndex(state.assets, input.category);
          const symCount = state.assets.filter((a) => a.category === 'symbol').length;
          const defaultBounds: SlotsRect =
            input.targetBounds ??
            (input.category === 'bg'
              ? { x: 0, y: 0, width: 1960, height: 1200, label: cleanName }
              : input.category === 'symbol'
                ? { ...computeSymbolGridBounds(state.layoutPreset, symCount), label: cleanName }
                : { x: 680, y: 420, width: 420, height: 320, label: cleanName });

          const newNode: SlotsAssetNode = {
            id,
            category: input.category,
            name: cleanName,
            psdFolder: cleanFolder,
            viewModes,
            targetBounds: defaultBounds,
            aspectRatio: input.aspectRatio || (input.category === 'bg' ? '16:9' : '1:1'),
            transparentBackground:
              input.transparentBackground !== undefined
                ? input.transparentBackground
                : input.category !== 'bg',
            prompt: `商业横版 Slots 游戏组件「${cleanName}」，高清精细游戏美术质感，${input.category === 'bg' ? '宏大氛围构图' : '纯透明背景正面视图'}。`,
            variants: [],
            history: [],
            visible: true,
            approved: false,
            status: 'idle',
            zIndex,
            isCustom: true,
          };

          return {
            assets: [...state.assets, newNode],
            selectedAssetId: id,
            selectedVariantId: null,
          };
        });

        return id;
      },

      duplicateAsset: (assetId) =>
        set((state) => {
          const source = state.assets.find((a) => a.id === assetId);
          if (!source) return state;
          const id = `custom_${source.category}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
          const zIndex = pickNextZIndex(state.assets, source.category);
          const isBg = source.category === 'bg';
          const copy: SlotsAssetNode = {
            ...source,
            id,
            name: `${source.name} 副本`,
            targetBounds: isBg
              ? { ...source.targetBounds }
              : {
                  ...source.targetBounds,
                  x: Math.min(SLOTS_CANVAS_SPEC.width - 32, source.targetBounds.x + 24),
                  y: Math.min(SLOTS_CANVAS_SPEC.height - 32, source.targetBounds.y + 24),
                },
            variants: source.variants.map((v) => ({ ...v })),
            history: [],
            approved: false,
            status: 'idle',
            error: undefined,
            zIndex,
            isCustom: true,
          };
          const idx = state.assets.findIndex((a) => a.id === assetId);
          const nextAssets = [...state.assets];
          nextAssets.splice(idx + 1, 0, copy);
          return {
            assets: nextAssets,
            selectedAssetId: id,
            selectedVariantId: copy.variants[0]?.id ?? null,
          };
        }),

      deleteAsset: (assetId) =>
        set((state) => {
          if (state.assets.length <= 1) return state;
          const targetIdx = state.assets.findIndex((a) => a.id === assetId);
          if (targetIdx < 0) return state;
          const nextAssets = state.assets.filter((a) => a.id !== assetId);
          if (state.selectedAssetId !== assetId) {
            return { assets: nextAssets };
          }
          const fallback = nextAssets[Math.min(targetIdx, nextAssets.length - 1)] || nextAssets[0];
          return {
            assets: nextAssets,
            selectedAssetId: fallback?.id || '',
            selectedVariantId: fallback?.variants[0]?.id ?? null,
          };
        }),

      renameAsset: (assetId, name) =>
        set((state) => {
          const clean = String(name || '').trim();
          if (!clean) return state;
          return {
            assets: state.assets.map((asset) =>
              asset.id === assetId ? { ...asset, name: clean } : asset,
            ),
          };
        }),

      moveAssetOrder: (assetId, direction) =>
        set((state) => {
          const target = state.assets.find((a) => a.id === assetId);
          if (!target) return state;

          const inCurrentView = target.viewModes.includes(state.viewMode)
            ? state.assets.filter((a) => a.viewModes.includes(state.viewMode))
            : [...state.assets];
          const sorted = [...inCurrentView].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
          const pos = sorted.findIndex((a) => a.id === assetId);
          if (pos < 0) return state;

          const neighborPos = direction === 'up' ? pos + 1 : pos - 1;
          if (neighborPos < 0 || neighborPos >= sorted.length) return state;

          const neighbor = sorted[neighborPos];
          let targetNewZ = neighbor.zIndex;
          let neighborNewZ = target.zIndex;
          if (targetNewZ === neighborNewZ) {
            targetNewZ = direction === 'up' ? target.zIndex + 1 : target.zIndex - 1;
          }

          return {
            assets: state.assets.map((asset) => {
              if (asset.id === target.id) return { ...asset, zIndex: targetNewZ };
              if (asset.id === neighbor.id) return { ...asset, zIndex: neighborNewZ };
              return asset;
            }),
          };
        }),

      reflowSymbolsToLayout: () =>
        set((state) => {
          let cellIndex = 0;
          return {
            assets: state.assets.map((asset) => {
              if (asset.category !== 'symbol' || isMultiCellSpecialSymbol(asset)) {
                return asset;
              }
              const nextRect = computeSymbolGridBounds(state.layoutPreset, cellIndex);
              cellIndex += 1;
              return {
                ...asset,
                targetBounds: {
                  ...nextRect,
                  label: asset.targetBounds.label || asset.name,
                },
              };
            }),
          };
        }),

      exportProjectJson: () => {
        const s = get();
        return JSON.stringify(
          {
            schema: 'dreamgrid-slots-project',
            version: 2,
            exportedAt: new Date().toISOString(),
            data: {
              projectTitle: s.projectTitle,
              themeDescription: s.themeDescription,
              sceneStyleAnchorUrl: s.sceneStyleAnchorUrl,
              sceneStyleAnchorLocked: s.sceneStyleAnchorLocked,
              iconStyleAnchorUrl: s.iconStyleAnchorUrl,
              iconStyleAnchorLocked: s.iconStyleAnchorLocked,
              hudAssets: s.hudAssets,
              viewMode: s.viewMode,
              stageDisplayMode: s.stageDisplayMode,
              layoutPreset: s.layoutPreset,
              activeHudMasks: s.activeHudMasks,
              showLayoutGuides: s.showLayoutGuides,
              grayscaleCheck: s.grayscaleCheck,
              guideLines: s.guideLines,
              conceptTrace: s.conceptTrace,
              showJpPlaceholder: s.showJpPlaceholder,
              showPhonePreview: s.showPhonePreview,
              assets: s.assets,
              selectedAssetId: s.selectedAssetId,
              selectedVariantId: s.selectedVariantId,
            },
          },
          null,
          2,
        );
      },

      importProjectJson: (rawJson) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawJson);
        } catch {
          throw new Error('JSON 格式解析失败，请确认文件未损坏');
        }
        if (!parsed || typeof parsed !== 'object') {
          throw new Error('无效的 Slots 工程备份文件');
        }
        const root = parsed as Record<string, unknown>;
        const payload = (
          root.data && typeof root.data === 'object' ? root.data : root
        ) as Record<string, unknown>;

        if (!Array.isArray(payload.assets) || payload.assets.length === 0) {
          throw new Error('工程文件中缺少有效的 assets 节点数组');
        }

        const validAssets = payload.assets.filter(
          (item): item is SlotsAssetNode =>
            Boolean(item) &&
            typeof item === 'object' &&
            typeof (item as SlotsAssetNode).id === 'string' &&
            typeof (item as SlotsAssetNode).name === 'string' &&
            typeof (item as SlotsAssetNode).category === 'string' &&
            Boolean((item as SlotsAssetNode).targetBounds) &&
            typeof (item as SlotsAssetNode).targetBounds.width === 'number',
        );

        if (validAssets.length === 0) {
          throw new Error('工程文件资产结构校验失败');
        }

        const normalizedAssets = normalizeAssetsList(validAssets);
        const legacyAnchor =
          typeof payload.styleAnchorUrl === 'string' ? payload.styleAnchorUrl : '';
        const legacyLocked =
          typeof payload.styleAnchorLocked === 'boolean' ? payload.styleAnchorLocked : true;

        const nextViewMode: SlotsViewMode =
          payload.viewMode === 'base' ||
          payload.viewMode === 'free_spin' ||
          payload.viewMode === 'wheel' ||
          payload.viewMode === 'popup'
            ? payload.viewMode
            : 'base';

        const nextPreset: SlotsLayoutPreset =
          payload.layoutPreset === 'left_5x3_with_side' ||
          payload.layoutPreset === 'center_5x3' ||
          payload.layoutPreset === 'fs_6x5_expanded' ||
          payload.layoutPreset === 'fs_split_jp_stash' ||
          payload.layoutPreset === 'wheel_standard'
            ? payload.layoutPreset
            : SLOTS_VIEW_DEFAULT_PRESET[nextViewMode];

        const rawSelectedId =
          typeof payload.selectedAssetId === 'string' ? payload.selectedAssetId : '';
        const selectedNode =
          normalizedAssets.find((a) => a.id === rawSelectedId) || normalizedAssets[0];

        const rawHud =
          payload.hudAssets && typeof payload.hudAssets === 'object'
            ? (payload.hudAssets as Partial<SlotsHudAssets>)
            : {};

        const rawConcept =
          payload.conceptTrace && typeof payload.conceptTrace === 'object'
            ? (payload.conceptTrace as Partial<SlotsConceptTrace>)
            : {};

        set({
          projectTitle:
            typeof payload.projectTitle === 'string' && payload.projectTitle.trim()
              ? payload.projectTitle
              : '导入的 Slots 机台工程',
          themeDescription:
            typeof payload.themeDescription === 'string' ? payload.themeDescription : '',
          sceneStyleAnchorUrl:
            typeof payload.sceneStyleAnchorUrl === 'string'
              ? payload.sceneStyleAnchorUrl
              : legacyAnchor,
          sceneStyleAnchorLocked:
            typeof payload.sceneStyleAnchorLocked === 'boolean'
              ? payload.sceneStyleAnchorLocked
              : legacyLocked,
          iconStyleAnchorUrl:
            typeof payload.iconStyleAnchorUrl === 'string'
              ? payload.iconStyleAnchorUrl
              : legacyAnchor,
          iconStyleAnchorLocked:
            typeof payload.iconStyleAnchorLocked === 'boolean'
              ? payload.iconStyleAnchorLocked
              : legacyLocked,
          hudAssets: {
            ...makeInitialHudAssets(),
            ...(typeof rawHud.topBarUrl === 'string' ? { topBarUrl: rawHud.topBarUrl } : {}),
            ...(typeof rawHud.bottomBarUrl === 'string' ? { bottomBarUrl: rawHud.bottomBarUrl } : {}),
            ...(typeof rawHud.showRealHud === 'boolean' ? { showRealHud: rawHud.showRealHud } : {}),
            ...(typeof rawHud.hudOpacity === 'number'
              ? { hudOpacity: Math.max(0.1, Math.min(1, rawHud.hudOpacity)) }
              : {}),
          },
          viewMode: nextViewMode,
          stageDisplayMode:
            payload.stageDisplayMode === 'symbol_matrix' ? 'symbol_matrix' : 'board',
          layoutPreset: nextPreset,
          activeHudMasks: Array.isArray(payload.activeHudMasks)
            ? (payload.activeHudMasks as SlotsHudMaskKind[])
            : ['ipad'],
          showLayoutGuides:
            typeof payload.showLayoutGuides === 'boolean' ? payload.showLayoutGuides : true,
          grayscaleCheck:
            typeof payload.grayscaleCheck === 'boolean' ? payload.grayscaleCheck : false,
          guideLines: Array.isArray(payload.guideLines)
            ? (payload.guideLines as SlotsGuideLine[]).filter(
                (g) => g && (g.axis === 'x' || g.axis === 'y') && typeof g.pos === 'number',
              )
            : [],
          conceptTrace: {
            ...makeInitialConceptTrace(),
            ...(typeof rawConcept.imageUrl === 'string' ? { imageUrl: rawConcept.imageUrl } : {}),
            ...(typeof rawConcept.visible === 'boolean' ? { visible: rawConcept.visible } : {}),
            ...(typeof rawConcept.opacity === 'number'
              ? { opacity: Math.max(0.05, Math.min(1, rawConcept.opacity)) }
              : {}),
            ...(rawConcept.placement === 'under' || rawConcept.placement === 'over'
              ? { placement: rawConcept.placement }
              : {}),
          },
          showJpPlaceholder:
            typeof payload.showJpPlaceholder === 'boolean' ? payload.showJpPlaceholder : false,
          showPhonePreview:
            typeof payload.showPhonePreview === 'boolean' ? payload.showPhonePreview : false,
          assets: normalizedAssets,
          selectedAssetId: selectedNode?.id || '',
          selectedVariantId:
            typeof payload.selectedVariantId === 'string'
              ? payload.selectedVariantId
              : selectedNode?.variants[0]?.id ?? null,
        });
      },

      resetWorkspace: () => set(makeInitialState()),
    }),
    {
      name: SLOTS_WORKSPACE_STORAGE_KEY,
      version: 1,
      partialize: (state) => ({
        projectTitle: state.projectTitle,
        themeDescription: state.themeDescription,
        sceneStyleAnchorUrl: state.sceneStyleAnchorUrl,
        sceneStyleAnchorLocked: state.sceneStyleAnchorLocked,
        iconStyleAnchorUrl: state.iconStyleAnchorUrl,
        iconStyleAnchorLocked: state.iconStyleAnchorLocked,
        hudAssets: state.hudAssets,
        viewMode: state.viewMode,
        stageDisplayMode: state.stageDisplayMode,
        layoutPreset: state.layoutPreset,
        activeHudMasks: state.activeHudMasks,
        showLayoutGuides: state.showLayoutGuides,
        grayscaleCheck: state.grayscaleCheck,
        guideLines: state.guideLines,
        conceptTrace: state.conceptTrace,
        showJpPlaceholder: state.showJpPlaceholder,
        showPhonePreview: state.showPhonePreview,
        assets: state.assets,
        selectedAssetId: state.selectedAssetId,
        selectedVariantId: state.selectedVariantId,
      }),
      merge: (persistedState, currentState) => {
        const persisted = (persistedState || {}) as Partial<SlotsStoreState> & {
          styleAnchorUrl?: string;
          styleAnchorLocked?: boolean;
        };
        const mergedAssets =
          Array.isArray(persisted.assets) && persisted.assets.length > 0
            ? normalizeAssetsList(persisted.assets)
            : currentState.assets;

        return {
          ...currentState,
          ...persisted,
          sceneStyleAnchorUrl:
            persisted.sceneStyleAnchorUrl ?? persisted.styleAnchorUrl ?? currentState.sceneStyleAnchorUrl,
          sceneStyleAnchorLocked:
            persisted.sceneStyleAnchorLocked ?? persisted.styleAnchorLocked ?? currentState.sceneStyleAnchorLocked,
          iconStyleAnchorUrl:
            persisted.iconStyleAnchorUrl ?? persisted.styleAnchorUrl ?? currentState.iconStyleAnchorUrl,
          iconStyleAnchorLocked:
            persisted.iconStyleAnchorLocked ?? persisted.styleAnchorLocked ?? currentState.iconStyleAnchorLocked,
          hudAssets: {
            ...currentState.hudAssets,
            ...(persisted.hudAssets || {}),
          },
          guideLines: Array.isArray(persisted.guideLines) ? persisted.guideLines : [],
          conceptTrace: {
            ...currentState.conceptTrace,
            ...(persisted.conceptTrace || {}),
          },
          showJpPlaceholder:
            typeof persisted.showJpPlaceholder === 'boolean'
              ? persisted.showJpPlaceholder
              : currentState.showJpPlaceholder,
          showPhonePreview:
            typeof persisted.showPhonePreview === 'boolean'
              ? persisted.showPhonePreview
              : currentState.showPhonePreview,
          assets: mergedAssets,
        };
      },
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        for (const asset of state.assets) {
          if (asset.status === 'generating') {
            state.setAssetStatus(asset.id, 'idle');
          }
        }
      },
    },
  ),
);
