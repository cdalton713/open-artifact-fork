import type { BoardEntry, Canvas, Rect } from '@openartifactsai/design-core';
import { useDocument } from '../state/document.ts';
import { useView, type Camera } from '../state/view.ts';
import { previewScale } from '../lib/touch.ts';
import { sameSpot, type Position } from '../lib/comment-view.ts';
import { frameOf } from './frames.ts';
import { liveCamera } from './engine.ts';
import { screenFills } from './prototype.ts';

export function previewFile(): string | null {
  const view = useView.getState();
  return view.mode === 'focused' ? view.focused : screenFills(view) ? view.screen!.file : null;
}

export function scrollOf(file: string): Position {
  const win = frameOf(file)?.contentWindow;
  return { x: win?.scrollX ?? 0, y: win?.scrollY ?? 0 };
}

/** The page may be taller or wider than the artboard being used as a window onto it. */
export function pageContent(file: string, board: BoardEntry): Rect {
  const root = frameOf(file)?.contentDocument?.scrollingElement;
  return { x: 0, y: 0, w: Math.max(board.w, root?.scrollWidth ?? 0), h: Math.max(board.h, root?.scrollHeight ?? 0) };
}

export function visibleBoards(canvas: Canvas): Canvas['boards'] {
  const file = previewFile();
  const frame = file && frameOf(file);
  const board = file && canvas.boards[file];
  if (!frame || !board || !frame.offsetWidth || !frame.offsetHeight) return canvas.boards;
  return { [file]: { ...board, w: frame.offsetWidth, h: frame.offsetHeight } };
}

export function commentCamera(): Camera {
  const file = previewFile();
  const frame = file && frameOf(file);
  const board = file && useDocument.getState().canvas.boards[file];
  const surface = frame && frame.closest('[data-comment-view]');
  if (!surface || !frame || !board) return liveCamera();
  const client = surface.getBoundingClientRect();
  const bounds = frame.getBoundingClientRect();
  const zoom = previewScale(bounds.height, frame.offsetHeight);
  return { x: bounds.left - client.left - board.x * zoom, y: bounds.top - client.top - board.y * zoom, zoom };
}

/** A single layout tick per animation frame also updates the highlight and the drawn marks. */
export function followCommentScroll(file: string): () => void {
  const frame = frameOf(file);
  const doc = frame?.contentDocument;
  const win = doc?.defaultView;
  if (!win || !doc || !frame) return () => {};
  let pending = 0;
  let previous = scrollOf(file);
  const schedule = (event: Event) => {
    if (pending) return;
    if (event.target === doc && sameSpot(previous, scrollOf(file))) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      previous = scrollOf(file);
      useView.getState().tick();
    });
  };
  win.addEventListener('scroll', schedule, true);
  win.addEventListener('resize', schedule);
  return () => {
    cancelAnimationFrame(pending);
    win.removeEventListener('scroll', schedule, true);
    win.removeEventListener('resize', schedule);
  };
}
