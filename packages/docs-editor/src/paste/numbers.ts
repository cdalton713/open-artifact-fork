/**
 * Numbered lists pasted from a page, before they are read. Their numbers are the ones that page drew: from `start`,
 * `value` and `reversed`, or quoted in a style. Where those count, a list starts at its first one, and one whose numbers
 * start again is several. Where they don't (days, house numbers), the items are lines that keep them as words.
 */
import { numberedRuns, numberIn, type PastedInto, readsAsDate } from '@openartifactsai/docs-core';

const NESTED_MAX = 64;
/** Rows and cells without their table, which a parser of whole pages would drop. */
const TABLE_PART = /^\s*(?:<meta[^>]*>\s*)*<(?:t(?:r|d|h|head|body|foot)|caption|col|colgroup)\b/i;
/** What says a list's numbers aren't plainly 1, 2, 3. */
const NUMBERED = 'ol[start], ol[reversed], li[value], [style*="leading-zero"]';
/** What stands for itself in a line, and what a line may be. */
const SHOWN = 'ol, ul, li, pre, table, img, hr';
const LINE = 'li, p, div, h1, h2, h3, h4, h5, h6, blockquote';
const NUMBERINGS: Record<string, string> = {
  decimal: '1',
  'decimal-leading-zero': '01',
  'lower-alpha': 'a',
  'lower-latin': 'a',
  'upper-alpha': 'A',
  'upper-latin': 'A',
  'lower-roman': 'i',
  'upper-roman': 'I',
  disc: '',
  circle: '',
  square: '',
  none: '',
};

interface Item {
  node: Element;
  number: string;
  /** What its first text says. */
  words: string;
  /** What the page drew in front of it, or null when it drew no number. */
  sign: string | null;
}

const isList = (node: Node | null): node is Element => node?.nodeName === 'OL' || node?.nodeName === 'UL';
const opensItem = (list: Element): boolean => list.parentElement?.nodeName === 'LI' && !list.previousElementSibling && !list.previousSibling?.nodeValue?.trim();
const itemsIn = (list: Element): Element[] => [...list.children].filter(child => child.nodeName === 'LI');
const hasBoxes = (list: Element): boolean =>
  list.matches('[data-kind="check"], .contains-task-list') || !!list.querySelector(':scope > li:is(.task-list-item, [role="checkbox"], [aria-checked]), :scope > li > input[type="checkbox"]');

function wholeNumber(attribute: string | null): number | null {
  const value = Number.parseInt(attribute ?? '', 10);
  return Number.isSafeInteger(value) ? value : null;
}

/** How a list or an item is numbered: a numbering (`a`, `I`), `1`, `01`, a sign of its own (`5)`), or `''` for none. */
function numberingOf(element: Element): string | null {
  const style = element instanceof HTMLElement ? element.style.listStyleType : '';
  if (Object.hasOwn(NUMBERINGS, style)) return NUMBERINGS[style]!;
  const own = element.nodeName === 'LI' ? style.replace(/["']/g, '').trim() : '';
  if (/^\d+[.)]$/.test(own)) return own;
  const type = element.getAttribute('type');
  return type && /^[aAiI]$/.test(type) ? type : null;
}

/** The first thing `element` shows: words, or something that stands for itself. */
function firstShown(element: Element): Node | null {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node instanceof Element ? node.matches(SHOWN) : node.nodeValue!.trim()) return node;
  }
  return null;
}

function readItems(list: Element): Item[] {
  const nodes = itemsIn(list);
  const numbering = numberingOf(list);
  const step = list.hasAttribute('reversed') ? -1 : 1;
  let next = wholeNumber(list.getAttribute('start')) ?? (step < 0 ? nodes.length : 1);
  return nodes.map((node, index) => {
    const at = wholeNumber(node.getAttribute('value')) ?? next;
    next = at + step;
    const kind = numberingOf(node) ?? numbering;
    const first = firstShown(node);
    const words = first?.nodeValue ?? '';
    if (kind && /[.)]$/.test(kind)) return { node, number: kind.slice(0, -1), words, sign: kind };
    const drawn = kind === '01' ? String(at).padStart(2, '0') : numberIn(kind, at) || String(at);
    // An item that only holds the list below it shares its number with the next one, and shows none.
    const holder = isList(first) && (/nested/i.test(node.className) || wholeNumber(nodes[index + 1]?.getAttribute('value') ?? null) === at);
    return { node, number: kind === '01' ? drawn : String(at), words, sign: kind === '' || holder ? null : `${drawn}.` };
  });
}

/** An item or a list as a plain box around what it holds. */
function toBox(element: Element): Element {
  const box = element.ownerDocument.createElement('div');
  for (const name of ['style', 'dir']) if (element.hasAttribute(name)) box.setAttribute(name, element.getAttribute(name)!);
  box.append(...element.childNodes);
  element.replaceWith(box);
  return box;
}

/** Out of the lists around it, to stand before them. */
function outOfLists(box: Element): void {
  let around = box;
  while (isList(around.parentElement)) around = around.parentElement;
  if (around !== box) around.before(box);
}

/** Writes an item's sign in front of its words. */
function write({ node, sign }: Item): void {
  if (sign === null) return;
  let place = firstShown(node);
  if (!place) return node.append(sign);
  const gap = place.nodeType === Node.TEXT_NODE ? ' ' : '';
  while (!place.parentElement!.matches(LINE)) place = place.parentElement!;
  while (place.previousSibling?.nodeValue?.trim() === '') place.previousSibling.remove();
  place.parentElement!.insertBefore(node.ownerDocument.createTextNode(sign + gap), place);
}

/** An item holding a list of one, as `- 5. März` is written on a page: the number is the item's own words. */
function unwrapLone(item: Element): void {
  const list = firstShown(item);
  if (!isList(list) || list.nodeName !== 'OL' || list.children.length !== 1 || hasBoxes(list)) return;
  if ((numberingOf(item) ?? (item.parentElement && numberingOf(item.parentElement))) === '') return;
  const [only] = readItems(list);
  if (!only?.sign) return;
  if (only.node.hasAttribute('value') && !/[.)]$/.test(numberingOf(only.node) ?? '')) return;
  if (only.number === '1' && !/^\s*(?:\d|$)/.test(only.words) && !readsAsDate(only.words)) return;
  write(only);
  list.replaceWith(...only.node.childNodes);
}

function readList(list: Element, beside: ReadonlySet<string>, into?: PastedInto): void {
  let items = readItems(list);
  const drawn = items.filter(item => item.sign !== null);
  const [first] = drawn;
  if (!first) return;
  if (drawn.length < items.length && numberedRuns(items)?.length !== 1) {
    // An item that shows no number goes under the one above it.
    let above: Element | null = null;
    for (const { node, sign } of items) {
      if (sign !== null) above = node;
      else if (above) above.append(toBox(node));
      else outOfLists(toBox(node));
    }
    items = drawn;
  }
  const lines = items.length === 1 ? [{ number: items[0]!.number, words: items[0]!.node.textContent }] : items;
  const starts = numberedRuns(lines, into, beside);
  if (!starts) {
    for (const item of items) {
      write(item);
      toBox(item.node);
    }
    outOfLists(toBox(list));
    return;
  }
  list.setAttribute('start', items[0]!.number);
  for (const from of starts.slice(1).reverse()) {
    const next = list.ownerDocument.createElement('ol');
    const { node } = items[from]!;
    while (node.nextSibling) next.append(node.nextSibling);
    next.prepend(node);
    list.after(next);
  }
}

/** The list a paste opens with, which joins the line it lands in. */
function openingList(body: Element): Element | null {
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode() && !walker.currentNode.nodeValue?.trim());
  const list = walker.currentNode.parentElement?.closest('li')?.parentElement;
  return list?.nodeName === 'OL' && !list.parentElement?.closest('li, td, th') ? list : null;
}

export function readNumbers(html: string, into: PastedInto): string {
  if (!/<ol[\s>]/i.test(html) || html.includes('data-pm-slice') || TABLE_PART.test(html)) return html;
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  if (!body.querySelector(NUMBERED) && ![...body.querySelectorAll('ol')].some(opensItem)) return html;
  const depths = new Map<Element, number>();
  for (const list of body.querySelectorAll('ol, ul')) {
    const around = list.parentElement?.closest('ol, ul');
    depths.set(list, 1 + ((around && depths.get(around)) ?? 0));
    if (depths.get(list)! > NESTED_MAX) return html;
    // A list right in a list belongs to the item before it.
    let item: Element | null = null;
    for (const child of [...list.children]) {
      if (item && isList(child)) item.append(child);
      else item = child.nodeName === 'LI' ? child : null;
    }
  }
  for (const item of [...body.querySelectorAll('li')].reverse()) unwrapLone(item);
  const opening = openingList(body);
  const lists = [...body.querySelectorAll('ol')];
  const beside = new Set(lists.flatMap(list => readItems(list).map(item => item.number)));
  for (const list of lists) if (!hasBoxes(list)) readList(list, beside, list === opening ? into : undefined);
  return body.innerHTML;
}
