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
      return Promise.reject(new Error('媒体处理队列繁忙，请稍后重试'));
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
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
}

const ffmpegQueue = createMediaTaskQueue(configuredConcurrency());

export function runFfmpegTask<T>(task: () => Promise<T>, options?: MediaTaskQueueRunOptions): Promise<T> {
  return ffmpegQueue.run(task, { ...options, maxPending: options?.maxPending ?? 12 });
}

export function ffmpegQueueSnapshot(): { active: number; pending: number; limit: number } {
  return ffmpegQueue.snapshot();
}
