/** A part of the page a person draws a box around: the element it is of, and what of it the box holds, in words. */

import { area, childrenOf, insideClips, isSeen, shared, type Box } from './boxes.ts';

/** A box as shares of its element's width and height: left, top, right, bottom. */
export type Shares = [number, number, number, number];

/** The smallest box taken for an area, on each side. */
export const SMALLEST_AREA = 12;
/** How much of the drawn box an element must cover to be what it is of, and, once on the way in, to go one deeper. */
const COVERS = 0.85;
const NEARLY_COVERS = 0.7;
/** Elements looked at in one description. */
const MOST_PARTS = 4096;

type BoxOf = (el: Element) => Box;

const takesComments = (el: Element): boolean => isSeen(el) && !el.closest('[data-uncommentable],[data-comment-pass]');

/**
 * The element a drawn box is of: the innermost that holds the box as the only one among its siblings. It is looked for
 * from the outermost element under the box's middle that covers it, which may stand out of a page shorter than itself.
 */
export function elementOfArea(drawn: Box, boxOf: BoxOf): Element | null {
  const size = area(drawn);
  if (!size) return null;
  const covers = (el: Element, share: number): boolean => area(shared(boxOf(el), drawn)) >= size * share;
  const root = document.documentElement;
  const outward: Element[] = [];
  for (let el = document.elementFromPoint(drawn.left + drawn.width / 2, drawn.top + drawn.height / 2); el && el !== root && el !== document.body; el = el.parentElement) outward.push(el);
  let found = outward.reverse().find((el) => takesComments(el) && covers(el, COVERS)) ?? (covers(root, COVERS) ? root : null);
  let nearly = true;
  while (found) {
    const inner = childrenOf(found).filter(takesComments);
    let holding = inner.filter((el) => covers(el, COVERS));
    if (holding.length !== 1 && nearly) {
      holding = inner.filter((el) => covers(el, NEARLY_COVERS));
      if (holding.length === 1) nearly = false;
    }
    if (holding.length !== 1) break;
    found = holding[0]!;
  }
  return found;
}

const share = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;

/** The part of an element a drawn box covers, as shares of the element's box; null when it covers none. */
export function sharesOf(drawn: Box, el: Element, boxOf: BoxOf): Shares | null {
  const whole = boxOf(el);
  const seen = insideClips(drawn, el);
  const width = Math.max(1, whole.width);
  const height = Math.max(1, whole.height);
  const out: Shares = [
    share((seen.left - whole.left) / width),
    share((seen.top - whole.top) / height),
    share((seen.left + seen.width - whole.left) / width),
    share((seen.top + seen.height - whole.top) / height),
  ];
  return out[2] > out[0] && out[3] > out[1] ? out : null;
}

export function readShares(value: unknown): Shares | null {
  if (!Array.isArray(value) || value.length !== 4 || !value.every((v) => typeof v === 'number' && v >= 0 && v <= 1)) return null;
  const [left, top, right, bottom] = value as Shares;
  return right > left && bottom > top ? [left, top, right, bottom] : null;
}

/** Where the shares of an element are in the window now. */
export function boxOfShares([left, top, right, bottom]: Shares, whole: Box): Box {
  return { left: whole.left + left * whole.width, top: whole.top + top * whole.height, width: (right - left) * whole.width, height: (bottom - top) * whole.height };
}

/** At least half of the element is in the drawn box. */
const isHeld = (el: Element, drawn: Box, boxOf: BoxOf): boolean => {
  const box = boxOf(el);
  return area(box) > 0 && area(shared(box, drawn)) >= area(box) / 2;
};

/** The children of an element that a drawn box holds. */
export const heldChildren = (el: Element, drawn: Box, boxOf: BoxOf): Element[] => childrenOf(el).filter((child) => takesComments(child) && isHeld(child, drawn, boxOf));

/** Numbers in order as a person says them: `1 to 3, 5`. */
export function inRuns(numbers: number[]): string {
  const runs: [number, number][] = [];
  for (const n of numbers) {
    const last = runs[runs.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  }
  return runs.map(([from, to]) => (from === to ? String(from) : `${from} to ${to}`)).join(', ');
}

const ownWords = (el: Element): boolean => Array.from(el.childNodes).some((node) => node.nodeType === 3 && /[\p{L}\p{N}]/u.test(node.nodeValue ?? ''));

/** A wrapper round a single element stands for that element. */
function unwrapped(el: Element): Element {
  let at = el;
  while (!at.matches('table,tbody,ul,ol') && at.children.length === 1 && !ownWords(at)) at = childrenOf(at)[0]!;
  return at;
}

const isList = (el: Element, items: Element[]): boolean =>
  el.matches('ul,ol') || (items.length > 2 && !ownWords(el) && items[0]!.className !== '' && items.every((item) => item.className === items[0]!.className));

/** What of a table's rows and cells is held; null when all is, or it is no set of whole rows or columns. */
function partOfTable(table: Element, drawn: Box, boxOf: BoxOf): string | null {
  const rows = Array.from(table.querySelectorAll(':scope > tr, :scope > * > tr')).map((row, i) => {
    const cells = childrenOf(row);
    return {
      cells,
      held: cells.flatMap((cell, at) => (isHeld(cell, drawn, boxOf) ? [at + 1] : [])),
      kind: row.closest('thead') || (i === 0 && !cells.some((cell) => cell.matches('td'))) ? 'head' : row.closest('tfoot') ? 'foot' : 'body',
    };
  });
  const taken = rows.filter((row) => row.held.length);
  const first = taken[0];
  if (!first) return null;
  const someCells = first.held.length < first.cells.length;
  if (taken.some((row) => (row.held.length < row.cells.length) !== someCells || (someCells && String(row.held) !== String(first.held)))) return null;
  if (!someCells && taken.length === rows.length) return null;
  const body = rows.filter((row) => row.kind === 'body');
  const bodyRows = inRuns(body.flatMap((row, i) => (row.held.length ? [i + 1] : [])));
  const caption = table.querySelector(':scope > caption');
  return [
    caption && isHeld(caption, drawn, boxOf) ? 'caption' : '',
    taken.some((row) => row.kind === 'head') ? 'heading row' : '',
    bodyRows ? `body row ${bodyRows} of ${body.length}` : '',
    taken.some((row) => row.kind === 'foot') ? 'foot row' : '',
    someCells ? `only cell ${inRuns(first.held)} of ${first.cells.length} in each row` : '',
  ].filter(Boolean).join(', ');
}

function partOf(whole: Element, drawn: Box, boxOf: BoxOf): string | null {
  const el = unwrapped(whole);
  if (el.matches('table,thead,tbody')) return partOfTable(el, drawn, boxOf);
  const items = childrenOf(el).filter((item) => area(boxOf(item)) > 0);
  if (!isList(el, items)) return null;
  const held = items.flatMap((item, i) => (isHeld(item, drawn, boxOf) ? [i + 1] : []));
  return held.length && held.length < items.length ? `item ${inRuns(held)} of ${items.length}` : null;
}

/**
 * Which part of its element a drawn box holds, for someone who does not see it: `only heading row, body row 1 to 3 of
 * 8`, `only item 2 of 6`, `its child elements 1, 2; in its child element 3 only item 1 of 4`. Empty when it holds all of
 * the element, or a part that has no such name.
 */
export function areaInWords(el: Element, drawn: Box, boxOf: BoxOf): string {
  if (el.getElementsByTagName('*').length > MOST_PARTS) return '';
  const own = partOf(el, drawn, boxOf);
  if (own) return `only ${own}`;
  const inner = unwrapped(el);
  if (ownWords(inner) || inner.matches('table,thead,tbody')) return '';
  const children = childrenOf(inner);
  const parts = children.map((child) => (area(shared(boxOf(child), drawn)) ? partOf(child, drawn, boxOf) : null));
  const whole = children.flatMap((child, i) => (!parts[i] && isHeld(child, drawn, boxOf) ? [i + 1] : []));
  const shown = children.filter((child) => area(boxOf(child)) > 0).length;
  if (!parts.some(Boolean) && (!whole.length || whole.length === shown)) return '';
  return [whole.length ? `its child element${whole.length > 1 ? 's' : ''} ${inRuns(whole)}` : '', ...parts.flatMap((part, i) => (part ? [`in its child element ${i + 1} only ${part}`] : []))].filter(Boolean).join('; ');
}
