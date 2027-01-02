import { useDocument } from '../state/document.ts';
import { useView } from '../state/view.ts';
import { boardsReached } from '../lib/selection.ts';
import { steppableArtboards } from '../lib/artboard-steps.ts';

const titleSelector = '[data-board-title]';
const rowSelector = '[data-row-key]';
let mouseFocus: Element | null = null;
const originalFor = new WeakMap<HTMLElement, string>();

/** Undoing a copy should prefer its source over the next title in reading order. */
export function rememberTitleSource(copy: HTMLElement, original: string): void {
  originalFor.set(copy, original);
}

/** A click can leave a title focused after the person has selected something else. */
export function keyboardNode(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const { activeElement } = document;
  return activeElement instanceof HTMLElement && activeElement !== mouseFocus ? activeElement : null;
}

export function selectionBoard(): string | null {
  const files = boardsReached(useView.getState().selection);
  return files.length === 1 ? files[0]! : null;
}

export function focusedBoard(): string | null {
  return keyboardNode()?.closest<HTMLElement>(titleSelector)?.dataset.boardTitle ?? selectionBoard();
}

export function titleOf(file: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-board-title="${CSS.escape(file)}"]`);
}

export function watchCanvasFocus(): () => void {
  let pressed: Element | null = null;
  let pending = 0;
  let origin: HTMLElement | null = null;
  const stop = () => {
    cancelAnimationFrame(pending);
    pressed = null;
  };
  const down = (e: PointerEvent) => {
    stop();
    pressed = e.target instanceof Element ? e.target : null;
    if (document.activeElement?.contains(pressed)) mouseFocus = document.activeElement;
  };
  const focus = () => {
    const node = document.activeElement;
    mouseFocus = node?.contains(pressed) ? node : null;
    if (!node?.closest('[role="menu"], [role="alertdialog"]')) {
      origin = keyboardNode()?.closest<HTMLElement>(titleSelector) ?? null;
    }
  };
  const unsubscribe = useDocument.subscribe((state, prior) => {
    if (state.canvas.boards === prior.canvas.boards) return;
    const active = keyboardNode();
    if (!active || active.closest(rowSelector)) return;
    const from = active.closest<HTMLElement>(titleSelector) ??
      (active.closest('[role="menu"], [role="alertdialog"]') ? origin : null);
    const file = from?.dataset.boardTitle;
    if (!file || !prior.canvas.boards[file] || state.canvas.boards[file]) return;
    const order = steppableArtboards(prior.canvas, useView.getState().page);
    const index = order.indexOf(file);
    if (index < 0) return;
    const targets = [...order.slice(index + 1), ...order.slice(0, index).reverse()];
    const original = from && originalFor.get(from);
    if (original && state.redo.length > prior.redo.length) targets.unshift(original);
    stop();
    pending = requestAnimationFrame(() => {
      const now = document.activeElement;
      if (now && now !== document.body && now !== active && now !== from) return;
      const next = targets.map(titleOf).find(title => title && title.getClientRects().length);
      (next ?? document.querySelector<HTMLElement>('[data-canvas-surface]'))?.focus({ preventScroll: true });
    });
  });
  window.addEventListener('pointerdown', down, true);
  window.addEventListener('pointerup', stop, true);
  window.addEventListener('pointercancel', stop, true);
  window.addEventListener('keydown', stop, true);
  document.addEventListener('focusin', focus, true);
  return () => {
    stop();
    unsubscribe();
    window.removeEventListener('pointerdown', down, true);
    window.removeEventListener('pointerup', stop, true);
    window.removeEventListener('pointercancel', stop, true);
    window.removeEventListener('keydown', stop, true);
    document.removeEventListener('focusin', focus, true);
    mouseFocus = null;
  };
}
