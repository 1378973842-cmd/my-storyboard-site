import { execFile } from 'node:child_process';
import { resolve as resolvePath } from 'node:path';

export type MediaTaskQueueRunOptions = {
  signal?: AbortSignal;
  maxPending?: number;
};

export type MediaTaskQueue = {
  run<T>(task: () => Promise<T>, options?: MediaTaskQueueRunOptions): Promise<T>;
  snapshot(): { active: number; pending: number; limit: number };
};

type QueueWaiter = {
  grant: () => void;
  cleanup: () => void;
};

/**
 * 进程内异步串行队列。默认只允许 1 个 ffmpeg 抽帧/拼图任务，
 * 避免 1.6 GiB 机器上并发抽帧把 RSS 推过 PM2 800M 重启线。
 */
export function createMediaTaskQueue(concurrency = 1): MediaTaskQueue {
  const limit = Math.max(1, Math.floor(Number(concurrency) || 1));
  let active = 0;
  const waiters: QueueWaiter[] = [];

  const acquire = (options?: MediaTaskQueueRunOptions): Promise<void> => {
    const signal = options?.signal;
    if (signal?.aborted) {
      return Promise.reject(new Error('媒体任务已取消'));
    }
    if (active < limit) {
      active += 1;
      return Promise.resolve();
    }
    if (options?.maxPending !== undefined && waiters.length >= Math.max(0, Math.floor(options.maxPending))) {
      return Promise.reject(Object.assign(new Error('媒体处理队列繁忙，请稍后重试'), { status: 429 }));
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const index = waiters.indexOf(entry);
        if (index >= 0) waiters.splice(index, 1);
        cleanup();
        reject(new Error('媒体任务已取消'));
      };
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort);
      };
      const entry: QueueWaiter = {
        grant: () => {
          cleanup();
          resolve();
        },
        cleanup,
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      waiters.push(entry);
    });
  };

  const release = (): void => {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (!next) return;
    active += 1;
    next.grant();
  };

  return {
    async run<T>(task: () => Promise<T>, options?: MediaTaskQueueRunOptions): Promise<T> {
      await acquire(options);
      try {
        if (options?.signal?.aborted) throw new Error('媒体任务已取消');
        return await task();
      } finally {
        release();
      }
    },
    snapshot() {
      return { active, pending: waiters.length, limit };
    },
  };
}

function configuredConcurrency(): number {
  const raw = Number(process.env.CANVAS_AGENT_FFMPEG_CONCURRENCY);
  return Number.isFinite(raw) && raw >= 1 ? Math.min(2, Math.floor(raw)) : 1;
}

// 转码单独限流。抽帧不排在合成后面，每个任务内部同一时间只起一个子进程。
const queues = {
  inspect: { queue: createMediaTaskQueue(configuredConcurrency()), maxPending: 12 },
  compose: { queue: createMediaTaskQueue(1), maxPending: 4 },
};
type MediaLane = keyof typeof queues;

export function runFfmpegTask<T>(task: () => Promise<T>, options?: { signal?: AbortSignal; lane?: MediaLane }): Promise<T> {
  const { queue, maxPending } = queues[options?.lane || 'inspect'];
  return queue.run(task, { signal: options?.signal, maxPending });
}

export function ffmpegQueueSnapshot(lane: MediaLane = 'inspect') {
  return queues[lane].queue.snapshot();
}

export function mediaDeadline(signal: AbortSignal | undefined, timeoutMs: number) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Abort 时等到进程关闭再归还队列槽，避免 Windows 上清理仍被占用的临时文件。 */
export function runMediaProcess(bin: string, args: string[], timeout: number, signal?: AbortSignal, cwd?: string,
  output: 'stdout' | 'stderr' = 'stdout') {
  return new Promise<string>((resolve, reject) => {
    signal?.throwIfAborted();
    const child = execFile(cwd && /[\\/]/.test(bin) ? resolvePath(bin) : bin, args, {
      cwd,
      timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024, killSignal: 'SIGKILL',
    }, (error, stdout, stderr) => {
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) reject(signal.reason);
      else if (error) reject(error);
      else resolve(output === 'stderr' ? stderr : stdout);
    });
    const abort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', abort, { once: true });
  });
}
