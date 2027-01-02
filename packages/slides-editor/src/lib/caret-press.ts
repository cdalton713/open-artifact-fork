/** Where a press in edited text puts the caret or the selection. */

import { TAP_MAX_MOVE_PX, TAP_MAX_MS } from '@openartifactsai/ui/link-card';

interface Point {
  node: Node;
  offset: number;
}

/** The caret position under a point of the window, inside `el`. */
export function caretPointIn(el: HTMLElement, x: number, y: number): Point | null {
  const doc = el.ownerDocument as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const position = doc.caretPositionFromPoint?.(x, y);
  if (position && el.contains(position.offsetNode)) return { node: position.offsetNode, offset: position.offset };
  const range = doc.caretRangeFromPoint?.(x, y);
  return range && el.contains(range.startContainer) ? { node: range.startContainer, offset: range.startOffset } : null;
}

/** The words of `text` the place between two characters touches, the one after it first. */
export function wordsTouching(text: string, place: number): Array<{ start: number; end: number }> {
  const segments = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text);
  const words = new Map<number, { start: number; end: number }>();
  for (const at of [place, place - 1]) {
    const part = at < 0 ? undefined : segments.containing(at);
    if (part?.isWordLike) words.set(part.index, { start: part.index, end: part.index + part.segment.length });
  }
  return [...words.values()];
}

/** The range of the word drawn under a point, or the caret position there when no word is. */
export function wordRangeAt(el: HTMLElement, x: number, y: number): Range | null {
  const point = caretPointIn(el, x, y);
  if (!point) return null;
  const range = el.ownerDocument.createRange();
  if (point.node.nodeType === Node.TEXT_NODE) {
    for (const { start, end } of wordsTouching(point.node.nodeValue ?? '', point.offset)) {
      range.setStart(point.node, start);
      range.setEnd(point.node, end);
      if (Array.from(range.getClientRects()).some((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)) return range;
    }
  }
  range.setStart(point.node, point.offset);
  range.collapse(true);
  return range;
}

/** Whether a selection holds all of the words; spaces at the ends may be left out. */
export function holdsAll(selected: string, all: string): boolean {
  return selected.trim() === all.trim();
}

/**
 * With all of the text selected, a press puts the caret where it lands, on a
 * link too: the browser would wait to see whether the words are dragged.
 */
export function watchCaretPress(el: HTMLElement, apple: boolean, signal: AbortSignal): void {
  let pointer = '';
  let touch: { id: number; at: number; x: number; y: number } | null = null;
  const place = (x: number, y: number): void => {
    const selection = el.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || !el.contains(selection.anchorNode) || !holdsAll(selection.getRangeAt(0).toString(), el.textContent ?? '')) return;
    const point = caretPointIn(el, x, y);
    if (point) selection.collapse(point.node, point.offset);
  };
  el.addEventListener('pointerdown', (event) => {
    pointer = event.pointerType;
    touch = pointer === 'touch' && event.isPrimary ? { id: event.pointerId, at: event.timeStamp, x: event.clientX, y: event.clientY } : null;
  }, { signal });
  el.addEventListener('pointerup', (event) => {
    const start = touch;
    touch = null;
    if (!start || start.id !== event.pointerId || event.timeStamp - start.at >= TAP_MAX_MS) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) <= TAP_MAX_MOVE_PX) place(event.clientX, event.clientY);
  }, { signal });
  el.addEventListener('mousedown', (event) => {
    if (pointer === 'touch' || event.button !== 0 || event.detail !== 1 || event.shiftKey || (apple && event.ctrlKey)) return;
    place(event.clientX, event.clientY);
  }, { signal });
}

const LINE_HOLDERS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI']);

interface LineTree {
  nodeName: string;
  lastElementChild: LineTree | null;
}

/** The paragraph or item that `el` ends with, or `el` itself. A caret after it, in its parent, is on no line for Enter and Tab. */
export function lastLineOf<T extends LineTree>(el: T): T {
  const last = el.lastElementChild as T | null;
  return last && LINE_HOLDERS.has(last.nodeName) ? lastLineOf(last) : el;
}
