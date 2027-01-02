/**
 * Formulas in a line of text. A formula is words marked `code: 'latex'`: LaTeX the page draws, and Markdown writes
 * between dollar signs. Dollar signs also stand for money, and for names in code: what tells them apart is here, for
 * what is typed, what is pasted and what is read from Markdown.
 */

/** The longest formula the page draws, in characters. */
export const FORMULA_MAX = 2048;

/** Characters nobody sees, which a formula could hide words in. */
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Cc}\u2800]/u;

/** Whether LaTeX is drawn as a formula; what isn't stays on the page as its source. */
export function drawsAsFormula(tex: string): boolean {
  if (!tex.trim() || UNSEEN.test(tex.replace(/[\t\n\r]/g, ' '))) return false;
  return tex.length <= FORMULA_MAX || Array.from(tex).length <= FORMULA_MAX;
}

/** Stands in a line for what is no text of its own: a chip, a picture, a character of code. */
export const NOT_TEXT = '\ufffc';

/** A `$…$` in a line, dollar signs included. */
export interface DollarSpan {
  from: number;
  to: number;
  tex: string;
}

/** What is left of `text` once every bracket goes that closes one before it, with all between them. */
function unpaired(text: string, pair: RegExp): string {
  const left = text.replace(pair, '');
  return left === text ? text : unpaired(left, pair);
}

const escapesOut = (tex: string): string => tex.replace(/\\[^]/g, '');

/** `[0, 1)`, `]a, b]`: an interval's two brackets need not match. A bracketed stretch with no comma is kept (`$1`). */
const INTERVALS = /([[\]][^[\](),]*[[\]])|[[\]][^[\]()]*[[\]]/g;

const bracketsPair = (tex: string): boolean =>
  !/[{}]/.test(unpaired(escapesOut(tex), /\{[^{}]*\}/g)) && !/[()[\]]/.test(unpaired(escapesOut(tex.replace(INTERVALS, '$1')), /[([][^()[\]]*[)\]]/g));

/** The LaTeX outside its `{…}` groups, without its commands: where words are words. */
function outsideGroups(tex: string): string {
  let depth = 0;
  return [...tex.replace(/\\[A-Za-z]+/g, ' ')]
    .map(ch => {
      const level = depth;
      if (ch === '{') depth++;
      if (ch !== '}') return level ? '' : ch;
      depth--;
      return depth ? '' : ' ';
    })
    .join('');
}

/** Short words that join others, with a space on both sides. */
const JOINING = new Set(['in', 'is', 'of', 'or', 'to', 'vs']);

const isSentence = (tex: string): boolean => {
  const words = outsideGroups(tex);
  if (words === 'do' || words === 'Id') return true;
  const long = words.match(/(?<![A-Za-z])(?=[A-Za-z]*[a-z]{2})[A-Za-z]{3,}/g) ?? [];
  return long.length > 1 || words.split(/\s/).slice(1, -1).some(word => JOINING.has(word));
};

/** `%`, `~`, `#`, or a `&` that lines nothing up; a colour's `{#b04}` is LaTeX. */
const hasStrays = (tex: string): boolean => {
  const bare = escapesOut(tex).replace(/\{#[0-9a-f]{3,8}\}/gi, '');
  return /[%~#]/.test(bare) || (bare.includes('&') && !tex.includes('\\begin{'));
};

/** What stands between dollar signs and is no formula. */
const READS_OTHERWISE: ReadonlyArray<RegExp> = [
  // Words, with nothing that makes them mathematics.
  /^(?=[^]*[A-Za-z]{3})[^=<>+^\\{]*$/,
  // Money: `5 USD`, `10-20`, `5k 10k`, `5/`.
  /^(?=\p{N})[^\\^_{]*[^A-Za-z0-9\\^_{][A-Z]+$/u,
  /^\d[\d.,]*[km]?(?:,\s|[-\u2013\s])\s*\d[\d.,]*$/i,
  /^(?=\.?\p{N})[^\\^_{]*[+/\-\u2212\u2013\u2014]$/u,
  // Only punctuation.
  /^(?=[^]*[;!|,/?@.\u2026])[^\p{L}\p{N}\\]*$/u,
  // A piece of something longer: it starts or ends where a formula doesn't.
  /^[,/]/,
  /^_(?![A-Za-z0-9{\\])/,
  /^\{(?!\})(?![^}]*\\)/,
  /[:(]$/,
  /[\^_]\s*$/,
  /[;|]\s*\w+=$/,
  // Regular expressions.
  /(?<!\\)\\(?:[bdnstwBDSW](?![A-Za-z])|[.()[\]])/,
  /\[\^(?!\{)|\^\[/,
  /\[[\w.-]*(?:a-z|A-Z|0-9(?!\d))/,
  // Code and quoted words.
  /["\u201c\u201d]|\s'/,
  /[A-Za-z_]{2}->|->(?:[{[]|[A-Za-z_]{2})/,
];

/** What a formula may touch: a letter or number only when it opens with a command or a script, as in `10$^{-3}$`. */
function standsApart(tex: string, before: string, after: string): boolean {
  if (/^[$({^_]/.test(after)) return false;
  const hangsOn = /^[_^]|^\\[a-z]/i.test(tex) && !tex.includes(' ');
  return hangsOn || ![before, after].some(ch => /^[A-Za-z\p{N}]/u.test(ch));
}

/** Whether `tex`, between dollar signs with these characters around them, is a formula. */
function isFormula(tex: string, before: string, after: string): boolean {
  return (
    drawsAsFormula(tex) &&
    !tex.includes(NOT_TEXT) &&
    standsApart(tex, before, after) &&
    bracketsPair(tex) &&
    !READS_OTHERWISE.some(other => other.test(tex)) &&
    !isSentence(tex) &&
    !hasStrays(tex)
  );
}

const around = (line: string, { from, to }: Omit<DollarSpan, 'tex'>): [string, string] => [
  [...line.slice(Math.max(0, from - 2), from)].at(-1) ?? '',
  to < line.length ? String.fromCodePoint(line.codePointAt(to)!) : '',
];

const DOLLARS = /(?<![\\$])\$(?<tex>(?:[^$\\\n]|\\[^\n])+)\$/uy;

/** The `$…$` that opens at `from`, formula or not. What it holds begins and ends with no space; an escaped sign opens none. */
function dollarsAt(line: string, from: number): DollarSpan | null {
  DOLLARS.lastIndex = from;
  const tex = DOLLARS.exec(line)?.groups!.tex;
  return tex && tex === tex.trim() ? { from, to: from + tex.length + 2, tex } : null;
}

/** The formula whose opening dollar sign is at `from`. */
export function formulaAt(line: string, from: number): DollarSpan | null {
  const span = dollarsAt(line, from);
  return span && isFormula(span.tex, ...around(line, span)) ? span : null;
}

/** The formulas in a line, in order. */
export function formulasIn(line: string): DollarSpan[] {
  const found: DollarSpan[] = [];
  for (let at = line.indexOf('$'); at >= 0; ) {
    const span = formulaAt(line, at);
    if (span) found.push(span);
    at = line.indexOf('$', span?.to ?? at + 1);
  }
  return found;
}

/** Where the last dollar sign before `end` is, or -1. A `\$` is a sign of the formula's own. */
function lastDollar(line: string, end: number): number {
  const at = line.slice(0, Math.max(0, end)).lastIndexOf('$');
  return at > 0 && line[at - 1] === '\\' ? lastDollar(line, at) : at;
}

/** The formula `line` ends with, once `next` is typed after its closing dollar sign. */
export function formulaTyped(line: string, next: string): DollarSpan | null {
  const from = lastDollar(line, line.length - 1);
  const span = from < 0 ? null : dollarsAt(line, from);
  return span?.to === line.length && isFormula(span.tex, ...around(line + next.slice(0, 2), span)) ? span : null;
}

/** Whether the line's end is inside a formula being typed, where `*` and `_` are signs of its own. */
export function inStartedFormula(line: string): boolean {
  const from = lastDollar(line, line.length);
  if (from < 0 || /[$A-Za-z0-9]/.test(line.charAt(from - 1))) return false;
  const tex = line.slice(from + 1);
  // It opens with a command or with a letter that starts no word, and every sign in it is LaTeX so far.
  const opens = tex.startsWith('\\') || /^\p{L}(?![A-Za-z])/u.test(tex);
  return opens && /^(?:[^\\$\n]|\\[^\n])*$/.test(tex) && !READS_OTHERWISE[0]!.test(tex);
}
