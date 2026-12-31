/** The words a person selected on the page: whether a comment can be made on them, and where they show. */

/** The first line of the text (`x`, `y`, `w`) and where the last line ends (`end`), in the window's pixels. */
export interface SelectedText {
  x: number;
  y: number;
  w: number;
  end: number;
}

/** As in comment mode: what takes no comment, and controls that keep their clicks. */
const NO_COMMENTS = '[data-uncommentable],[data-comment-pass]';

function elementAround(range: Range): Element | null {
  const at = range.commonAncestorContainer;
  return at instanceof Element ? at : at.parentElement;
}

/** The selected range when a comment can be made on it: words of the page itself, not of a field. */
export function wordsRange(typesIn: (el: Element) => boolean): Range | null {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0 || document.designMode === 'on') return null;
  const range = selection.getRangeAt(0);
  const around = elementAround(range);
  const focused = document.activeElement;
  if (!around || around.closest(NO_COMMENTS) || typesIn(around) || (focused && (focused.localName === 'iframe' || typesIn(focused)))) return null;
  return range.toString().trim() === '' ? null : range;
}

/** The text of `range` is what shows at this point: not covered, scrolled out of its box or faded out. */
function showsAt(range: Range, x: number, y: number): boolean {
  const el = document.elementFromPoint(x, y);
  if (!el || el.checkVisibility?.({ opacityProperty: true }) === false) return false;
  return [...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && range.intersectsNode(node));
}

/** The text's boxes that show, top to bottom, without what is to the left or right of the window. */
function shownBoxes(range: Range): DOMRect[] {
  return [...range.getClientRects()].flatMap((box) => {
    const left = Math.max(box.left, 0);
    const cut = new DOMRect(left, box.top, Math.min(box.right, innerWidth) - left, box.height);
    const middle = cut.y + cut.height / 2;
    const inWindow = cut.width > 0 && middle >= 0 && middle < innerHeight;
    return inWindow && [cut.left + 1, cut.right - 1].some((x) => showsAt(range, x, middle)) ? [cut] : [];
  });
}

/** Moves the edges of `box` out until `other` is in it too. */
function grow(box: DOMRect, other: DOMRect): void {
  const { right, bottom } = box;
  box.x = Math.min(box.x, other.x);
  box.y = Math.min(box.y, other.y);
  box.width = Math.max(right, other.right) - box.x;
  box.height = Math.max(bottom, other.bottom) - box.y;
}

export function placeOfWords(range: Range): SelectedText | null {
  const [first, ...others] = shownBoxes(range);
  if (!first) return null;
  const line = DOMRect.fromRect(first);
  let end = first.bottom;
  for (const box of others) {
    end = Math.max(end, box.bottom);
    // Bold or linked words are boxes of their own on the same line.
    if (box.top < first.bottom && box.bottom > first.top) grow(line, box);
  }
  return { x: Math.round(line.x), y: Math.round(line.y), w: Math.round(line.width), end: Math.round(end) };
}

/** What a comment on the selected text is on: the words, the element around them, and a point on their first line. */
export function selectedWords(): { range: Range; el: Element; x: number; y: number } | null {
  const range = wordsRange(() => false);
  const el = range && elementAround(range);
  const box = range && (shownBoxes(range)[0] ?? range.getBoundingClientRect());
  if (!range || !el || !box) return null;
  return { range, el, x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
