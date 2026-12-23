export type CanvasEventActor = {
  kind: "server" | "agent" | "subagent" | "task" | "user";
  id?: string;
  userId?: string;
};

export type CanvasRealtimeEvent = {
  seq: number;
  canvasId: string;
  type: "canvas.ops";
  /** 旧事件没有前置版本，客户端需补拉完整画布。 */
  baseUpdatedAt?: number;
  connectionsChanged?: boolean;
  updatedAt: number;
  nodes: Array<Record<string, unknown>>;
  connections: Array<Record<string, unknown>>;
  removedNodeIds?: string[];
  actor: CanvasEventActor;
};

export type CanvasEventPublishInput = Omit<CanvasRealtimeEvent, "seq">;

export type CanvasEventListener = (event: CanvasRealtimeEvent) => void;

export type CanvasAgentActivityStatus = "running" | "idle";

export type CanvasAgentActivityEvent = {
  type: "canvas.agent_activity";
  canvasId: string;
  conversationId: string;
  status: CanvasAgentActivityStatus;
  summary?: string;
  activeNodeIds?: string[];
  updatedAt: number;
};

export type CanvasAgentActivityInput = Omit<CanvasAgentActivityEvent, "type" | "updatedAt"> & {
  updatedAt?: number;
};

export type CanvasAgentActivityListener = (event: CanvasAgentActivityEvent) => void;

/**
 * 画布实时事件总线抽象接口：
 * 默认使用单机进程内实现，未来多实例水平扩展时可零重写替换为 Redis Pub/Sub Adapter。
 */
export interface CanvasEventBusAdapter {
  publish(input: CanvasEventPublishInput): CanvasRealtimeEvent;
  subscribe(canvasId: string, listener: CanvasEventListener): () => void;
  replaySince(canvasId: string, lastSeq: number): CanvasRealtimeEvent[];
  publishActivity(input: CanvasAgentActivityInput): CanvasAgentActivityEvent;
  subscribeActivity(canvasId: string, listener: CanvasAgentActivityListener): () => void;
  subscriberCount(canvasId?: string): number;
  clear(canvasId?: string): void;
}

export type InMemoryCanvasEventBusOptions = {
  maxBufferPerCanvas?: number;
  maxCachedCanvases?: number;
};

export class InMemoryCanvasEventBus implements CanvasEventBusAdapter {
  private readonly maxBufferPerCanvas: number;
  private readonly maxCachedCanvases: number;
  private seq = 0;
  private readonly buffers = new Map<string, CanvasRealtimeEvent[]>();
  private readonly subscribers = new Map<string, Set<CanvasEventListener>>();
  private readonly activitySubscribers = new Map<string, Set<CanvasAgentActivityListener>>();

  constructor(opts: InMemoryCanvasEventBusOptions = {}) {
    this.maxBufferPerCanvas = Math.max(1, Math.floor(Number(opts.maxBufferPerCanvas) || 200));
    this.maxCachedCanvases = Math.max(1, Math.floor(Number(opts.maxCachedCanvases) || 100));
  }

  private normalizeCanvasId(canvasId: string): string {
    return String(canvasId || "").trim();
  }

  private touchBufferLru(canvasId: string, list: CanvasRealtimeEvent[]): void {
    this.buffers.delete(canvasId);
    this.buffers.set(canvasId, list);
  }

  private evictIdleBuffers(): void {
    if (this.buffers.size <= this.maxCachedCanvases) return;
    for (const key of this.buffers.keys()) {
      if (this.buffers.size <= this.maxCachedCanvases) break;
      const active = this.subscribers.get(key);
      if (active && active.size > 0) continue;
      this.buffers.delete(key);
    }
  }

  publish(input: CanvasEventPublishInput): CanvasRealtimeEvent {
    const canvasId = this.normalizeCanvasId(input.canvasId);
    this.seq += 1;
    const event: CanvasRealtimeEvent = {
      ...input,
      canvasId,
      seq: this.seq,
      nodes: Array.isArray(input.nodes) ? input.nodes : [],
      connections: Array.isArray(input.connections) ? input.connections : [],
    };
    if (canvasId) {
      const existing = this.buffers.get(canvasId) || [];
      existing.push(event);
      if (existing.length > this.maxBufferPerCanvas) {
        existing.splice(0, existing.length - this.maxBufferPerCanvas);
      }
      this.touchBufferLru(canvasId, existing);
      this.evictIdleBuffers();

      const listeners = this.subscribers.get(canvasId);
      if (listeners && listeners.size > 0) {
        for (const listener of [...listeners]) {
          try {
            listener(event);
          } catch (err) {
            console.warn(
              "[canvas-event-bus] listener error",
              err instanceof Error ? err.message : String(err),
            );
          }
        }
      }
    }
    return event;
  }

  subscribe(canvasId: string, listener: CanvasEventListener): () => void {
    const key = this.normalizeCanvasId(canvasId);
    if (!key) return () => {};
    let set = this.subscribers.get(key);
    if (!set) {
      set = new Set<CanvasEventListener>();
      this.subscribers.set(key, set);
    }
    set.add(listener);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const current = this.subscribers.get(key);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.subscribers.delete(key);
        this.evictIdleBuffers();
      }
    };
  }

  publishActivity(input: CanvasAgentActivityInput): CanvasAgentActivityEvent {
    const canvasId = this.normalizeCanvasId(input.canvasId);
    const event: CanvasAgentActivityEvent = {
      type: "canvas.agent_activity",
      canvasId,
      conversationId: String(input.conversationId || "").trim(),
      status: input.status === "idle" ? "idle" : "running",
      ...(input.summary ? { summary: String(input.summary).slice(0, 120) } : {}),
      ...(Array.isArray(input.activeNodeIds) && input.activeNodeIds.length
        ? { activeNodeIds: input.activeNodeIds.map((id) => String(id || "").trim()).filter(Boolean) }
        : {}),
      updatedAt: Number(input.updatedAt) || Date.now(),
    };
    if (canvasId) {
      const listeners = this.activitySubscribers.get(canvasId);
      if (listeners && listeners.size > 0) {
        for (const listener of [...listeners]) {
          try {
            listener(event);
          } catch (err) {
            console.warn(
              "[canvas-event-bus] activity listener error",
              err instanceof Error ? err.message : String(err),
            );
          }
        }
      }
    }
    return event;
  }

  subscribeActivity(canvasId: string, listener: CanvasAgentActivityListener): () => void {
    const key = this.normalizeCanvasId(canvasId);
    if (!key) return () => {};
    let set = this.activitySubscribers.get(key);
    if (!set) {
      set = new Set<CanvasAgentActivityListener>();
      this.activitySubscribers.set(key, set);
    }
    set.add(listener);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const current = this.activitySubscribers.get(key);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.activitySubscribers.delete(key);
      }
    };
  }

  replaySince(canvasId: string, lastSeq: number): CanvasRealtimeEvent[] {
    const key = this.normalizeCanvasId(canvasId);
    if (!key || !Number.isFinite(lastSeq) || lastSeq < 0) return [];
    const list = this.buffers.get(key);
    if (!list || list.length === 0) return [];
    const floor = Math.floor(lastSeq);
    this.touchBufferLru(key, list);
    return list.filter((event) => event.seq > floor);
  }

  subscriberCount(canvasId?: string): number {
    if (canvasId !== undefined) {
      const key = this.normalizeCanvasId(canvasId);
      return this.subscribers.get(key)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.subscribers.values()) {
      total += set.size;
    }
    return total;
  }

  clear(canvasId?: string): void {
    if (canvasId !== undefined) {
      const key = this.normalizeCanvasId(canvasId);
      this.buffers.delete(key);
      this.subscribers.delete(key);
      this.activitySubscribers.delete(key);
      return;
    }
    this.buffers.clear();
    this.subscribers.clear();
    this.activitySubscribers.clear();
  }
}

export function createInMemoryCanvasEventBus(
  opts?: InMemoryCanvasEventBusOptions,
): CanvasEventBusAdapter {
  return new InMemoryCanvasEventBus(opts);
}

export const canvasEventBus: CanvasEventBusAdapter = createInMemoryCanvasEventBus();
