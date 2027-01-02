/** Still pictures at the two ends of a table cell, beside its words. */

import type { HtmlElement, HtmlNode } from '@openartifactsai/dc/html';
import { splitDeclarations } from './css/properties.ts';
import { runsText, type CellPicture, type TableCell } from './model.ts';

const PICTURE_TAGS = new Set(['img', 'svg', 'x-icon']);
/** Elements of a cell that hold no words, whatever is written inside them. */
const WORDLESS_TAGS = new Set([...PICTURE_TAGS, 'x-shape', 'x-connector', 'x-chart', 'x-embed', 'video', 'hr']);
/** Wrappers a picture may sit in at the end of a cell. */
const WRAPPER_TAGS = new Set(['span', 'b', 'strong', 'i', 'em', 'div', 'p']);

function attribute(el: HtmlElement, name: string): string | undefined {
  const found = el.attrs.find((attr) => attr.name.toLowerCase() === name);
  return found && (found.value ?? '');
}

/** Whether a drawing uses a part it names by id but does not hold: it would lose it once taken out of the page. */
function borrowsParts(markup: string): boolean {
  const held = new Set<string>();
  for (const [, id] of markup.matchAll(/\sid\s*=\s*["']?([^\s"'>]+)/gi)) held.add(id!);
  for (const [, id] of markup.matchAll(/(?:\burl\(|\bhref\s*=)\s*["']?\s*#([^\s"')>]+)/gi)) if (!held.has(id!)) return true;
  return false;
}

function isUnseen(el: HtmlElement): boolean {
  return attribute(el, 'hidden') !== undefined || /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(attribute(el, 'style') ?? '');
}

function isStillPicture(el: HtmlElement, source: string): boolean {
  if (!PICTURE_TAGS.has(el.tag) || isUnseen(el)) return false;
  if (/(?:^|;)\s*position\s*:\s*(?:absolute|fixed)/i.test(attribute(el, 'style') ?? '')) return false;
  if (el.attrs.some((attr) => /^data-(?:href|unloaded|video)/i.test(attr.name))) return false;
  return el.tag !== 'svg' || !borrowsParts(source.slice(el.start, el.end));
}

const isBlank = (node: HtmlNode): boolean => node.type === 'comment' || (node.type === 'text' && !/[^ \t\r\n\f]/.test(node.value));

/** What is left of a cell once the pictures at one end are off it, and those pictures from the outside in. */
function takePictures(nodes: readonly HtmlNode[], fromEnd: boolean, source: string): { left: HtmlNode[]; taken: HtmlElement[] } {
  const queue = fromEnd ? [...nodes].reverse() : [...nodes];
  const taken: HtmlElement[] = [];
  for (; queue.length > 0; queue.shift()) {
    const node = queue[0]!;
    if (isBlank(node)) continue;
    if (node.type !== 'element') break;
    if (isStillPicture(node, source)) {
      taken.push(node);
      continue;
    }
    if (!WRAPPER_TAGS.has(node.tag) || isUnseen(node)) break;
    const inner = takePictures(node.children, fromEnd, source);
    if (inner.taken.length === 0) break;
    taken.push(...inner.taken);
    if (inner.left.length > 0) {
      queue[0] = { ...node, children: inner.left };
      break;
    }
  }
  return { left: fromEnd ? queue.reverse() : queue, taken };
}

export interface CellContent {
  before: HtmlElement[];
  words: HtmlNode[];
  after: HtmlElement[];
}

/** Parts the content of a cell into the pictures before its words, the words, and the pictures after them. */
export function cellContent(cell: HtmlElement, source: string): CellContent {
  const start = takePictures(cell.children, false, source);
  const end = takePictures(start.left, true, source);
  return { before: start.taken, words: end.left, after: end.taken.reverse() };
}

/** How a picture sits in its cell is the cell's, not the picture's. */
export function cellPictureStyle(el: HtmlElement): { style: string; block: boolean } {
  let block = false;
  const kept = new Map<string, string>();
  for (const [name, value] of splitDeclarations(attribute(el, 'style') ?? '')) {
    if (name === 'display') block = value.trim().toLowerCase() === 'block';
    else if (name !== 'vertical-align' && !name.startsWith('flex')) kept.set(name, value);
  }
  for (const side of ['width', 'height']) {
    const px = Number.parseFloat(attribute(el, side) ?? '');
    if (px > 0 && el.tag !== 'svg' && !attribute(el, side)!.includes('%') && !kept.has(side)) kept.set(side, `${px}px`);
  }
  return { style: [...kept].map(([name, value]) => `${name}:${value}`).join(';'), block };
}

/** The words that stand in a cell for something it cannot hold there, and why; undefined for what it reads as words. */
export function cellStandIn(el: HtmlElement, cell: string): { words: string; reason: string } | undefined {
  if (!WORDLESS_TAGS.has(el.tag)) return undefined;
  const rule = `<${el.tag}> inside <${cell}> \u2014 a table cell holds text, with still pictures only before or after it, so it is shown as the text `;
  if (el.tag === 'x-icon') {
    const name = (attribute(el, 'name') ?? '').trim().slice(0, 40);
    const words = name ? `[icon: ${name}]` : '[icon]';
    return { words, reason: `${rule}${words}; write ${name ? 'the' : 'a'} word, or a character such as \u2713, in the cell` };
  }
  const named = el.tag === 'img' ? (attribute(el, 'alt') ?? '').trim().slice(0, 120) : '';
  const kinds: Record<string, string> = { img: 'image', svg: 'drawing', 'x-connector': 'line', hr: 'rule', 'x-shape': `shape: ${(attribute(el, 'kind') ?? '').trim().slice(0, 20) || 'rect'}` };
  const words = `[${named ? `image: ${named}` : kinds[el.tag] ?? el.tag.replace('x-', '')}]`;
  return { words, reason: `${rule}${words}; put it outside the table` };
}

/** Every picture of a cell. */
export function cellPictures(cell: TableCell): CellPicture[] {
  return [...(cell.before ?? []), ...(cell.after ?? [])];
}

/** The words of a cell, or of its pictures when it has none of its own. */
export function wordsOrPictures(cell: TableCell): string {
  const said = (picture: CellPicture): string => (picture.kind === 'icon' ? picture.ariaLabel ?? picture.name : picture.alt ?? '');
  return runsText(cell.runs) || cellPictures(cell).map(said).join(' ').trim();
}

/** `cell` with every picture of it as `change` makes it; the cell itself when none changes. */
export function mapCellPictures(cell: TableCell, change: (picture: CellPicture) => CellPicture): TableCell {
  let next = cell;
  for (const end of ['before', 'after'] as const) {
    const changed = cell[end]?.map(change);
    if (changed?.some((picture, i) => picture !== cell[end]![i])) next = { ...next, [end]: changed };
  }
  return next;
}

/** `cell` without the picture that stands nearest its words at one end. */
export function withoutNearestPicture(cell: TableCell, end: 'before' | 'after'): TableCell {
  const { [end]: beside = [], ...rest } = cell;
  const left = end === 'before' ? beside.slice(0, -1) : beside.slice(1);
  if (left.length) return { ...rest, [end]: left };
  const { stacked: _stacked, ...bare } = rest;
  return cellPictures(rest).length ? rest : bare;
}

/** `cell` without its pictures. */
export function withoutCellPictures(cell: TableCell): TableCell {
  const { before: _before, after: _after, stacked: _stacked, ...rest } = cell;
  return rest;
}
