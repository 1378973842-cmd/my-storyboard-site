import { create } from 'zustand';

export type CanvasBridgePatch = {
  canvasId?: string;
  editorVisible?: boolean;
  selectedNodeIds?: readonly string[];
};

export type CanvasBridgeState = {
  canvasId: string;
  editorVisible: boolean;
  selectedNodeIds: string[];
  mutationRevision: number;
  syncCanvasBridge: (patch: CanvasBridgePatch) => void;
  bumpCanvasMutation: () => void;
  resetCanvasBridge: () => void;
};

function normalizeSelectedIds(ids: readonly string[] | undefined): string[] {
  if (!Array.isArray(ids) || !ids.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = String(raw || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export const useCanvasBridgeStore = create<CanvasBridgeState>((set) => ({
  canvasId: '',
  editorVisible: false,
  selectedNodeIds: [],
  mutationRevision: 0,
  syncCanvasBridge: (patch) => {
    set((state) => {
      const nextCanvasId =
        patch.canvasId !== undefined ? String(patch.canvasId ?? '').trim() : state.canvasId;
      const nextEditorVisible =
        patch.editorVisible !== undefined ? Boolean(patch.editorVisible) : state.editorVisible;
      const nextSelectedNodeIds =
        patch.selectedNodeIds !== undefined
          ? normalizeSelectedIds(patch.selectedNodeIds)
          : state.selectedNodeIds;

      const selectedUnchanged =
        patch.selectedNodeIds === undefined || sameStringArray(state.selectedNodeIds, nextSelectedNodeIds);
      if (
        nextCanvasId === state.canvasId
        && nextEditorVisible === state.editorVisible
        && selectedUnchanged
      ) {
        return state;
      }

      return {
        canvasId: nextCanvasId,
        editorVisible: nextEditorVisible,
        selectedNodeIds: selectedUnchanged ? state.selectedNodeIds : nextSelectedNodeIds,
      };
    });
  },
  bumpCanvasMutation: () => {
    set((state) => ({ mutationRevision: state.mutationRevision + 1 }));
  },
  resetCanvasBridge: () => {
    set((state) => {
      if (
        state.canvasId === ''
        && state.editorVisible === false
        && state.selectedNodeIds.length === 0
        && state.mutationRevision === 0
      ) {
        return state;
      }
      return {
        canvasId: '',
        editorVisible: false,
        selectedNodeIds: [],
        mutationRevision: 0,
      };
    });
  },
}));

export function syncCanvasBridge(patch: CanvasBridgePatch): void {
  useCanvasBridgeStore.getState().syncCanvasBridge(patch);
}

export function bumpCanvasMutation(): void {
  useCanvasBridgeStore.getState().bumpCanvasMutation();
}

export function resetCanvasBridge(): void {
  useCanvasBridgeStore.getState().resetCanvasBridge();
}
