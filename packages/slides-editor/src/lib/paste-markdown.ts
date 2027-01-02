import { normalizeRuns, type Marks, type Run } from '@openartifactsai/slides-core';
import { pastedAddress, type PasteLine } from './paste-lines.ts';

/** Markdown as chat replies and editors put it on the clipboard: a line at a time, its emphasis, links and tables. */

export type ColumnAlign = 'center' | 'right' | undefined;
export interface MarkdownTable {
  /** The first row is the header. */
  rows: Run[][][];
  align: ColumnAlign[];
}
export type MarkdownPart = { lines: PasteLine[] } | { table: MarkdownTable };

const MAX_TABLE_CELLS = 20_000;
const ESCAPABLE = '*`[]\\';

/** A stretch of a line; `stars` marks a run of `*` that may turn out to be emphasis. */
interface Piece {
  text: string;
  kind: 'words' | 'code' | 'link' | 'stars';
  href?: string;
  /** The characters the source has at its two ends, for the stars next to it. */
  head: string;
  tail: string;
}

const isSpace = (char: string): boolean => char.trim() === '';
const isDigit = (char: string): boolean => char.length === 1 && char >= '0' && char <= '9';
const isAsciiWord = (char: string): boolean => /^[0-9a-z]$/i.test(char);
const isLetterOrNumber = (char: string): boolean => /^[\p{L}\p{N}]$/u.test(char);
/** A character a footnote star or a power sign can hang on. Ideographs and kana are not: words there have no spaces. */
const holdsStar = (char: string): boolean => /^[\p{Lu}\p{Ll}\p{N}\p{Sc}]$/u.test(char) || (char !== '' && '%)]}\u00b0\u2032\u2033'.includes(char));

function repeatedAt(text: string, at: number, char: string): number {
  let end = at;
  while (text[end] === char) end++;
  return end - at;
}

/** Finds the code span that opens at a backtick run; a size that found no closer once is not looked for again. */
function codeSpans(text: string): (at: number) => { from: number; to: number; end: number } | undefined {
  const unclosed = new Set<number>();
  return (at) => {
    const size = repeatedAt(text, at, '`');
    if (unclosed.has(size)) return undefined;
    for (let close = text.indexOf('`', at + size); close >= 0; ) {
      const found = repeatedAt(text, close, '`');
      if (found === size) return { from: at + size, to: close, end: close + size };
      close = text.indexOf('`', close + found);
    }
    unclosed.add(size);
    return undefined;
  };
}

/** What a code span says: one blank on each side only makes room for a backtick inside. */
function codeText(inside: string): string {
  const words = inside.trim();
  const padded = inside.length > 2 && inside.startsWith(' ') && inside.endsWith(' ');
  return padded && (words.startsWith('`') || words.endsWith('`')) ? inside.slice(1, -1) : inside;
}

/** Text with a path like `C:\new` or `%x\*.log` in it: there a backslash is only a backslash. */
function namesPath(text: string): boolean {
  for (let at = text.indexOf('\\'); at >= 0; at = text.indexOf('\\', at + 1)) {
    const before = text[at - 1] ?? '';
    const after = text[at + 1] ?? '';
    if (isLetterOrNumber(after)) return true;
    if (before === ':' && /[a-z]/i.test(text[at - 2] ?? '')) return true;
    if (after === '*' && text[at + 2] === '.' && (isAsciiWord(before) || '_%.'.includes(before || ' ')) && /[\w*]/.test(text[at + 3] ?? '')) return true;
  }
  return false;
}

/** The address in `(...)` from `at`. Pairs of brackets inside it stay, as escapes; else it ends at the first `)`. */
function addressAt(text: string, at: number): { address: string; end: number } | undefined {
  if (text[at] !== '(') return undefined;
  const gap = text.slice(at).search(/\s/);
  const reach = gap < 0 ? text.length : at + gap;
  const first = text.indexOf(')', at);
  if (first < 0 || first >= reach || first === at + 1) return undefined;
  let address = '';
  let inner = false;
  for (let i = at + 1; i < reach; i++) {
    const char = text[i]!;
    if (char === ')' && !inner) return { address, end: i + 1 };
    if (char === '(' && inner) break;
    if (char === '(' || char === ')') inner = !inner;
    address += char === '(' ? '%28' : char === ')' ? '%29' : char;
  }
  return { address: text.slice(at + 1, first), end: first + 1 };
}

/** The text of a link's `[...]` from `at`. */
function linkTextAt(text: string, at: number, escapes: string): { words: string; end: number } | undefined {
  let words = '';
  for (let i = at + 1; i < text.length; i++) {
    const char = text[i]!;
    if (char === '\\' && text[i + 1] && escapes.includes(text[i + 1]!)) words += text[++i]!;
    else if (char === '[') return undefined;
    else if (char === ']') return { words, end: i + 1 };
    else words += char;
  }
  return undefined;
}

function piecesOf(text: string, escapes: string, inPath = false): Piece[] {
  const pieces: Piece[] = [];
  const codeAt = codeSpans(text);
  const add = (kind: Piece['kind'], words: string, head = words, tail = head): void => {
    const last = pieces.at(-1);
    if (kind === 'words' && last?.kind === 'words') {
      last.text += words;
      last.tail = tail;
    } else if (words) pieces.push({ kind, text: words, head, tail });
  };
  for (let at = 0; at < text.length; ) {
    const char = text[at]!;
    if (char === '`') {
      const span = codeAt(at);
      const size = repeatedAt(text, at, '`');
      if (span) add('code', codeText(escapes.includes('|') ? text.slice(span.from, span.to).replaceAll('\\|', '|') : text.slice(span.from, span.to)), '`');
      else add('words', '`'.repeat(size), '`');
      at = span?.end ?? at + size;
    } else if (char === '\\' && text[at + 1] && escapes.includes(text[at + 1]!)) {
      add('words', text.slice(inPath ? at : at + 1, at + 2), char, text[at + 1]);
      at += 2;
    } else if (char === '*') {
      const size = repeatedAt(text, at, '*');
      add('stars', '*'.repeat(size));
      at += size;
    } else if (char === '[' || (char === '!' && text[at + 1] === '[')) {
      const from = char === '!' ? at + 1 : at;
      const label = linkTextAt(text, from, escapes);
      const target = label && addressAt(text, label.end);
      if (label && target) {
        const href = pastedAddress(target.address);
        add(href ? 'link' : 'words', label.words, '[', ')');
        if (href && label.words) pieces.at(-1)!.href = href;
        at = target.end;
      } else {
        add('words', '[');
        at = from + 1;
      }
    } else {
      const whole = String.fromCodePoint(text.codePointAt(at)!);
      add('words', whole);
      at += whole.length;
    }
  }
  return pieces;
}

interface Opener {
  at: number;
  left: number;
  /** Written against the end of a word, as in `2**n`. */
  onWord: boolean;
}

/** Pairs the star runs and gives what they enclose its emphasis; stars that pair with nothing stay as they are. */
function emphasize(pieces: readonly Piece[]): Run[] {
  const starts = pieces.map(() => ({ b: 0, i: 0 }));
  const ends = pieces.map(() => ({ b: 0, i: 0 }));
  const kept = pieces.map((piece) => piece.text.length);
  const open: Opener[] = [];
  let lastGap = -1;
  pieces.forEach((piece, at) => {
    if (piece.kind !== 'stars') {
      if (/\s/.test(piece.text)) lastGap = at;
      return;
    }
    const before = pieces[at - 1]?.tail ?? '';
    const next = pieces[at + 1];
    const after = next?.head ?? '';
    const single = piece.text.length === 1;
    if (before === '/' && (after === '/' || (after === '.' && isAsciiWord(next!.text[1] ?? '')))) return;
    const onWord = holdsStar(before);
    const pattern = isAsciiWord(after) && (single ? /^[!-/:-@[-`{-~]$/.test(before) : before !== '' && '(,=[{'.includes(before));
    let left = piece.text.length;
    if (before !== '' && !isSpace(before) && !pattern && !(single && isDigit(before) && isDigit(after))) {
      while (left > 0 && open.length > 0) {
        const opener = open.at(-1)!;
        if (left === 1 && opener.left === 2) break;
        const power = /^[\p{N}+-]/u.test(pieces[opener.at + 1]!.head);
        if (opener.left > 1 && opener.onWord && holdsStar(after) && (lastGap > opener.at || power)) break;
        const pair = Math.min(left, opener.left, 3);
        for (const mark of pair === 1 ? (['i'] as const) : pair === 2 ? (['b'] as const) : (['b', 'i'] as const)) {
          starts[opener.at]![mark]++;
          ends[at]![mark]++;
        }
        left -= pair;
        opener.left -= pair;
        kept[at] = left;
        kept[opener.at] = opener.left;
        if (opener.left === 0 || left > 0) open.pop();
      }
    }
    const lone = single && ((onWord && !/^[\p{Lo}\p{Pi}]/u.test(after)) || './:'.includes(after || ' ') || (before === '/' && !isLetterOrNumber(after)));
    if (left > 0 && after !== '' && !isSpace(after) && !'),;]}'.includes(after) && !lone) open.push({ at, left, onWord });
  });
  const within = { b: 0, i: 0 };
  return normalizeRuns(pieces.map((piece, at): Run => {
    within.b -= ends[at]!.b;
    within.i -= ends[at]!.i;
    const emphasis: Marks = { ...(within.b > 0 && { b: true }), ...(within.i > 0 && { i: true }) };
    const marks = piece.kind === 'link' ? { href: piece.href } : piece.kind === 'code' ? {} : emphasis;
    within.b += starts[at]!.b;
    within.i += starts[at]!.i;
    return { text: piece.kind === 'stars' ? '*'.repeat(kept[at]!) : piece.text, marks };
  }));
}

/** The words of a line of Markdown with their emphasis and links. */
export function markdownRuns(text: string, inTable = false): Run[] {
  const escapes = inTable ? `${ESCAPABLE}|` : ESCAPABLE;
  const outsideCode = piecesOf(text, escapes, true).map((piece) => (piece.kind === 'code' ? ' ' : piece.text)).join('');
  return emphasize(piecesOf(text, escapes, namesPath(outsideCode)));
}

/** The cells of a table row. `careful` leaves the bars in code and links to them. */
function splitRow(line: string, careful: boolean): string[] {
  const row = line.trim();
  const cells: string[] = [''];
  const codeAt = codeSpans(row);
  for (let at = row.startsWith('|') ? 1 : 0; at < row.length; ) {
    let end = at + 1;
    if (row[at] === '\\') end = Math.min(row.length, at + 2);
    else if (careful && row[at] === '`') end = codeAt(at)?.end ?? at + repeatedAt(row, at, '`');
    else if (careful && row[at] === '[') {
      const label = linkTextAt(row, at, ESCAPABLE);
      end = (label && addressAt(row, label.end)?.end) ?? end;
    } else if (row[at] === '|') {
      if (end < row.length) cells.push('');
      at = end;
      continue;
    }
    cells[cells.length - 1] += row.slice(at, end);
    at = end;
  }
  return cells.map((cell) => cell.trim());
}

const isRuleCell = (cell: string): boolean => /^:?-+:?$/.test(cell);

/** A table written with bars, its rule on the second line. Undefined when the cells of its rows don't fit its header. */
export function markdownTable(lines: readonly string[]): MarkdownTable | undefined {
  if (lines.length < 3) return undefined;
  const rule = splitRow(lines[1]!, false);
  if (!rule.every(isRuleCell) || (rule.length < 2 && !isBarredRow(lines[1]!))) return undefined;
  const written = lines.filter((_, i) => i !== 1).map((line) => {
    const cells = splitRow(line, false);
    if (cells.length <= rule.length) return cells;
    const careful = splitRow(line, true);
    return careful.length >= rule.length ? careful : cells;
  });
  if (written[0]!.length !== rule.length) return undefined;
  const width = Math.max(...written.map((row) => row.length));
  if (width < 2 || written.length * width > MAX_TABLE_CELLS) return undefined;
  const align = Array.from({ length: width }, (_, c): ColumnAlign => (rule[c]?.endsWith(':') ? (rule[c]!.startsWith(':') ? 'center' : 'right') : undefined));
  const rows = written.map((row, r) => Array.from({ length: width }, (_, c) => {
    const runs = normalizeRuns((row[c] ?? '').split(/<br\s*\/?>/i).flatMap((line, i): Run[] => [...(i ? [{ text: '\n' }] : []), ...markdownRuns(line, true)]));
    return r > 0 ? runs : normalizeRuns(runs.map(({ text, marks }) => ({ text, marks: { ...marks, b: undefined } })));
  }));
  return { rows, align };
}

/** Whether `line` is a row between bars. */
export const isBarredRow = (line: string): boolean => {
  const row = line.trim();
  return row.length > 1 && row.startsWith('|') && row.endsWith('|');
};

/** A line that starts with a list marker: its indent, the marker's number and the words after it. */
export function listMarker(line: string, bullets: string): { indent: number; number?: number; words: string } | undefined {
  const start = line.search(/\S/);
  if (start < 0) return undefined;
  let end = start;
  while (end - start < 3 && isDigit(line[end] ?? '')) end++;
  const digits = line.slice(start, end);
  const marker = line[end] ?? '';
  if (!(digits ? '.)' : bullets).includes(marker || ' ') || line[end + 1] !== ' ') return undefined;
  const words = line.slice(end + 1).replace(/^ +/, '');
  return !isSpace(words[0] ?? '') ? { indent: start, ...(digits && { number: Number(digits) }), words } : undefined;
}

/** `line` out of the `>` in front of it, `most` of them, with how many there were. */
function unquoted(line: string, most = Infinity): { depth: number; words: string } {
  let words = line;
  let depth = 0;
  for (;;) {
    const at = words.search(/\S/);
    if (at < 0 || at > 3 || words[at] !== '>' || depth >= most) return { depth, words };
    words = words.slice(words[at + 1] === ' ' ? at + 2 : at + 1);
    depth++;
  }
}

function headingOf(line: string): { level: number; words: string } | undefined {
  const at = line.search(/\S/);
  const level = at < 0 || at > 3 ? 0 : repeatedAt(line, at, '#');
  if (level < 1 || level > 6 || line[at + level] !== ' ') return undefined;
  const words = line.slice(at + level).trim();
  const closing = words.length - words.replace(/#+$/, '').length;
  const closed = closing > 0 && words[words.length - closing - 1] === ' ';
  return { level, words: closed ? words.slice(0, words.length - closing).trimEnd() : words };
}

function isRule(line: string): boolean {
  const marks = line.replaceAll(' ', '');
  return marks.length > 2 && '-*_'.includes(marks[0]!) && [...marks].every((char) => char === marks[0]);
}

function lineOf(source: string): PasteLine {
  if (isRule(source)) return { runs: [] };
  const heading = headingOf(source);
  if (heading) {
    const runs = markdownRuns(heading.words);
    const plain = !runs.some((run) => run.marks?.href) && !piecesOf(heading.words, ESCAPABLE).some((piece) => piece.kind === 'code');
    return { runs: plain ? normalizeRuns(runs.map(({ text }) => ({ text, marks: { b: true } }))) : runs };
  }
  const item = listMarker(source, '-*+\u2022');
  if (!item) return { runs: markdownRuns(source) };
  const words = item.words.startsWith('- ') ? `\u2022${item.words.slice(1)}` : item.words;
  return { runs: markdownRuns(words), level: item.indent, ...(item.number === undefined ? { list: 'ul' } : { list: 'ol', number: item.number }) };
}

/** Markdown as lines and tables, in order. The level of a list line is its indent. */
export function markdownParts(text: string): MarkdownPart[] {
  const parts: MarkdownPart[] = [];
  const add = (line: PasteLine): void => {
    const last = parts.at(-1);
    if (last && 'lines' in last) last.lines.push(line);
    else parts.push({ lines: [line] });
  };
  let barred: string[] = [];
  const closeTable = (): void => {
    const table = markdownTable(barred);
    if (table) parts.push({ table });
    else for (const line of barred) add(lineOf(line));
    barred = [];
  };
  let fence: { mark: string; size: number; depth: number } | undefined;
  for (const raw of text.replaceAll('\t', '  ').split('\n')) {
    const { depth, words } = unquoted(raw, fence?.depth);
    const line = words.trimEnd();
    const mark = /^ *(`{3,}|~{3,})/.exec(line)?.[1];
    const tail = mark ? line.trimStart().slice(mark.length) : '';
    if (fence && depth >= fence.depth) {
      if (mark && mark[0] === fence.mark && mark.length >= fence.size && !tail.trim()) {
        fence = undefined;
        add({ runs: [] });
      } else add({ runs: line ? [{ text: words }] : [] });
      continue;
    }
    if (isBarredRow(line)) {
      barred.push(line);
      continue;
    }
    closeTable();
    if (mark && !tail.includes('`')) {
      fence = { mark: mark[0]!, size: mark.length, depth };
      add({ runs: [] });
    } else add(lineOf(line));
  }
  closeTable();
  return parts;
}

/** A pair of `**` around words, standing where a word can start and end. */
function showsBold(text: string): boolean {
  for (let at = text.indexOf('**'); at >= 0; at = text.indexOf('**', at + 1)) {
    const end = text.indexOf('*', at + 2);
    if (end < 0) return false;
    const inside = text.slice(at + 2, end);
    const before = [...text.slice(Math.max(0, at - 2), at)].at(-1) ?? '';
    const after = [...text.slice(end + 2, end + 4)][0] ?? '';
    if (
      text[end + 1] === '*' && !inside.includes('\n') && /^[\p{L}\p{N}\p{Ps}\p{Pi}`"']/u.test(inside) && !isSpace(inside.at(-1) ?? '')
      && (isSpace(before) || '(["\''.includes(before) || (before > '\u007f' && !/^[\p{L}\p{M}\p{N}]/u.test(before)))
      && (isSpace(after) || '`.,:;!?)]"\''.includes(after) || (after > '\u007f' && !/^[\p{Lu}\p{Ll}\p{Lt}\p{N}]/u.test(after)))
    ) return true;
  }
  return false;
}

/** Whether plain text carries marks only Markdown would. */
export const looksLikeMarkdown = (text: string): boolean => text.includes('](http://') || text.includes('](https://') || showsBold(text);
