/**
 * What a list draws before each of its items, as text: the browser draws a `::marker` without a
 * text node, so a text layer has to work it out from the list's style.
 */

import { baselineOf, hasRightToLeft, type Word } from './text-layer.ts';

/** How a list marks its items, as PDF names it. */
export type ListNumbering = 'None' | 'Disc' | 'Circle' | 'Square' | 'Decimal' | 'UpperRoman' | 'LowerRoman' | 'UpperAlpha' | 'LowerAlpha';

const BULLETS: Record<string, { text: string; numbering: ListNumbering }> = {
  none: { text: '', numbering: 'None' },
  disc: { text: '\u2022', numbering: 'Disc' },
  circle: { text: '\u25e6', numbering: 'Circle' },
  square: { text: '\u25aa', numbering: 'Square' },
};

/** Counters by name, without the ending that says what is written around the number. */
const COUNTERS: Record<string, { numbering: ListNumbering; write: (n: number) => string }> = {
  decimal: { numbering: 'Decimal', write: String },
  'decimal-leading-zero': { numbering: 'Decimal', write: (n) => (n < 0 ? '-' : '') + String(Math.abs(n)).padStart(2, '0') },
  'lower-alpha': { numbering: 'LowerAlpha', write: (n) => letters(n) },
  'lower-latin': { numbering: 'LowerAlpha', write: (n) => letters(n) },
  'upper-alpha': { numbering: 'UpperAlpha', write: (n) => letters(n).toUpperCase() },
  'upper-latin': { numbering: 'UpperAlpha', write: (n) => letters(n).toUpperCase() },
  'lower-roman': { numbering: 'LowerRoman', write: (n) => roman(n) },
  'upper-roman': { numbering: 'UpperRoman', write: (n) => roman(n).toUpperCase() },
};

const AROUND: Record<string, (text: string) => string> = {
  '': (text) => `${text}.`,
  '-paren': (text) => `${text})`,
  '-parens': (text) => `(${text})`,
  '-plain': (text) => text,
};

/** Numbers in a circle, up to 20: the character before the first, for 1 and for 11. */
const CIRCLED: Record<string, readonly [number, number]> = {
  'circled-decimal': [0x245f, 0x2469],
  'filled-circled-decimal': [0x2775, 0x24ea],
};

/** Fonts whose letters are drawn as shapes. */
const SYMBOL_FONTS = new Set(['wingdings', 'wingdings 2', 'wingdings 3', 'webdings', 'symbol', 'zapf dingbats', 'zapfdingbats', 'itc zapf dingbats', 'monotype sorts', 'marlett', 'segoe mdl2 assets', 'segoe fluent icons']);
const ICON_FONTS = /^(font ?awesome|material (icons|symbols))\b/;

function letters(n: number): string {
  let left = n;
  let text = '';
  while (left > 0) {
    text = String.fromCharCode(97 + ((left - 1) % 26)) + text;
    left = Math.floor((left - 1) / 26);
  }
  return text || String(n);
}

function roman(n: number): string {
  if (n < 1 || n > 3999) return String(n);
  const digit = (value: number, one: string, five: string, ten: string): string =>
    value === 9 ? one + ten : value === 4 ? one + five : (value > 4 ? five : '') + one.repeat(value % 5);
  return 'm'.repeat(Math.floor(n / 1000)) + digit(Math.floor(n / 100) % 10, 'c', 'd', 'm') + digit(Math.floor(n / 10) % 10, 'x', 'l', 'c') + digit(n % 10, 'i', 'v', 'x');
}

function counterOf(type: string): { counter: string; around: string } {
  const around = /-(parens?|plain)$/.exec(type)?.[0] ?? '';
  return { counter: type.slice(0, type.length - around.length), around };
}

/** How a list with this `list-style-type` marks its items; undefined for a marker of its own. */
export function listNumbering(type: string): ListNumbering | undefined {
  if (CIRCLED[type]) return 'Decimal';
  return (BULLETS[type] ?? COUNTERS[counterOf(type).counter])?.numbering;
}

/** The characters of a marker written out in the style (`"\2713"`), as they read. */
function ownMarker(type: string, font: string): string {
  const text = type.slice(1, -1).replace(/\\(.)/g, '$1').trim();
  const face = font.split(',')[0]!.trim().replace(/^["']|["']$/g, '').toLowerCase();
  const symbols = SYMBOL_FONTS.has(face) || ICON_FONTS.test(face);
  // A letter of a symbol font stands for a shape: nobody means the letter.
  const shape = /\p{Co}/u.test(text) || (symbols && /^[!-\xff]+$/.test(text) && !/^[-\d.()]+$/.test(text));
  return shape ? BULLETS.disc!.text : text;
}

/** What is drawn before item number `n` of a list of this `list-style-type`; empty for nothing. */
export function listMarker(type: string, n: number, font = ''): string {
  if (type.startsWith('"')) return ownMarker(type, font);
  const bullet = BULLETS[type];
  if (bullet) return bullet.text;
  const circled = CIRCLED[type];
  if (circled) return n >= 1 && n <= 20 ? String.fromCodePoint(n > 10 ? circled[1] + n - 10 : circled[0] + n) : String(n);
  const { counter, around } = counterOf(type);
  return AROUND[around]!((COUNTERS[counter]?.write ?? String)(n));
}

/** The number of the item at `index` of a list, from its items' own `value`s where they have one. */
export function itemNumber(values: readonly (number | undefined)[], index: number, { start, reversed }: { start?: number; reversed?: boolean }): number {
  const step = reversed ? -1 : 1;
  let anchor = index;
  while (anchor > 0 && values[anchor] === undefined) anchor--;
  const from = values[anchor] ?? start ?? (reversed ? values.length : 1);
  return from + step * (index - anchor);
}

/** A marker as it is drawn. */
export interface DrawnMarker {
  text: string;
  size: number;
  width: number;
  /** The list reads from the right. */
  rightToLeft: boolean;
}

/** The words after `at` that are on the same line of the same item. */
function restOfLine(words: readonly Word[], at: number): Word[] {
  const first = words[at]!;
  const line: Word[] = [];
  for (const word of words.slice(at)) {
    if (word.block !== first.block || word.item !== first.item || word.turn !== first.turn) break;
    if (!first.turn && Math.abs(baselineOf(word) - baselineOf(first)) >= first.size / 2) break;
    line.push(word);
  }
  return line;
}

/**
 * The marker of the item whose words start at `at`, as a word before its first line. Undefined where
 * the line reads the other way than the list, or both ways: there it would be read out of place.
 */
export function markerWord({ text, size, width, rightToLeft }: DrawnMarker, words: readonly Word[], at: number): Word | undefined {
  const { shift: _shift, link: _link, after: _after, ...first } = words[at]!;
  const line = restOfLine(words, at);
  const said = line.map((word) => word.text).join(' ');
  const readsAlong = rightToLeft ? hasRightToLeft(said) && !/\p{Script=Latn}/u.test(said) && /^(\d+\.|[^\p{L}\p{N}]+)$/u.test(text) : !hasRightToLeft(said);
  if (!readsAlong) return undefined;
  const marker: Word = { ...first, size: Math.min(size, first.size), text: `${text} `, space: false, label: true };
  if (first.turn === 'down') return { ...marker, top: first.top - width, bottom: first.top };
  if (first.turn === 'up') return { ...marker, top: first.bottom, bottom: first.bottom + width };
  if (rightToLeft) {
    const left = Math.max(...line.map((word) => word.right));
    return { ...marker, text: ` ${text}`, left, right: left + width };
  }
  const right = Math.min(...line.map((word) => word.left));
  return { ...marker, left: right - width, right };
}
