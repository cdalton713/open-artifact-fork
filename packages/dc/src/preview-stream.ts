/** Input to a temporary artboard while a file is arriving. */
export type PreviewInput =
  | { text: string; faces?: string[]; whole?: boolean }
  | { family: string; weight: number | string; bytes: ArrayBuffer };
export type PreviewStatus = 'drawn' | 'incomplete';
export const PREVIEW_CHANNEL = '__dc_draft_port';

interface PreviewClock {
  time(): number;
  schedule(callback: () => void, ms: number): () => void;
}

export interface PreviewFeed {
  write(source: string, whole: boolean): void;
  close(): void;
}

/** Show a replacement at once. Pace appends according to the time between writes and the cost of layout. */
export function previewFeed(clock: PreviewClock, show: (source: string, final: boolean) => boolean): PreviewFeed {
  let canvas = '';
  let target = '';
  let visible = false;
  let cancel: (() => void) | undefined;
  let finish = 0;
  let previous: number | undefined;
  const frame = () => {
    cancel = undefined;
    if (canvas === target) return;
    const now = clock.time();
    const count = Math.ceil((finish - now) / 200);
    if (count > 1 && visible && target.startsWith(canvas)) {
      const advance = Math.ceil((target.length - canvas.length) / count);
      canvas = target.slice(0, canvas.length + advance);
    } else {
      canvas = target;
    }
    visible = show(canvas, canvas === target);
    const work = clock.time() - now;
    cancel = clock.schedule(frame, Math.max(200, work * 4));
  };
  return {
    write(source, whole) {
      const arrival = clock.time();
      const span = arrival - (previous ?? arrival);
      previous = arrival;
      target = source;
      finish = arrival + Math.min(whole ? 600 : 3000, span);
      if (!cancel) frame();
    },
    close() {
      cancel?.();
      cancel = undefined;
      target = canvas = '';
    },
  };
}
