/**
 * Words as Markdown for a reader that is not ours: a blog's, which knows CommonMark and GFM, and drops HTML. What such a
 * reader would take for Markdown is escaped, and an emphasis is written only where it reads back as one: CommonMark
 * takes the stars in `他说**“好”**的` for stars. Our own Markdown (markdown.ts) is read back by us, and is written there.
 */
import type { Marks } from './model.ts';

/** A piece of a line. */
export interface LinePiece {
  text: string;
  marks?: Marks | undefined;
  /** Where it goes, once it is known to be an address to follow. */
  href?: string | undefined;
  /** `text` is Markdown already: a picture, a footnote's number. */
  written?: true;
}

/** Where a line stands: a heading and a cell of a table are one line each. */
export type LinePlace = 'paragraph' | 'heading' | 'cell';

// ---- words ----------------------------------------------------------------------------------------------------------

/**
 * An address nobody made a link that does not stand by itself between spaces. A reader that makes addresses links takes
 * what follows for a part of it: the next words, a backslash, the stars of an emphasis.
 */
const RUNS_ON = /(?<![A-Za-z])(?<scheme>https?(?=:\/\/)|www(?=\.))(?<sign>[:.])(?!(?:[A-Za-z0-9./:?=#%+,;@!'()-]|(?<=[A-Za-z0-9])_(?=[A-Za-z0-9])|&(?!#?\w+;))+(?:\s|$))/gi;

/**
 * Text that reads as itself in a line, with `next` right after it. A `_` inside a word is no mark. A `{` is one to what
 * some sites run over their Markdown (`{{ … }}`, `{% … %}`, MDX), and `<` opens a tag.
 */
function escapeWords(text: string, next = ''): string {
  const end = next.trim() ? '*' : '';
  return `${text}${end}`
    .replace(RUNS_ON, '$<scheme>\0$<sign>')
    .slice(0, end ? -1 : undefined)
    .replace(/[\\`*[\]<{~]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\$&')
    .replace(/&(?=#?\w+;)/g, '\\&')
    .replaceAll('\0', '\\');
}

/** Words between the square brackets of a link or a picture; one that opens with `^` would name a footnote. */
const inBrackets = (markdown: string): string => markdown.replace(/^\^/, '\\^');

const label = (text: string): string => inBrackets(escapeWords(text.replace(/\s+/g, ' ').trim()));

const destination = (href: string): string => href.replace(/[\s<>]/g, encodeURIComponent).replace(/[\\()]|&(?=#?\w+;)/g, '\\$&');

export const pictureMarkdown = (alt: string, address: string): string => `![${label(alt)}](${destination(address)})`;
export const linkMarkdown = (words: string, address: string): string => `[${label(words)}](${destination(address)})`;

const longestTicks = (text: string): number => Math.max(0, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));

function codeSpan(text: string): string {
  const ticks = '`'.repeat(longestTicks(text) + 1);
  const pad = /^`|`$/.test(text) || (/^ .* $/.test(text) && /[^ ]/.test(text)) ? ' ' : '';
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

/** What ends a line: in Markdown a lone `\r` does too, and the two of Unicode would be lost in it. */
const LINE_END = /\r\n?|[\n\u2028\u2029]/g;

export function fencedCode(text: string, language: string): string {
  const fence = '`'.repeat(Math.max(3, longestTicks(text) + 1));
  return `${fence}${language}\n${text.replace(LINE_END, '\n')}\n${fence}`;
}

const RAISED = new Map(Array.from('0123456789+-=()ni', (ch, at) => [ch, [...'⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ'][at]!]));
const LOWERED = new Map(Array.from('0123456789+-=()', (ch, at) => [ch, [...'₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎'][at]!]));

/** Raised or lowered text by characters that are so themselves, where it has them: `10⁶` without them is `106`. */
function shifted(text: string, baseline: string | undefined): string {
  const forms = baseline === 'super' ? RAISED : baseline === 'sub' ? LOWERED : undefined;
  const chars = forms ? Array.from(text, ch => forms.get(ch)) : [];
  return chars.length && chars.every(ch => ch !== undefined) ? chars.join('') : text;
}

// ---- emphasis -------------------------------------------------------------------------------------------------------

type Emphasis = 'bold' | 'italic' | 'strike';
/** Of those that go on equally long, the first is outermost. */
const EMPHASES: readonly Emphasis[] = ['bold', 'italic', 'strike'];
const SIGN: Readonly<Record<Emphasis, string>> = { bold: '**', italic: '*', strike: '~~' };

interface Part {
  text: string;
  on: ReadonlySet<Emphasis>;
  /** Markdown already: nothing of it may stand outside the emphasis it is in. */
  whole: boolean;
}

const firstOf = (text: string): string => (text ? String.fromCodePoint(text.codePointAt(0)!) : '');
const lastOf = (text: string): string => [...text.slice(-2)].at(-1) ?? '';
/** What CommonMark counts as punctuation just inside an emphasis; older readers do not count symbols. */
const isPunctuation = (ch: string): boolean => /[\p{P}\p{S}]/u.test(ch);
/** Outside an emphasis, a space or punctuation lets it open on punctuation, or close after it. */
const givesRoom = (ch: string): boolean => !ch || /[\s\p{P}!-/:-@[-`{-~]/u.test(ch);

const without = (on: ReadonlySet<Emphasis>, gone: Iterable<Emphasis>): Set<Emphasis> => {
  const left = new Set(on);
  for (const each of gone) left.delete(each);
  return left;
};

/** The parts with the punctuation at the edge of an emphasis set outside it, where a letter is on the other side. */
function settled(parts: readonly Part[], before: string, after: string): Part[] {
  const opened: Part[] = [];
  for (const part of parts) {
    const previous = opened.at(-1);
    const opening = without(part.on, previous?.on ?? []);
    const stays = part.whole || !opening.size || givesRoom(previous ? lastOf(previous.text) : before);
    const lead = stays ? '' : /^(?!\s)[\s\p{P}\p{S}]*/u.exec(part.text)?.[0] ?? '';
    opened.push(...[{ ...part, text: lead, on: without(part.on, opening) }, { ...part, text: part.text.slice(lead.length) }].filter(({ text }) => text));
  }
  // From the end: a part that is all punctuation leaves the emphasis, which then ends with the one before it.
  const closed: Part[] = [];
  for (const part of opened.reverse()) {
    const [next] = closed;
    const closing = without(part.on, next?.on ?? []);
    const stays = part.whole || !closing.size || givesRoom(next ? firstOf(next.text) : after);
    const trail = stays ? '' : /[\s\p{P}\p{S}]*(?<!\s)$/u.exec(part.text)?.[0] ?? '';
    closed.unshift(...[{ ...part, text: part.text.slice(0, part.text.length - trail.length) }, { ...part, text: trail, on: without(part.on, closing) }].filter(({ text }) => text));
  }
  return closed;
}

/** Whether Markdown ends in a star that is a mark: one of the text has a backslash before it. */
function endsInStar(markdown: string): boolean {
  const [, slashes = '', stars = ''] = /(\\*)(\**)$/.exec(markdown)!;
  return stars.length > slashes.length % 2;
}

/**
 * `next` after `line`, where the two would say something together: `!` and a link, a footnote's number and `(` or `:`,
 * two halves of an entity.
 */
function joined(line: string, next: string): string {
  if (next.startsWith('[') && /(?<!\\)(?:\\\\)*!$/.test(line)) return `${line.slice(0, -1)}\\!${next}`;
  if (/\[\^\d+\]$/.test(line) && /^[(:]/.test(next)) return `${line}\\${next}`;
  const half = /^\w*;/.test(next) ? /(?<!\\)(?:\\\\)*(&#?\w*)$/.exec(line)?.[1] : undefined;
  return half ? `${line.slice(0, -half.length)}\\${half}${next}` : line + next;
}

/** How many of the parts, from the first on, are in an emphasis. */
function lengthOf(emphasis: Emphasis, parts: readonly Part[]): number {
  const end = parts.findIndex(({ on }) => !on.has(emphasis));
  return end < 0 ? parts.length : end;
}

function emphasized(parts: readonly Part[], before: string, after: string): string {
  let line = '';
  let rest = [...parts];
  while (rest.length) {
    const [part] = rest;
    // The one that goes on longest is around the others, so that none has to be closed and opened again.
    const lengths = EMPHASES.map(each => lengthOf(each, rest));
    const length = Math.max(...lengths);
    if (!length) {
      line = joined(line, part!.text);
      rest.shift();
      continue;
    }
    const emphasis = EMPHASES[lengths.indexOf(length)]!;
    const inside = rest.slice(0, length).map(each => ({ ...each, on: without(each.on, [emphasis]) }));
    rest = rest.slice(length);
    const sign = SIGN[emphasis];
    const [, lead, inner, trail] = /^(\s*)(.*?)(\s*)$/s.exec(emphasized(inside, sign[0]!, sign[0]!))!;
    if (!inner) {
      line += lead;
      continue;
    }
    const [left, right] = [lead || lastOf(line) || before, trail || (rest.length ? firstOf(rest[0]!.text) : after)];
    // Stars beside stars are one mark, which stands before or after what they hold.
    const held = sign[0] === '*' ? inner.replace(/^\*+|(?<!\\)\*+$/g, '') : inner;
    const reads = (givesRoom(left) || !isPunctuation(firstOf(held))) && (givesRoom(right) || !isPunctuation(lastOf(held)));
    if (!reads) {
      rest = [...inside, ...rest];
      continue;
    }
    line = `${line}${lead}${sign}${inner}${sign}${trail}`;
    // Two that touch would run into each other: the second keeps its words.
    if (endsInStar(line)) {
      for (const each of ['bold', 'italic'] as const) {
        const touching = lengthOf(each, rest);
        rest = rest.map((other, at) => (at < touching ? { ...other, on: without(other.on, [each]) } : other));
      }
    }
  }
  return line;
}

// ---- a line ---------------------------------------------------------------------------------------------------------

const emphasisOf = (marks: Marks): Set<Emphasis> => new Set(EMPHASES.filter(each => marks[each]));

/**
 * The pieces without those that say nothing, and neighbours that look alike as one: `&` and `amp;` are only then seen
 * to be an entity. Code that touches code is one piece of it, with the emphasis all of it has.
 */
function merged(pieces: readonly LinePiece[]): LinePiece[] {
  const out: LinePiece[] = [];
  const looks = ({ marks = {}, href, written }: LinePiece) => JSON.stringify([href, written, ...(marks.code ? ['code'] : [marks.baseline, ...emphasisOf(marks)])]);
  for (const piece of pieces) {
    const last = out.at(-1);
    if (!last || piece.written || looks(last) !== looks(piece)) {
      if (piece.text) out.push({ ...piece });
      continue;
    }
    last.text += piece.text;
    const { bold, italic, strike, ...marks } = last.marks ?? {};
    last.marks = { ...marks, ...(bold && piece.marks?.bold && { bold }), ...(italic && piece.marks?.italic && { italic }), ...(strike && piece.marks?.strike && { strike }) };
  }
  return out;
}

function oneLine(pieces: readonly LinePiece[], place: LinePlace): string {
  // Between two dollar signs, a site that draws formulas would draw one.
  const dollars = pieces.reduce((sum, { text, marks, written }) => (written || marks?.code ? sum : sum + text.split('$').length - 1), 0);
  const partOf = ({ text, marks = {}, written }: LinePiece): Part => {
    if (written) return { text, on: new Set(), whole: true };
    const on = emphasisOf(marks);
    // A cell can't hold code with an escaped pipe in it, as in `a\|b`: it would end there.
    if (marks.code && text.trim() && !(place === 'cell' && text.includes('\\|'))) return { text: codeSpan(text), on, whole: true };
    return { text: shifted(text, marks.baseline), on, whole: false };
  };
  const writtenOf = (part: Part, next: string): Part => (part.whole ? part : { ...part, text: escapeWords(part.text, next).replaceAll('$', dollars > 1 ? '\\$$' : '$$') });
  let line = '';
  for (let at = 0; at < pieces.length; ) {
    const { href } = pieces[at]!;
    let end = at + 1;
    while (end < pieces.length && pieces[end]!.href === href) end++;
    const parts = pieces.slice(at, end).map(partOf);
    const next = pieces[end];
    const [before, after] = href === undefined ? [lastOf(line), !next ? '' : next.href === undefined ? firstOf(next.text) : '['] : ['[', ']'];
    const words = emphasized(settled(parts, before, after).map((part, index, all) => writtenOf(part, firstOf(all[index + 1]?.text ?? after))), before, after);
    const [, lead, inside, trail] = /^(\s*)(.*?)(\s*)$/s.exec(words)!;
    line = joined(line, href === undefined || !inside ? words : `${lead}[${inBrackets(inside)}](${destination(href)})${trail}`);
    at = end;
  }
  return line.replace(/^[ \t]+|[ \t]+$/g, '');
}

/** The start of a line that would open a heading, a list or a quote, or line up a table, with a backslash in it. */
const opensNothing = (line: string): string => line.replace(/^(?=#{1,6}(?:\s|$)|[-+](?:\s|$)|>|[-=|:][-=|:\s]*$)/, '\\').replace(/^(\d{1,9})(?=[.)](?:\s|$))/, '$1\\');

/** Whether a line ends in an address nobody made a link, which would take the backslash that breaks the line. */
const endsInAddress = (line: string): boolean => /(?:https?:\/\/|www\.)\S*$/i.test(line) && !/\]\((?:\\.|[^\s()\\])*\)[*~]*$/.test(line);

/** The line the pieces make; '' when they say nothing. A line break in them is one in a paragraph, and a space elsewhere. */
export function markdownLine(pieces: readonly LinePiece[], place: LinePlace = 'paragraph'): string {
  const lines: LinePiece[][] = [[]];
  for (const piece of pieces) {
    const texts = piece.written ? [piece.text] : place === 'paragraph' && !piece.marks?.code ? piece.text.split(LINE_END) : [piece.text.replace(LINE_END, ' ')];
    texts.forEach((text, at) => {
      if (at) lines.push([]);
      lines.at(-1)!.push({ ...piece, text });
    });
  }
  const written = lines.map(line => oneLine(merged(line), place));
  if (place === 'cell') return written[0]!;
  // Number signs at the end of a heading close it.
  if (place === 'heading') return written[0]!.replace(/(^|\s)(#+)$/, '$1\\$2');
  while (written.length && !written[0]) written.shift();
  while (written.length && !written.at(-1)) written.pop();
  return written.map((line, at) => opensNothing(line) + (at < written.length - 1 && endsInAddress(line) ? ' ' : '')).join('\\\n');
}
