/** Presses in a table cell that miss its words, on a picture or in the room around them. */

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The place inside a box nearest to a point, a pixel clear of the edges so that it lands on a line. */
export function nearestInside(box: Box, x: number, y: number): { x: number; y: number } {
  const within = (from: number, to: number, at: number): number => (at <= from ? from + 1 : at >= to ? to - 1 : at);
  return { x: within(box.left, box.right, x), y: within(box.top, box.bottom, y) };
}

type Place = [node: Node, offset: number];

function caretUnder(words: HTMLElement, x: number, y: number): Place {
  const doc = words.ownerDocument;
  const position = doc.caretPositionFromPoint?.(x, y);
  if (position && words.contains(position.offsetNode)) return [position.offsetNode, position.offset];
  const range = position ? null : doc.caretRangeFromPoint?.(x, y);
  return range && words.contains(range.startContainer) ? [range.startContainer, range.startOffset] : [words, 0];
}

/** Keeps such a press in the text being typed: the caret goes to the nearest place in it, and a drag selects from there. */
export function pressBesideWords(press: MouseEvent, words: HTMLElement | null): void {
  if (!words || words.contains(press.target as Node)) return;
  press.preventDefault();
  if (press.button !== 0) return;
  const doc = words.ownerDocument;
  const caret = (event: MouseEvent): Place => {
    const { x, y } = nearestInside(words.getBoundingClientRect(), event.clientX, event.clientY);
    return caretUnder(words, x, y);
  };
  words.focus({ preventScroll: true });
  const selection = doc.getSelection();
  if (press.shiftKey && selection?.rangeCount) selection.extend(...caret(press));
  else selection?.collapse(...caret(press));
  const drag = new AbortController();
  doc.addEventListener('mouseup', () => drag.abort(), { signal: drag.signal });
  doc.addEventListener('mousemove', (move) => {
    if (move.buttons & 1) selection?.extend(...caret(move));
    else drag.abort();
  }, { signal: drag.signal });
}
