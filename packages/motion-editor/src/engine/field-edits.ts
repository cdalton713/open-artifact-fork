/** Edits still in fields or previews, before they become document writes. */
const writers = new Set<() => void>();
const listeners = new Set<() => void>();
const holds = new Set<symbol>();
export const hasFieldEdits = (): boolean => !!(writers.size || holds.size);
let hadWork = false;
function notify(): void {
  if (hadWork === hasFieldEdits()) return;
  hadWork = !hadWork;
  listeners.forEach((listener) => listener());
}

export function watchFieldEdits(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function registerFieldEdit(write: () => void): () => void {
  writers.add(write);
  notify();
  return () => {
    if (writers.delete(write)) notify();
  };
}

/** Work in progress that cannot be synchronously saved, such as recording speech. */
export function holdEdit(): () => void {
  const key = Symbol();
  holds.add(key);
  notify();
  return () => {
    if (holds.delete(key)) notify();
  };
}

let flushing: 'auto' | 'manual' | null = null;
export const automaticEdit = (): boolean => flushing === 'auto';

export function commitFields(auto = false): void {
  if (flushing) return;
  flushing = auto ? 'auto' : 'manual';
  try {
    for (const write of Array.from(writers)) if (writers.has(write)) write();
  } finally {
    flushing = null;
  }
}
