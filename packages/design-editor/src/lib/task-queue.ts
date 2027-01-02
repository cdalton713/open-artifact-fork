/** Runs at most `limit` tasks at once; one that takes longer than `yieldAfter` stops counting. */

export interface Timers {
  set(run: () => void, ms: number): unknown;
  clear(timer: unknown): void;
}

const browserTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

export function createTaskQueue(limit: number, yieldAfter: number, timers: Timers = browserTimers): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];

  const next = (): void => {
    while (running < limit && waiting.length) waiting.shift()!();
  };

  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      waiting.push(() => {
        running++;
        let held = true;
        const release = (): void => {
          if (!held) return;
          held = false;
          running--;
          next();
        };
        const timer = timers.set(release, yieldAfter);
        void Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .finally(() => {
            timers.clear(timer);
            release();
          });
      });
      next();
    });
}
