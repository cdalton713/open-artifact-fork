/** Washes over stretches of text that no element holds: the browser paints the ranges, under names code.css colours. */

export type Wash = 'drawn-selected' | 'drawn-comment' | 'drawn-comment-active' | 'drawn-comment-light' | 'source-pointed';

const washes = new Map<Wash, Map<object, Range[]>>();

/** Sets the ranges `owner` washes in one way; none takes them off. */
export function setWash(wash: Wash, owner: object, ranges: Range[]): void {
  const owners = washes.get(wash) ?? new Map<object, Range[]>();
  if (!ranges.length && !owners.has(owner)) return;
  if (ranges.length) owners.set(owner, ranges);
  else owners.delete(owner);
  washes.set(wash, owners);
  if (typeof Highlight === 'undefined' || !CSS.highlights) return;
  const all = [...owners.values()].flat();
  if (all.length) CSS.highlights.set(wash, new Highlight(...all));
  else CSS.highlights.delete(wash);
}

/** The ranges of `element`'s text from one place to another, one for each piece of it. */
export function textRanges(element: Element, from: number, to: number): Range[] {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const ranges: Range[] = [];
  for (let at = 0; at < to && walker.nextNode(); ) {
    const text = walker.currentNode as Text;
    const end = at + text.data.length;
    if (end > from) {
      const range = document.createRange();
      range.setStart(text, Math.max(from, at) - at);
      range.setEnd(text, Math.min(to, end) - at);
      ranges.push(range);
    }
    at = end;
  }
  return ranges;
}
