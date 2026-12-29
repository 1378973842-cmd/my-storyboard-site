import { lazy, memo, Suspense, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { TimelineSession } from './timelineEditor';
import { InfiniteCanvasShell } from './InfiniteCanvasShell';
import { CanvasBootSplash } from './CanvasBootSplash';
import { installStudioI18n } from '../../lib/infiniteCanvas/studioI18n';
import {
  captureCanvasOwner,
  disposeInfiniteCanvasEngine,
  consumeQueuedCanvasFavoriteNavigation,
  isInfiniteCanvasEngineMountedOn,
  mountInfiniteCanvasEngine,
  refreshInfiniteCanvasLayout,
  setInfiniteCanvasShellSuspended,
} from '../../lib/infiniteCanvas/canvasEngine.js';
import { CanvasLeftDock } from './CanvasBoardColorPicker';
import { CanvasMaterialLibrary } from './CanvasMaterialLibrary';
import { AgentFloatingPanel } from '../../features/canvas-agent/ui/AgentFloatingPanel';

const TimelineEditorModal = lazy(() => import('./TimelineEditorModal'));

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-canvas-src="${src}"]`);
    if (existing) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.dataset.canvasSrc = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

let scriptsReadyPromise: Promise<void> | null = null;
let scriptsReadyDone = false;
let activeRoot: HTMLDivElement | null = null;
let bootPromise: Promise<void> | null = null;

function ensureCanvasScripts(): Promise<void> {
  if (scriptsReadyDone) return Promise.resolve();
  if (!scriptsReadyPromise) {
    scriptsReadyPromise = (async () => {
      installStudioI18n();
      await Promise.all([
        loadScript('/canvas/i18n-canvas.js'),
        loadScript('/canvas/lucide.js'),
      ]);
      scriptsReadyDone = true;
    })();
  }
  return scriptsReadyPromise;
}

/** 主页悬停「无限画布」时可预热脚本，减少首次进入卡顿 */
export function prefetchInfiniteCanvasAssets(): void {
  void ensureCanvasScripts();
}

async function bootEngineOnRoot(root: HTMLDivElement): Promise<void> {
  if (bootPromise && activeRoot === root) {
    await bootPromise;
    return;
  }
  bootPromise = (async () => {
    await ensureCanvasScripts();
    await mountInfiniteCanvasEngine(root);
    activeRoot = root;
    window.StudioI18n?.apply(root);
  })();
  try {
    await bootPromise;
  } finally {
    bootPromise = null;
  }
}

/** 仅整页刷新（F5 / reload）才播开屏；SPA 从主页进画布、keep-alive 回切都不播 */
function isDocumentReload(): boolean {
  if (typeof performance === 'undefined') return false;
  const nav = performance.getEntriesByType?.('navigation')?.[0] as
    | PerformanceNavigationTiming
    | undefined;
  if (nav?.type === 'reload') return true;
  const legacy = (performance as Performance & { navigation?: { type?: number } }).navigation;
  return legacy?.type === 1;
}

export const InfiniteCanvas = memo(function InfiniteCanvas({
  shellActive = false,
}: {
  shellActive?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [materialLibraryOpen, setMaterialLibraryOpen] = useState(false);
  const [timeline, setTimeline] = useState<TimelineSession | null>(null);
  const [engineReady, setEngineReady] = useState(false);
  /** 仅画布页整页刷新：轻量静态过渡；就绪或超时即揭开 */
  const [bootSplash, setBootSplash] = useState(
    () => Boolean(shellActive) && isDocumentReload(),
  );
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** 避免 boot 回调闭包读到过期的 shellActive=false，把已打开的 canvas 再次挂起 */
  const shellActiveRef = useRef(shellActive);
  shellActiveRef.current = shellActive;

  const dismissBootSplash = useCallback(() => {
    setBootSplash(false);
  }, []);

  const closeTimeline = useCallback(() => setTimeline(null), []);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !shellActive) { closeTimeline(); return; }
    const open = (e: Event) => setTimeline({
      ...(e as CustomEvent<Omit<TimelineSession, 'canvasId'>>).detail, canvasId: captureCanvasOwner().canvasId,
    });
    root.addEventListener('canvas-open-timeline', open);
    return () => root.removeEventListener('canvas-open-timeline', open);
  }, [shellActive, closeTimeline]);

  const applyShellActiveState = useCallback((active: boolean) => {
    const root = rootRef.current;
    if (root) {
      root.dataset.shellActive = active ? '1' : '0';
    }
    setInfiniteCanvasShellSuspended(!active);
    if (active) {
      refreshInfiniteCanvasLayout();
    }
  }, []);

  useLayoutEffect(() => {
    if (!shellActive) {
      setMaterialLibraryOpen(false);
      applyShellActiveState(false);
      return;
    }
    // 延后一帧再显示 gate，与 StudioConvergePiece 首帧 opacity:0 对齐，避免选择面板硬弹
    let cancelled = false;
    const id = requestAnimationFrame(() => {
      if (!cancelled) {
        applyShellActiveState(true);
        void consumeQueuedCanvasFavoriteNavigation();
      }
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(id);
    };
  }, [shellActive, applyShellActiveState]);

  useLayoutEffect(() => {
    return () => {
      setInfiniteCanvasShellSuspended(true);
    };
  }, []);

  useLayoutEffect(() => {
    if (!shellActive) return;

    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;

    const syncLayout = () => {
      if (cancelled) return;
      refreshInfiniteCanvasLayout();
    };

    syncLayout();
    const raf1 = requestAnimationFrame(() => {
      syncLayout();
      requestAnimationFrame(syncLayout);
    });
    const settleTimer = window.setTimeout(syncLayout, 480);

    const board = rootRef.current?.querySelector('#board');
    if (board && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => syncLayout());
      resizeObserver.observe(board);
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
      window.clearTimeout(settleTimer);
      resizeObserver?.disconnect();
    };
  }, [shellActive]);

  // 离开画布台前时收起；进入不重开（避免主页↔画布也播）
  useLayoutEffect(() => {
    if (!shellActive) setBootSplash(false);
  }, [shellActive]);

  const assignRootRef = useCallback((node: HTMLDivElement | null) => {
    rootRef.current = node;
    if (!node) {
      setEngineReady(false);
      if (activeRoot && isInfiniteCanvasEngineMountedOn(activeRoot)) {
        disposeInfiniteCanvasEngine({ preserveEditor: true });
      }
      activeRoot = null;
      return;
    }
    if (activeRoot === node && isInfiniteCanvasEngineMountedOn(node)) {
      node.dataset.shellActive = shellActiveRef.current ? '1' : '0';
      applyShellActiveState(shellActiveRef.current);
      setEngineReady(true);
      return;
    }

    node.dataset.shellActive = shellActiveRef.current ? '1' : '0';

    void bootEngineOnRoot(node)
      .then(() => {
        setError(null);
        setEngineReady(true);
        applyShellActiveState(shellActiveRef.current);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : '画布初始化失败');
        setBootSplash(false);
      });
  }, [applyShellActiveState]);

  if (error) {
    return (
      <div className="infinite-canvas-host flex h-full w-full items-center justify-center bg-[#0e0e0e] text-[#e5e2e1]">
        <p className="max-w-md text-center text-sm text-red-300/90">{error}</p>
      </div>
    );
  }

  return (
    <div className="infinite-canvas-host relative h-full w-full min-h-0 bg-transparent">
      <InfiniteCanvasShell
        rootRef={assignRootRef}
        materialLibraryOpen={materialLibraryOpen}
        onMaterialLibraryOpenChange={setMaterialLibraryOpen}
      />
      <CanvasLeftDock active={shellActive} />
      <CanvasMaterialLibrary
        rootRef={rootRef}
        open={materialLibraryOpen}
        onOpenChange={setMaterialLibraryOpen}
        active={shellActive}
      />
      <AgentFloatingPanel rootRef={rootRef} active={shellActive} />
      {shellActive && timeline && rootRef.current && createPortal(
        <Suspense fallback={null}>
          <TimelineEditorModal session={timeline} onClose={closeTimeline} />
        </Suspense>, rootRef.current,
      )}
      <CanvasBootSplash
        visible={bootSplash && shellActive}
        ready={engineReady}
        onCanDismiss={dismissBootSplash}
      />
    </div>
  );
});
