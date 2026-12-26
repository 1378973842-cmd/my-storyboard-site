import type { Response } from "express";
import { readCanvasTask, saveCanvasTask } from "./canvasTaskLedger.js";

export type MediaDb = Parameters<typeof readCanvasTask>[0];

/** One process-wide admission budget across all generation routes, including preflight. */
export class MediaBudget {
  private readonly counts = new Map<string, number>();
  private total = 0;

  constructor(readonly perUser = 8, readonly globalLimit = 48) {}

  available(userId: string) {
    return (this.counts.get(userId) || 0) < this.perUser && this.total < this.globalLimit;
  }

  check(userId: string) {
    if (!userId) throw Object.assign(new Error("请先登录"), { status: 401 });
    if (!this.available(userId)) {
      throw Object.assign(new Error("生成任务已达并发上限，请等在途任务结束后再试"), { status: 429 });
    }
  }

  acquire(userId: string) {
    this.check(userId);
    this.total++;
    this.counts.set(userId, (this.counts.get(userId) || 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.total--;
      const left = this.counts.get(userId)! - 1;
      if (left) this.counts.set(userId, left);
      else this.counts.delete(userId);
    };
  }
}

export const mediaBudget = new MediaBudget();

/** Reserve before the first await. On success the task owns the lease until settlement. */
export function admitMedia(userId: string | undefined, res: Response) {
  try {
    const release = mediaBudget.acquire(userId || "");
    let assigned = false;
    return {
      userId: userId!,
      bind() { assigned = true; return release; },
      close() { if (!assigned) release(); },
    };
  } catch (error) {
    res.status((error as {status: number}).status).json({ error: (error as Error).message });
    return null;
  }
}

type Ticket = NonNullable<ReturnType<typeof admitMedia>>;
type Entry<T> = { task: T; started: number; touched: number; release?: () => void; polled: boolean };

/** Terminal entries are a bounded read cache. Active workers are never evicted.
 * Query-only jobs can relinquish an idle slot because SQLite keeps their ownership receipt. */
export class MediaTaskRegistry<T extends {userId: string}> {
  private readonly entries = new Map<string, Entry<T>>();
  constructor(
    readonly kind: string,
    private readonly project: (task: T) => T = task => task,
    private readonly terminalLimit = 64,
    private readonly ttlMs = 15 * 60_000,
  ) {
    setInterval(() => this.sweep(), 60_000).unref();
  }

  sweep(now = Date.now()) {
    let cached = 0;
    for (const [id, entry] of this.entries) {
      if (entry.release) {
        if (entry.polled && now - entry.touched >= 30 * 60_000) {
          entry.release();
          this.entries.delete(id);
        }
      } else if (now - entry.touched >= this.ttlMs) this.entries.delete(id);
      else cached++;
    }
    if (cached <= this.terminalLimit) return;
    for (const [id, entry] of this.entries) {
      if (entry.release) continue;
      this.entries.delete(id);
      if (--cached <= this.terminalLimit) break;
    }
  }

  has(id: string) { return this.entries.has(id); }
  get(id: string) { return this.entries.get(id)?.task; }

  // Only workers that have stopped polling and durably recorded the upstream ID may go idle.
  setWaiting(id: string, waiting: boolean) {
    const entry = this.entries.get(id);
    if (entry?.release) {
      entry.polled = waiting;
      entry.touched = Date.now();
    }
  }

  // The canvas image/video bridges already reserve in SQLite before synchronously adopting a task.
  start(id: string, task: T, ticket?: Ticket, pollDb?: MediaDb) {
    if (this.has(id)) throw Object.assign(new Error("任务已登记"), { status: 409 });
    const now = Date.now();
    const entry = { task, started: now, touched: now, polled: !!pollDb,
      release: ticket ? ticket.bind() : mediaBudget.acquire(task.userId) };
    this.entries.set(id, entry);
    if (pollDb && !this.write(pollDb, id, entry, "running")) entry.polled = false;
  }

  private write(db: MediaDb, id: string, entry: Entry<T>, status: "running" | "succeeded" | "failed") {
    if (!db) return;
    try {
      saveCanvasTask(db, {
        id: this.kind + ":" + id, taskType: this.kind, userId: entry.task.userId,
        canvasId: "", nodeId: "", status, createdAt: entry.started, updatedAt: entry.touched,
        payload: {}, result: this.project(entry.task), error: "",
      });
      return true;
    } catch {
      // A cache write failure must not cause a second upstream submission.
      console.error("[media-task] 无法持久化任务回执", this.kind);
    }
  }

  finish(id: string, db?: MediaDb, failed = false) {
    const entry = this.entries.get(id);
    if (!entry?.release) return;
    entry.release();
    entry.release = undefined;
    entry.touched = Date.now();
    this.write(db, id, entry, failed ? "failed" : "succeeded");
    this.entries.delete(id);
    this.entries.set(id, entry); // FIFO by settlement, never by submission
    this.sweep();
  }

  owned(db: MediaDb, id: string, userId?: string): T | undefined {
    if (!userId || !id) return;
    const entry = this.entries.get(id);
    if (entry) {
      if (entry.task.userId !== userId) return;
      if (entry.release) entry.touched = Date.now();
      return entry.task;
    }
    const row = readCanvasTask<T>(db, this.kind + ":" + id, userId);
    if (row?.taskType !== this.kind || row.result?.userId !== userId) return;
    if (row.status === "running") {
      const now = Date.now();
      this.entries.set(id, { task: row.result, started: row.createdAt, touched: now, polled: true,
        release: mediaBudget.acquire(userId) });
    }
    return row.result;
  }
}
