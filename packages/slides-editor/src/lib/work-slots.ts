/** Work done a few at a time. */

/**
 * Runs jobs `most` at a time, in the order they come. One that takes longer
 * than `patience` ms lets the next start and goes on beside it.
 */
export function workSlots(most: number, patience: number): <T>(job: () => Promise<T>) => Promise<T> {
  const queue: (() => void)[] = [];
  let free = most;
  const pump = (): void => {
    while (free > 0 && queue.length > 0) {
      free -= 1;
      queue.shift()!();
    }
  };
  return (job) =>
    new Promise((resolve, reject) => {
      queue.push(() => {
        let holds = true;
        const giveUp = (): void => {
          if (!holds) return;
          holds = false;
          clearTimeout(timer);
          free += 1;
          pump();
        };
        const timer = setTimeout(giveUp, patience);
        void job().then(resolve, reject).finally(giveUp);
      });
      pump();
    });
}
