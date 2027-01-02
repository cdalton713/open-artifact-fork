/**
 * Colors that only tint: the minor side of a `color-mix()`, or a faded color
 * taken from another. A tint is still a color to remap, but it is never what
 * an element's ground, fill or text reads as. A color taken from another with
 * channels of its own doesn't depend on what it was taken from at all.
 */

export type Tone = 'tint' | 'even' | 'fixed';

export interface ToneSpan {
  from: number;
  to: number;
  tone: Tone;
}

const FUNCTION = /(?<![\w-])(color-mix|rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;

/** The index of the `)` closing the `(` before `from`, or -1. */
function closing(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && depth-- === 0) return i;
  }
  return -1;
}

/** The parts of `text` between top-level separators, with where each starts. */
function parts(text: string, separator: RegExp): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (i === text.length || (depth === 0 && separator.test(c!))) {
      if (i > from) out.push({ text: text.slice(from, i), at: from });
      from = i + 1;
    }
  }
  return out;
}

function faded(alpha: string): boolean {
  const value = alpha.trim().toLowerCase();
  if (value === 'alpha') return false;
  const number = /^([\d.]+)(%?)$/.exec(value);
  return !number || Number(number[1]) <= (number[2] ? 50 : 0.5);
}

/** `l`, or a small step away from it, so the result keeps the source's lightness. */
function nearLightness(word: string): boolean {
  if (word === 'l') return true;
  const calc = /^calc\(\s*l\s*([-+*/])\s*([\d.]+)%?\s*\)$/.exec(word);
  if (!calc) return false;
  const n = Number(calc[2]);
  if (calc[1] === '*' || calc[1] === '/') return n >= 0.7 && n <= 1.4;
  return n < 0.25 || (n > 1 && n < 25);
}

function relativeTone(body: string): Tone | undefined {
  const sides = parts(body, /\//);
  const words = parts(sides[0]?.text ?? '', /\s/).map((word) => word.text.toLowerCase());
  if (sides[1] !== undefined && faded(sides[1].text)) return 'tint';
  // `from`, the source color, then the channels.
  const channels = words.slice(2);
  const has = (...names: string[]): boolean => names.every((name) => channels.includes(name));
  return channels.some(nearLightness) || has('r', 'g', 'b') || has('w', 'b') ? undefined : 'fixed';
}

/** One side of a mix: its own percentage, and whether it is `transparent`. */
function side(text: string): { percent?: number; clear: boolean } {
  const words = parts(text, /\s/).map((word) => word.text);
  const percent = words.find((word) => /^[\d.]+%$/.test(word));
  return { ...(percent !== undefined ? { percent: Number.parseFloat(percent) } : {}), clear: words.some((word) => word.toLowerCase() === 'transparent') };
}

function mixSpans(body: string, at: number): ToneSpan[] {
  const list = parts(body, /,/);
  if (list.length !== 3) return [];
  const sides = list.slice(1);
  const read = sides.map((each) => side(each.text));
  const shares = read.map((each, i) => each.percent ?? 100 - (read[1 - i]!.percent ?? 50));
  const minor = shares.map((share, i) => share < 50 || (share === 50 && read[1 - i]!.clear));
  const span = (i: number, tone: Tone): ToneSpan => ({ from: at + sides[i]!.at, to: at + sides[i]!.at + sides[i]!.text.length, tone });
  if (shares[0] === 50 && shares[1] === 50 && !minor[0] && !minor[1]) return [span(0, 'even'), span(1, 'even')];
  return [0, 1].filter((i) => minor[i]).map((i) => span(i, 'tint'));
}

/** The stretches of a value whose colors are tints, even halves of a mix, or of no consequence. */
export function toneSpans(value: string): ToneSpan[] {
  const out: ToneSpan[] = [];
  for (const match of value.matchAll(FUNCTION)) {
    const from = match.index + match[0].length;
    const to = closing(value, from);
    if (to < 0) continue;
    const body = value.slice(from, to);
    if (match[1]!.toLowerCase() === 'color-mix') out.push(...mixSpans(body, from));
    else if (/^\s*from\s/i.test(body)) {
      const tone = relativeTone(body);
      if (tone) out.push({ from: match.index, to: to + 1, tone });
    }
  }
  return out;
}

/** The tone of the color at `at`: skipped outright, else a tint, else half of an even mix. */
export function toneAt(spans: readonly ToneSpan[], at: number): Tone | undefined {
  const over = spans.filter((span) => at >= span.from && at < span.to);
  return (['fixed', 'tint', 'even'] as const).find((tone) => over.some((span) => span.tone === tone));
}

/** Whether a `var()` at `at` stands where a color goes: outside any function, or in one that takes colors. */
export function takesColor(value: string, at: number): boolean {
  const open: number[] = [];
  for (let i = 0; i < at; i++) {
    if (value[i] === '(') open.push(i);
    else if (value[i] === ')') open.pop();
  }
  const inner = open.at(-1);
  if (inner === undefined) return true;
  const name = /[\w-]*$/.exec(value.slice(0, inner))![0].toLowerCase();
  return /gradient$|^(?:drop-shadow|color-mix|light-dark)$/.test(name) || /^\s*from\s+$/i.test(value.slice(inner + 1, at));
}
