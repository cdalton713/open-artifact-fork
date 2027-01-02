import { progressPercent } from './options.ts';
import type { ExportState, ExportStep, Progress } from './store.ts';

const LOST = 'motion:export-lost';
const RETAIN_MS = 4 * 60 * 60 * 1000;

export function exportPending(step: ExportStep): boolean {
  return step.kind === 'running' || step.kind === 'warning' || step.kind === 'unsaved' || (step.kind === 'failed' && step.file !== null);
}

export function exportAtRisk(step: ExportStep, background: boolean): boolean {
  if (step.kind === 'running') return step.progress.phase !== 'save';
  if (step.kind === 'unsaved') return background && !step.saving;
  return step.kind === 'warning';
}

export function ringPercent(progress: Progress): number {
  return progress.phase === 'save' ? 100 : progressPercent(progress.done, progress.total);
}

/** Keep the focused button's name stable during each quarter of an export. */
export function spokenProgress(focus: number | null, percent: number | null): number | null {
  if (percent === null || focus === null) return percent;
  return Math.trunc(0.04 * percent) === Math.trunc(0.04 * focus) ? focus : percent;
}

export function lostNotice(storage: Pick<Storage, 'getItem' | 'removeItem'>, now: number): boolean {
  try {
    const saved = storage.getItem(LOST);
    storage.removeItem(LOST);
    const age = saved ? now - Number(saved) : NaN;
    return age >= 0 && age < RETAIN_MS;
  } catch {
    return false;
  }
}

/** Don't report a cancellation or a page kept alive in the back/forward cache as a lost file. */
export function watchInterruptedExport(read: () => ExportState, notify: () => void): () => void {
  let store: Storage;
  try {
    store = window.sessionStorage;
  } catch {
    return () => {};
  }
  const onHide = (event: PageTransitionEvent): void => {
    const { open, step, background } = read();
    if (!open || event.persisted || !exportAtRisk(step, background)) return;
    try {
      store.setItem(LOST, String(Date.now()));
    } catch {
      // The session may be out of storage.
    }
  };
  const consume = (): void => {
    if (lostNotice(store, Date.now())) {
      window.removeEventListener('storage', onOtherPage);
      notify();
    }
  };
  function onOtherPage(event: StorageEvent): void {
    if (event.storageArea === store && event.key === LOST && event.newValue) consume();
  }
  window.addEventListener('pagehide', onHide);
  window.addEventListener('storage', onOtherPage);
  consume();
  return () => {
    window.removeEventListener('pagehide', onHide);
    window.removeEventListener('storage', onOtherPage);
  };
}
