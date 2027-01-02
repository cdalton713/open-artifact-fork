/** List markers: the styles a list can take, the text each number is drawn with, and how lines and mixed lists count. */

import type { LineLook } from './line-looks.ts';
import type { ListItem, ListNode, SlideNode, StyleMap } from './model.ts';

type ListKind = ListNode['tag'];

function letters(n: number): string {
  let out = '';
  for (let rest = n; rest > 0; rest = Math.floor((rest - 1) / 26)) out = String.fromCharCode(97 + ((rest - 1) % 26)) + out;
  return out || String(n);
}

function roman(n: number): string {
  if (n < 1 || n > 3999) return String(n);
  const signs = 'ivxlcdm';
  return [...String(n)].map((digit, i, digits) => {
    const at = (digits.length - 1 - i) * 2;
    const one = signs[at]!;
    const value = Number(digit);
    if (value === 4 || value === 9) return one + signs[at + (value === 4 ? 1 : 2)];
    return (value >= 5 ? signs[at + 1] : '') + one.repeat(value % 5);
  }).join('');
}

function disc(n: number, first: number, second: number): string {
  if (n < 1 || n > 20) return String(n);
  return String.fromCodePoint(n <= 10 ? first + n - 1 : second + n - 11);
}

/** The counters that also come with a closing parenthesis (`-paren`) or in parentheses (`-parens`). */
const COUNTERS: Record<string, (n: number) => string> = {
  decimal: String,
  'lower-alpha': letters,
  'upper-alpha': (n) => letters(n).toUpperCase(),
  'lower-roman': roman,
  'upper-roman': (n) => roman(n).toUpperCase(),
};
const ENCLOSED: Record<string, (n: number) => string> = {
  'circled-decimal': (n) => disc(n, 0x2460, 0x246a),
  'filled-circled-decimal': (n) => disc(n, 0x2776, 0x24eb),
};

export interface NumberMarker {
  counter: string;
  before: string;
  after: string;
  /** The number as this marker counts it, without the signs around it. */
  count: (n: number) => string;
}

const NUMBER_MARKERS = new Map<string, NumberMarker>([
  ...Object.entries(COUNTERS).flatMap(([counter, count]): Array<[string, NumberMarker]> => [
    [counter, { counter, count, before: '', after: '.' }],
    [`${counter}-paren`, { counter, count, before: '', after: ')' }],
    [`${counter}-parens`, { counter, count, before: '(', after: ')' }],
  ]),
  ['decimal-plain', { counter: 'decimal', count: String, before: '', after: '' }],
  ...Object.entries(ENCLOSED).map(([counter, count]): [string, NumberMarker] => [counter, { counter, count, before: '', after: '' }]),
]);

const BULLET_GLYPHS: Record<string, string> = { disc: '\u2022', circle: '\u25e6', square: '\u25aa' };

/** Every `list-style-type` keyword. */
export const LIST_MARKERS: readonly string[] = ['none', ...Object.keys(BULLET_GLYPHS), ...NUMBER_MARKERS.keys()];

/** The text inside a quoted marker, in either kind of quotation mark. */
function quotedText(value: string): string | undefined {
  const quote = value[0];
  return value.length > 1 && (quote === '"' || quote === "'") && value.endsWith(quote) ? value.slice(1, -1) : undefined;
}

/** A line's marker as it is kept: a known keyword, or up to eight plain characters in double quotation marks. */
export function cleanMarker(value: string): string | undefined {
  if (LIST_MARKERS.includes(value)) return value;
  const text = quotedText(value);
  return text && [...text].length <= 8 && !/["'\\;|<>\n]/.test(text) ? `"${text}"` : undefined;
}

/** How a marker numbers its items; undefined for one that draws the same sign on every item. */
export function numberMarker(type: string): NumberMarker | undefined {
  return NUMBER_MARKERS.get(type);
}

export function isBulletMarker(type: string): boolean {
  return Object.hasOwn(BULLET_GLYPHS, type);
}

/** What a marker draws on its item `n`: `iii.`, `\u2022`, the text of a quoted marker; empty for `none` and for a style it does not know. */
export function markerText(type: string, n: number): string {
  const numbered = NUMBER_MARKERS.get(type);
  if (numbered) return numbered.before + numbered.count(n) + numbered.after;
  return BULLET_GLYPHS[type] ?? quotedText(type) ?? '';
}

/** `@counter-style` rules for the keywords a browser does not know. */
export function markerCounterStyles(): string {
  const rules: string[] = [];
  for (const [name, { counter, before, after, count }] of NUMBER_MARKERS) {
    if (name in COUNTERS) continue;
    const drawn = counter in ENCLOSED
      ? `system:fixed;symbols:${Array.from({ length: 20 }, (_, i) => `"\\${count(i + 1).codePointAt(0)!.toString(16)}"`).join(' ')}`
      : `system:extends ${counter}`;
    rules.push(`@counter-style ${name}{${drawn}${before ? `;prefix:"${before}"` : ''};suffix:"${after} "}`);
  }
  return rules.join('\n');
}

const KIND_DEFAULTS: Record<ListKind, readonly string[]> = {
  ul: ['disc', 'circle', 'square'],
  ol: ['decimal', 'lower-alpha', 'lower-roman'],
};

/** The marker a list draws at a level when nothing names one. */
export function defaultMarker(kind: ListKind, level: number): string {
  return KIND_DEFAULTS[kind][level % 3]!;
}

/** Whether an item is bulleted or numbered: an item further in may differ from its neighbours. */
export function itemKind(list: ListNode, item: Pick<ListItem, 'level' | 'tag'> | undefined): ListKind {
  const level = item?.level ?? 0;
  if (level === 0) return list.tag;
  return item?.tag ?? list.levelTags?.[level] ?? list.tag;
}

/** The kind of the nested list that opens at item `start`: that of its first item sitting right at `level`. */
export function nestedKind(list: ListNode, start: number, level: number): ListKind {
  for (let i = start; i < list.items.length; i++) {
    const at = list.items[i]!.level ?? 0;
    if (at < level) break;
    if (at === level) return itemKind(list, list.items[i]);
  }
  return list.levelTags?.[level] ?? list.tag;
}

/** The style a nested list of this kind takes at a level: a marker kept for the other kind is left out. */
export function levelStyle(list: ListNode, level: number, kind: ListKind): StyleMap {
  const style = list.levels?.[level] ?? {};
  const owner = list.levelMarkerKinds?.[level];
  if (owner === undefined || owner === kind) return style;
  const { 'list-style-type': _type, ...rest } = style;
  return rest;
}

export interface LineMarker {
  type: string;
  /** The line's number; 0 for a marker that does not count. */
  number: number;
}

/**
 * The marker of every line of a text whose lines carry their own: `list` is the marker of a line that names none.
 * A blank line has no marker and leaves the count going; a line further in counts from one, and the count goes on
 * where it stopped once the text comes back out. `typing` is a blank line that keeps its marker, the caret being in it.
 */
export function lineMarkers(
  blank: readonly boolean[],
  looks: readonly (LineLook | null)[] | undefined,
  list?: string,
  typing?: number,
): Array<LineMarker | undefined> {
  let open: Array<{ shift: number; number: number }> = [];
  return blank.map((empty, i) => {
    if (empty && i !== typing) return undefined;
    const look = looks?.[i];
    const type = look?.type ?? list;
    if (type === undefined) {
      open = [];
      return undefined;
    }
    const shift = look?.shift ?? 0;
    const above = open.find((entry) => entry.shift === shift);
    const number = numberMarker(type) ? look?.start ?? (above?.number ?? 0) + 1 : 0;
    open = [...open.filter((entry) => entry.shift < shift), { shift, number }];
    return { type, number };
  });
}

/**
 * The list with other items, each with its own kind in `tag`. A kind that joins a level whose marker was named for the
 * other kind takes the default marker there, and an item of its level's kind needs no `tag`.
 */
export function withItems(list: ListNode, items: readonly ListItem[]): ListNode {
  const next: ListNode = { ...list, items: [] };
  const owners = { ...list.levelMarkerKinds };
  for (const [key, style] of Object.entries(list.levels ?? {})) {
    const level = Number(key);
    if (owners[level] || !style['list-style-type']) continue;
    const former = new Set(list.items.filter((item) => item.level === level).map((item) => itemKind(list, item)));
    const [owner] = former;
    if (former.size === 1 && items.some((item) => item.level === level && itemKind(list, item) !== owner)) owners[level] = owner!;
  }
  if (Object.keys(owners).length) next.levelMarkerKinds = owners;
  else delete next.levelMarkerKinds;
  next.items = items.map((item) => {
    const { tag, ...plain } = item;
    return tag && item.level && tag !== (list.levelTags?.[item.level] ?? list.tag) ? item : plain;
  });
  return next;
}

/** The marker drawn before each item of a list, with the space after it; empty for an item without one. */
export function itemMarkers(list: ListNode): string[] {
  const outer = list.items.filter((item) => !item.level).length;
  /** The number of the last item at each level still open. */
  const counts: number[] = [];
  return list.items.map((item, i) => {
    const level = item.level ?? 0;
    const kind = itemKind(list, item);
    const look = list.lineLooks?.[i];
    const first = level > 0 ? 1 : (list.start ?? (list.reversed ? outer : 1));
    const last = counts[level];
    const n = look?.start ?? (last === undefined ? first : last + (level === 0 && list.reversed ? -1 : 1));
    counts.length = level;
    counts[level] = n;
    const style = level > 0 ? levelStyle(list, level, kind) : list.style;
    const type = look?.type ?? style['list-style-type'] ?? defaultMarker(kind, level);
    const text = markerText(type, n);
    return text && !type.startsWith('"') ? `${text} ` : text;
  });
}

/** The characters typed as markers (`"*"`) anywhere in a node. The keywords draw characters every font has. */
export function typedMarkerSigns(node: SlideNode): string {
  const signs: string[] = [];
  const read = (type: string | undefined): void => {
    if (type) signs.push(quotedText(type) ?? '');
  };
  const readStyles = (...styles: StyleMap[]): void => styles.forEach((style) => read(style['list-style-type']));
  const readLines = (looks: readonly (LineLook | null)[] | undefined): void => looks?.forEach((look) => read(look?.type));
  const visit = (at: SlideNode): void => {
    readStyles(at.style);
    if (at.kind === 'text' || at.kind === 'list' || at.kind === 'textbox') readLines(at.lineLooks);
    if (at.kind === 'list') readStyles(...Object.values(at.levels ?? {}));
    if (at.kind === 'textbox') at.blocks.forEach(visit);
    if (at.kind === 'box') at.children.forEach(visit);
    if (at.kind === 'shape' && at.label) visit(at.label);
    if (at.kind === 'table') {
      for (const row of at.rows) {
        readStyles(row.style);
        for (const cell of row.cells) {
          readStyles(cell.style);
          readLines(cell.lineLooks);
        }
      }
    }
  };
  visit(node);
  return signs.join('');
}
