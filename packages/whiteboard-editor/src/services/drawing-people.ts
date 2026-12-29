/**
 * Bake illustrations into agent drawings in small jobs between frames.
 * View-only pages and exports use the same deterministic render without
 * saving. A pending job has no authority to restore a deleted or edited
 * image, or to move a layer back under a collaborator's pointer.
 */
import {
  boardFitsStorage,
  decodeSvgDataUrl,
  drawPeople,
  isElementLocked,
  isSvgImageSource,
  normalizeImageSource,
  svgToBase64DataUrl,
  withPageContent,
  type BoardElement,
  type ImageElement,
} from '@openartifactsai/whiteboard-core';
import { inFrameCapture } from '../lib/wet-strokes.ts';
import { pointerHeldRecently } from '../lib/held-pointers.ts';
import { useAgent } from './agent.ts';
import { layerEditBlocked } from './drawing-layers.ts';
import { useBoardRecovery } from './load-recovery.ts';
import { useBoard } from '../state/board.ts';
import { canEditBoard, editContent } from './actions.ts';

function writable(item: BoardElement): item is ImageElement {
  return item.type === 'image' && item.by === 'agent' && !item.sketch && !isElementLocked(item) && isSvgImageSource(item.src);
}

export function startPeople(): () => void {
  // Keep recent attempt times per source. A null entry is finished.
  let jobs = new Map<string, number[] | null>();
  const busy = (): boolean => {
    const { status, pending, refusal, board } = useBoard.getState();
    return status !== 'ready' || !!pending || !!refusal || layerEditBlocked() !== undefined ||
      useBoardRecovery.getState().paused || useAgent.getState().busy || pointerHeldRecently() ||
      (typeof document !== 'undefined' && document.hidden) ||
      !!board.content.claimed?.some(claim => claim.ids !== undefined || claim.x !== undefined);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  function schedule(delay = 24): void {
    if (closed || timer || !canEditBoard() || useBoard.getState().status !== 'ready') return;
    if (inFrameCapture()) return;
    timer = setTimeout(work, delay);
  }

  function work(): void {
    timer = undefined;
    if (closed || !canEditBoard() || inFrameCapture()) return;
    const { page, board } = useBoard.getState();
    const current = new Map<string, number[] | null>();
    for (const item of board.content.elements) {
      if (!writable(item)) continue;
      const previous = jobs.get(item.src);
      current.set(item.src, previous === undefined ? [] : previous);
    }
    jobs = current;
    let retry = Infinity;
    for (const [source, recent] of jobs) {
      if (recent === null) continue;
      const svg = decodeSvgDataUrl(source);
      if (!svg?.includes('data-person')) {
        jobs.set(source, null);
        continue;
      }
      if (busy()) return schedule(400);
      const now = Date.now();
      const tries = recent.filter(time => now - time < 60_000);
      if (tries.length >= 6) {
        retry = Math.min(retry, tries[0] + 60_000 - now);
        continue;
      }
      jobs.set(source, null);
      const resolved = drawPeople(svg);
      if (resolved === svg) continue;
      const src = normalizeImageSource(svgToBase64DataUrl(resolved));
      if (!src) continue;
      if (canEditBoard() && !busy()) {
        const applied = editContent((content) => {
          const now = useBoard.getState();
          if (closed || now.page !== page) return content;
          let found = false;
          const elements = content.elements.map((item) => {
            if (!writable(item) || item.src !== source) return item;
            found = true;
            return { ...item, src };
          });
          if (!found) return content;
          const next = { ...content, elements };
          const whole = { ...now.whole, content: withPageContent(now.whole.content, page, content, next) };
          return boardFitsStorage(whole) ? next : content;
        }, { history: false });
        if (applied) return schedule();
      }
      jobs.set(source, [...tries, now]);
      return schedule(400);
    }
    if (Number.isFinite(retry)) schedule(Math.max(400, retry));
  }

  const stop = useBoard.subscribe((now, last) => {
    if (now.board !== last.board || now.status !== last.status) schedule();
  });
  schedule();
  return () => {
    closed = true;
    stop();
    clearTimeout(timer);
    jobs.clear();
  };
}
