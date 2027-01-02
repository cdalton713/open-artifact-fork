/**
 * Paintings made one at a time, the lowest rank first, those of one rank in
 * the order they came. One that has not begun can still be taken back.
 */

export interface PaintQueue<T> {
  /** Queues a painting under a `key` that is not waiting yet: what `paint` gives, or `undefined` when it was taken back. */
  add(key: string, rank: number, paint: () => Promise<T>): Promise<T | undefined>;
  /** Moves a waiting painting ahead to `rank`, never back. */
  hurry(key: string, rank: number): void;
  /** Takes back a painting that has not begun; `false` when there is none. */
  drop(key: string): boolean;
  /** Takes back everything that has not begun. */
  clear(): void;
}

interface Waiting<T> {
  key: string;
  rank: number;
  paint(): Promise<T>;
  settle(result: Promise<T> | undefined): void;
}

export function createPaintQueue<T>(): PaintQueue<T> {
  const waiting = new Map<string, Waiting<T>>();
  let busy = false;

  const next = (): void => {
    if (busy) return;
    let first: Waiting<T> | undefined;
    for (const entry of waiting.values()) if (first === undefined || entry.rank < first.rank) first = entry;
    if (first === undefined) return;
    waiting.delete(first.key);
    busy = true;
    const work = Promise.resolve().then(first.paint);
    first.settle(work);
    const done = (): void => {
      busy = false;
      next();
    };
    work.then(done, done);
  };

  const drop = (key: string): boolean => {
    const entry = waiting.get(key);
    if (entry === undefined) return false;
    waiting.delete(key);
    entry.settle(undefined);
    return true;
  };

  return {
    add: (key, rank, paint) =>
      new Promise((settle) => {
        waiting.set(key, { key, rank, paint, settle });
        // Asks made together are ranked together.
        queueMicrotask(next);
      }),
    hurry(key, rank) {
      const entry = waiting.get(key);
      if (entry !== undefined && rank < entry.rank) entry.rank = rank;
    },
    drop,
    clear() {
      for (const key of [...waiting.keys()]) drop(key);
    },
  };
}

/** How far the middle of a box is from the middle of the window, px: the rank of what it shows. */
export function distanceFromCenter(box: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, windowSize: { width: number; height: number }): number {
  return Math.hypot(box.left + (box.width - windowSize.width) / 2, box.top + (box.height - windowSize.height) / 2);
}
