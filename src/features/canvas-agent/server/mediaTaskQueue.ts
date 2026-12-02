export type MediaTaskQueue = {
  run<T>(task: () => Promise<T>): Promise<T>;
  snapshot(): { active: number; pending: number; limit: number };
};

/**
 * 进程内异步串行队列。默认只允许 1 个 ffmpeg 抽帧/拼图任务，
 * 避免 1.6 GiB 机器上并发抽帧把 RSS 推过 PM2 800M 重启线。
 */
export function createMediaTaskQueue(concurrency = 1): MediaTaskQueue {
  const limit = Math.max(1, Math.floor(Number(concurrency) || 1));
  let active = 0;
  const waiters: Array<() => void> = [];

  const acquire = (): Promise<void> => {
    if (active < limit) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      waiters.push(resolve);
    });
  };

  const release = (): void => {
    active = Math.max(0, active - 1);
    const next = waiters.shift();
    if (!next) return;
    active += 1;
    next();
  };

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      await acquire();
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

export function runFfmpegTask<T>(task: () => Promise<T>): Promise<T> {
  return ffmpegQueue.run(task);
}

export function ffmpegQueueSnapshot(): { active: number; pending: number; limit: number } {
  return ffmpegQueue.snapshot();
}
