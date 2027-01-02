/** Visible room measured in a frame's layout pixels, before the canvas zoom. */
export function visiblePart(frame: HTMLElement) {
  const { offsetWidth: w, offsetHeight: h } = frame;
  const bounds = frame.getBoundingClientRect();
  const view = frame.ownerDocument.defaultView!;
  const scale = bounds.width / w || 1;
  let x1 = 0, y1 = 0, x2 = view.innerWidth, y2 = view.innerHeight;
  for (let ancestor = frame.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const css = view.getComputedStyle(ancestor);
    const box = ancestor.getBoundingClientRect();
    if (css.overflowX !== 'visible') {
      x1 = Math.max(x1, box.left);
      x2 = Math.min(x2, box.right);
    }
    if (css.overflowY !== 'visible') {
      y1 = Math.max(y1, box.top);
      y2 = Math.min(y2, box.bottom);
    }
  }
  const clip = (px: number, dimension: number) => Math.max(0, Math.min(dimension, px / scale));
  return {
    visible: Math.max(bounds.left, x1) < Math.min(bounds.right, x2) && Math.max(bounds.top, y1) < Math.min(bounds.bottom, y2),
    scale, width: w, height: h,
    inset: [clip(y1 - bounds.top, h), clip(bounds.right - x2, w), clip(bounds.bottom - y2, h), clip(x1 - bounds.left, w)],
  };
}

export interface DrawingGate {
  ready(): Promise<boolean>;
  stable(wait: () => Promise<void>): Promise<void>;
  expired(): boolean;
}

interface PaintView extends EventTarget {
  document: EventTarget & Pick<Document, 'hidden' | 'hasFocus'>;
  performance: Pick<Performance, 'now'>;
  requestAnimationFrame(run: FrameRequestCallback): number;
  cancelAnimationFrame(handle: number): void;
  setTimeout(task: () => void, delay: number): number;
  clearTimeout(handle: number): void;
}

const RUN_MS = 250;
const DELAY_MS = 1000;

/** A background document cannot paint. An unfocused window can, once animation frames keep coming. */
export function exportVisibility(signal: AbortSignal, shellPdf: boolean, view: PaintView = window): DrawingGate {
  const doc = view.document;
  let left = shellPdf ? DELAY_MS : 60_000;
  let warned = false;
  const allowed = () => !doc.hidden && (warned || doc.hasFocus());
  const ready = (): Promise<boolean> => {
    if (signal.aborted || allowed()) return Promise.resolve(false);
    return new Promise(resolve => {
      const start = view.performance.now();
      let visibleSince = doc.hidden ? null : start;
      let elapsed = 0, timer = 0, frame = 0;
      let first = -Infinity, previous = -Infinity;
      const cancel = () => {
        view.clearTimeout(timer);
        view.cancelAnimationFrame(frame);
      };
      const finish = () => {
        cancel();
        signal.removeEventListener('abort', finish);
        doc.removeEventListener('visibilitychange', resume);
        const end = view.performance.now();
        const delayed = end - start >= DELAY_MS;
        if (delayed) left = Math.max(0, left - elapsed - (visibleSince === null ? 0 : end - visibleSince));
        resolve(delayed && !signal.aborted);
      };
      const draw = (now: number) => {
        if (now - previous > RUN_MS) first = now;
        previous = now;
        if (allowed() || (!doc.hidden && now - first >= RUN_MS)) finish();
        else frame = view.requestAnimationFrame(draw);
      };
      const resume = () => {
        cancel();
        const now = view.performance.now();
        if (visibleSince !== null) elapsed += now - visibleSince;
        visibleSince = doc.hidden ? null : now;
        if (doc.hidden) return;
        if (allowed()) return finish();
        previous = -Infinity;
        frame = view.requestAnimationFrame(draw);
        timer = view.setTimeout(() => {
          if (doc.hidden) return resume();
          warned = !doc.hasFocus();
          finish();
        }, Math.max(0, left - elapsed));
      };
      signal.addEventListener('abort', finish);
      doc.addEventListener('visibilitychange', resume);
      resume();
    });
  };
  return {
    ready,
    expired: () => warned,
    async stable(wait) {
      let interrupted = false;
      const changed = () => { interrupted = true; };
      doc.addEventListener('visibilitychange', changed);
      view.addEventListener('blur', changed);
      try {
        await ready();
        while (!signal.aborted) {
          interrupted = false;
          await wait();
          const delayed = await ready();
          if (warned || (!delayed && !interrupted)) return;
        }
      } finally {
        doc.removeEventListener('visibilitychange', changed);
        view.removeEventListener('blur', changed);
      }
    },
  };
}
