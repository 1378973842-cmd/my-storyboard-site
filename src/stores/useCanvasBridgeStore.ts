import { create } from 'zustand';
import type { CanvasSaveState } from '../lib/infiniteCanvas/canvasSaveState';

export type CanvasBridgePatch = {
  saveState?: CanvasSaveState;
  canvasId?: string;
  editorVisible?: boolean;
  selectedNodeIds?: readonly string[];
};

export type CanvasAgentActivityState = {
  canvasId: string;
  conversationId: string;
  status: 'running' | 'idle';
  summary?: string;
  activeNodeIds?: string[];
  updatedAt: number;
};

export type CanvasBridgeState = {
  saveState: CanvasSaveState;
  canvasId: string;
  editorVisible: boolean;
  selectedNodeIds: string[];
  mutationRevision: number;
  agentActivity: CanvasAgentActivityState | null;
  syncCanvasBridge: (patch: CanvasBridgePatch) => void;
  bumpCanvasMutation: () => void;
  setAgentActivity: (activity: CanvasAgentActivityState | null) => void;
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
  saveState: 'clean',
  editorVisible: false,
  selectedNodeIds: [],
  mutationRevision: 0,
  agentActivity: null,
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
      const clearStaleActivity = Boolean(
        state.agentActivity && nextCanvasId && state.agentActivity.canvasId !== nextCanvasId,
      );

      const selectedUnchanged =
        patch.selectedNodeIds === undefined || sameStringArray(state.selectedNodeIds, nextSelectedNodeIds);
      if (
        nextCanvasId === state.canvasId
        && (patch.saveState === undefined || patch.saveState === state.saveState)
        && nextEditorVisible === state.editorVisible
        && selectedUnchanged
        && !clearStaleActivity
      ) {
        return state;
      }

      return {
        canvasId: nextCanvasId,
        saveState: patch.saveState ?? state.saveState,
        editorVisible: nextEditorVisible,
        selectedNodeIds: selectedUnchanged ? state.selectedNodeIds : nextSelectedNodeIds,
        ...(clearStaleActivity ? { agentActivity: null } : {}),
      };
    });
  },
  bumpCanvasMutation: () => {
    set((state) => ({ mutationRevision: state.mutationRevision + 1 }));
  },
  setAgentActivity: (activity) => {
    set({ agentActivity: activity });
  },
  resetCanvasBridge: () => {
    set((state) => {
      if (
        state.canvasId === ''
        && state.saveState === 'clean'
        && state.editorVisible === false
        && state.selectedNodeIds.length === 0
        && state.mutationRevision === 0
        && state.agentActivity === null
      ) {
        return state;
      }
      return {
        canvasId: '',
        saveState: 'clean',
        editorVisible: false,
        selectedNodeIds: [],
        mutationRevision: 0,
        agentActivity: null,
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

export function setCanvasAgentActivity(activity: CanvasAgentActivityState | null): void {
  useCanvasBridgeStore.getState().setAgentActivity(activity);
}

export function resetCanvasBridge(): void {
  useCanvasBridgeStore.getState().resetCanvasBridge();
}
