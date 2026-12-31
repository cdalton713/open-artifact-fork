/**
 * How text someone pastes is read apart from Markdown written as Markdown: it comes from code, chats and diaries, where
 * `__init__` is a name, `3. März` a day and a `|` in a table cell just a character.
 */

import { formulasIn } from './inline-math.ts';

/** Where a paste goes in: at the start of a line, after words (which take the first item's number), or in a list's item. */
export type PastedInto = 'line' | 'after-words' | 'bullets' | 'numbers';

// ---- table rows ------------------------------------------------------------------------------------------------

const HELD = /`[^`]+`|\[[^[\]]+\]\(https?:(?:[^\s()]|\([^\s()]*\))*\)/gi;
const CLOSES: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

interface Span {
  from: number;
  to: number;
}

const within = (at: number, spans: Span[]) => spans.some(span => at > span.from && at < span.to);

/** The pairs of brackets in a row, those in code and links aside. A bracket that closes another kind closes nothing. */
function bracketPairs(row: string, held: Span[]): Span[] {
  const open: number[] = [];
  const pairs: Span[] = [];
  for (let at = 0; at < row.length; at++) {
    const ch = row[at]!;
    if (within(at, held) || held.some(span => span.from === at)) continue;
    if (ch === '(' || ch === '[' || ch === '{') open.push(at);
    else if (CLOSES[ch] && open.length && row[open.at(-1)!] === CLOSES[ch]) pairs.push({ from: open.pop()!, to: at });
  }
  return pairs;
}

/**
 * A row with more bars than its table has columns, the extra ones escaped: first those in code and links, then those in
 * brackets, then the last ones, so what they part ends up in the last cell. `bars` are where the row's cells part, its
 * outer bars left off.
 */
export function fitTableRow(row: string, columns: number, bars: readonly number[]): string {
  const held = [...row.matchAll(HELD)].map(match => ({ from: match.index, to: match.index + match[0].length }));
  let left = bars;
  for (const spans of [held, bracketPairs(row, held)]) {
    if (left.length < columns) break;
    const outside = left.filter(at => !within(at, spans));
    if (outside.length < columns - 1) break;
    left = outside;
  }
  const end = row.replace(/[|\s]+$/, '').length;
  const kept = new Set(left.filter((at, index) => index < columns - 1 || at >= end));
  let out = '';
  for (let at = 0; at < row.length; at++) out += bars.includes(at) && !kept.has(at) ? '\\|' : row[at];
  return out;
}

// ---- underscores -----------------------------------------------------------------------------------------------

const CODE_NAMES = new Set(
  'init name str repr dict len eq hash iter getitem setitem getattr setattr slots pycache tests mocks dirname filename proto'.split(' '),
);
const CODE_AFTER = ['(self', '(cls', '()', ' =', ' import '];

/** Whether pasted `_words_` or, `doubled`, `__words__` is a name out of code, told by the words and by what comes `after`. */
export function underscoresStay(words: string, after: string, doubled: boolean): boolean {
  if (/^[\p{Lu}\p{Ll}\p{Lt}\p{Nd}]/u.test(after)) return true;
  if (!doubled) return false;
  if (CODE_NAMES.has(words)) return true;
  return /^[a-z]+$/.test(words) && (CODE_AFTER.some(sign => after.startsWith(sign)) || /^\.[a-z]/.test(after));
}

// ---- stars -----------------------------------------------------------------------------------------------------

const UNTOUCHED = new RegExp(`${HELD.source}|https?:\\S+`, 'gi');
const FIGURE = /\p{Nd}/u;
const CASED = /\p{LC}/u;
const LETTERS = /[\p{L}\p{M}\p{No}]/u;
const [AFTER_BLANK, UNIT] = [/[\s(]/, /[\p{LC}\p{N}\p{Sc})%°]/u];
const WORDS_OR_UNIT = /[\p{L}\p{M}\p{N}\p{Sc}%®™/]/u;
const isFactor = (ch: string) => FIGURE.test(ch) || /\p{Script=Latin}/u.test(ch);

/** The stars of `*.ts and *.js` or `*2 or *3`, from the one at `stars[at]`: each after a blank, and before a figure or an ending. */
function wildcards(line: string, stars: readonly number[], at: number): number[] {
  const first = stars[at]!;
  if ((first > 0 && !AFTER_BLANK.test(line[first - 1]!)) || !/^[\p{Nd}./#]/u.test(line.slice(first + 1))) return [];
  const next = stars.slice(at + 1);
  const end = next.findIndex(star => !AFTER_BLANK.test(line[star - 1]!) || !/^(?:#?\p{Nd}|\.\p{L}| \*)/u.test(line.slice(star + 1)));
  const more = end < 0 ? next : next.slice(0, end);
  return more.length ? [first, ...more] : [];
}

/** Whether the star at `at` starts no words: it multiplies, points at a note or ends a file's name. */
function startsNothing(line: string, at: number): boolean {
  const [before, rest] = [line[at - 1] ?? '', line.slice(at + 1)];
  if (!rest || /^\s/.test(rest)) return true;
  if (UNIT.test(before) && /^[-−.(\p{Sc}]{0,3}\p{Nd}/u.test(rest)) return true;
  if (WORDS_OR_UNIT.test(before) && /^(?:[,;:)，、،]|\.\s)/.test(rest)) return true;
  if (/^\.\p{L}/u.test(rest) && (CASED.test(before) || /[\p{Nd}_-]/u.test(before) || (/\s/.test(before) && /^[^*]*\s\*/.test(rest)))) return true;
  if (FIGURE.test(before) && /^-\p{L}/u.test(rest)) return true;
  return isFactor(before) && CASED.test(rest[0]!) && /^[^*]*\s\*/.test(rest);
}

/** Whether `a*b c*d` multiplies twice rather than slanting what its stars hold. */
function multiplies(line: string, from: number, to: number): boolean {
  if (!isFactor(line[from - 1] ?? '') || !CASED.test(line[from + 1]!)) return false;
  const after = line[to + 1] ?? '';
  return (/[\p{LC}\p{Nd}$]/u.test(after) || (after === '(' && FIGURE.test(line[to - 1]!))) && [...line.slice(from + 1, to)].some(ch => !LETTERS.test(ch));
}

/** A pasted line with a backslash before each single star that is no sign of slanted words: `2*3*4`, `*.ts and *.js`. */
export function starsEscaped(line: string): string {
  const held = [...[...line.matchAll(UNTOUCHED)].map(({ index, 0: whole }) => ({ from: index, to: index + whole.length })), ...formulasIn(line)];
  const stars = [...line.matchAll(/(?<![*\\])\*(?!\*)/g)].map(({ index }) => index).filter(at => !held.some(({ from, to }) => at >= from && at < to));
  const stay = new Set(stars.filter(at => (FIGURE.test(line[at - 1] ?? '') && FIGURE.test(line[at + 1] ?? '')) || (line[at - 1] === '/' && /^(?:[_/]|\.[\p{L}{])/u.test(line.slice(at + 1)))));
  const single = stars.filter(at => !stay.has(at));
  single.forEach((_, at) => wildcards(line, single, at).forEach(star => stay.add(star)));
  const signs = single.filter(at => !stay.has(at));
  for (let at = 0; at < signs.length; at++) {
    const [from, to] = [signs[at]!, signs[at + 1]];
    if (to === undefined || startsNothing(line, from)) stay.add(from);
    else {
      if (multiplies(line, from, to)) stay.add(from).add(to);
      at++;
    }
  }
  return stay.size ? line.replace(/\*/g, (star, at: number) => (stay.has(at) ? `\\${star}` : star)) : line;
}

const SIGNS = new Set('.,/:：+×=–-');
const DATE_SIGNS = new Set('年月日時时分');

/** Whether underscores hold no words, only signs, the figures between them and the characters of a Chinese or Japanese date: `_:_`, not `_5_`. */
export function onlySigns(text: string): boolean {
  const chars = [...text];
  const figure = (ch: string | undefined) => !!ch && /\d/.test(ch);
  if (!chars.length || figure(chars[0]) || figure(chars.at(-1))) return false;
  return chars.every((ch, at) => SIGNS.has(ch) || figure(ch) || (DATE_SIGNS.has(ch) && !DATE_SIGNS.has(chars[at + 1] ?? '')));
}

// ---- numbers ---------------------------------------------------------------------------------------------------

export interface NumberedLine {
  /** The number as written, its sign left off. */
  number: string;
  words: string;
}

export const LIST_NUMBER_MAX = 2 ** 31 - 1;

/** Months a day's number is written before (`3. März`): German, the Nordic and Baltic languages, Dutch, Czech. */
const MONTHS = new Set(
  (
    'januar jänner februar märz mars marts april mai maj juni juli august september oktober november december dezember desember ' +
    'ledna února března dubna května června července srpna září října listopadu prosince'
  ).split(' '),
);
const FINNISH_MONTH = /^[a-zä]+kuuta$/;
const SHORT_MONTHS = new Set('jan jän feb febr mar mär mrz apr jun jul aug sep sept okt nov dec des dez'.split(' '));
/** Months after a year (`2026. március 5.`): Hungarian; `gada` is the "of the year" Latvian puts there. */
const MONTHS_AFTER_YEAR = new Set('január február március április május június július augusztus szeptember október november december gada'.split(' '));

const firstWord = (text: string) => /^\s*(\p{L}+)(.*)$/su.exec(text);

/** A short month and its dot, then nothing, a year or a time of day. */
function startsWithShortMonth(words: string): boolean {
  const [, month, rest] = firstWord(words) ?? [];
  if (!month || !rest?.startsWith('.') || !SHORT_MONTHS.has(month.toLowerCase())) return false;
  const then = rest.slice(1).trim();
  return !then || /^\d{4}(?!\d)/.test(then) || /^\d{1,2}(?:[:.]\d|\s*uhr)/i.test(then);
}

/** Whether what follows a number and its dot makes the two a date: a month's name, or the month's own number. */
export function readsAsDate(words: string): boolean {
  if (/^\s*\d{1,2}\.\s/.test(words)) return true;
  const month = firstWord(words)?.[1]?.toLowerCase();
  return !!month && (MONTHS.has(month) || FINNISH_MONTH.test(month) || startsWithShortMonth(words));
}

/** `2026. 3. 5.`, `2026. március 5.`: a date that starts with its year. */
function startsWithYear({ number, words }: NumberedLine): boolean {
  const year = Number(number);
  if (number.length !== 4 || !Number.isInteger(year) || year < 1900 || year > 2099) return false;
  const rest = words.trimStart();
  if (/^\d\d?\.\s+\d\d?\s*(?:[.(]|$)/.test(rest) || /^\d{0,2}\.[\s.]*$/.test(rest)) return true;
  const [, month, day] = firstWord(rest) ?? [];
  return !!month && MONTHS_AFTER_YEAR.has(month.toLowerCase()) && /^\s+\d\d?[.-]/.test(day!);
}

const opensWith = (words: string) => /[\p{L}\d]+/u.exec(words)?.[0].toLowerCase();

/**
 * Where the lists start among pasted lines that each open with a number, or null when the numbers are words: dates, or
 * counts that don't go up by one. A `1` after others starts a list of its own, unless every line has it.
 * `beside` holds the other numbers of the paste: a year with its neighbour there is a number after all.
 */
export function numberedRuns(lines: readonly NumberedLine[], into?: PastedInto, beside?: ReadonlySet<string>): number[] | null {
  const first = lines[0];
  if (!first || (into === 'after-words' && first.number !== '1')) return null;
  if (beside && lines.length === 1 && startsWithYear(first) && ![-1, 1].some(step => beside.has(String(Number(first.number) + step)))) return null;
  const starts = [0];
  for (const [at, { number }] of lines.entries()) {
    if (!/^[1-9]\d*$/.test(number) || Number(number) > LIST_NUMBER_MAX) return null;
    if (at === 0 || Number(number) === Number(lines[at - 1]!.number) + 1) continue;
    if (number !== '1' || first.number !== '1') return null;
    starts.push(at);
  }
  if (starts.length > 1 && starts.length === lines.length) return lines.every(line => readsAsDate(line.words)) ? null : [0];
  if (into === 'numbers') return [0];
  if (into !== 'bullets') return starts;
  const sameDays =
    first.number !== '1' &&
    lines.length > 1 &&
    lines.every(({ words }) => (readsAsDate(words) || startsWithShortMonth(`${words.trim()}.`)) && opensWith(words) === opensWith(first.words));
  return sameDays ? null : [0];
}

/** Whether a number after a blank line starts a list of its own: a `1`, or one that doesn't go on from a list counted from 1. */
export const startsOver = (lines: readonly NumberedLine[], number: string): boolean =>
  Number(number) === 1 || (Number(lines[0]!.number) === 1 && Number(number) !== Number(lines.at(-1)!.number) + 1);

const LINKED = /(?<![!\]])\[[^[\]\n]+\]\(\s*(?:https?:\/\/|mailto:)[^\s()]/i;

/** Whether a paste is one line: `3. März` or `1. Buy milk` alone are words, unless there is a link among them. */
export function isLoneLine(lines: readonly string[]): boolean {
  const said = lines.filter(line => line.trim());
  return said.length === 1 && !LINKED.test(said[0]!);
}
