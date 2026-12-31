/**
 * Whether plain text someone pastes was written as Markdown. Scripts, logs, chats and diaries open lines with `#`, `-`
 * and `1.` too, so lines right under each other have to go on as a list or a quote does. What is no more than a
 * maybe comes in as the words it is, and the page asks (offer.ts).
 */
import { numberedRuns, type NumberedLine, startsOver } from '@openartifactsai/docs-core';

// ---- one line --------------------------------------------------------------------------------------------------

type Sign = { kind: 'heading'; level: number } | { kind: 'item'; opens: boolean } | { kind: 'quote' };

/** What a line opens with, up to three spaces in. */
function signOf(line: string): Sign | null {
  const [, word, gap] = /^ {0,3}(\S+)(\s?)/.exec(line) ?? [];
  if (!word) return null;
  if (word === '>') return gap === ' ' ? { kind: 'quote' } : null;
  if (gap !== ' ' && gap !== '\t') return null;
  if (/^#{1,6}$/.test(word)) return { kind: 'heading', level: word.length };
  return /^(?:[*-]|\d{1,9}[.)])$/.test(word) ? { kind: 'item', opens: !/\d/.test(word) || word.length === 2 && word[0] === '1' } : null;
}

const isItem = (line: string): boolean => signOf(line)?.kind === 'item';
const isFence = (line: string): boolean => /^ {0,3}```/.test(line) && !line.trimStart().replace(/^`+/, '').includes('`');
const isRule = (line: string): boolean => /^ {0,3}([-*_])\1\1+[ \t]*$/.test(line);
const isTask = (line: string): boolean => /^ {0,3}[*-] \[[xX ]\][\t ]+\S/.test(line);
const saysQuote = (line: string): boolean => /^ {0,3}>( {1,4})(?![\s>])./.test(line);
const holdsLink = (line: string): boolean => /(?<![\]!])\[[^\n[\]]+\]\(\s*(?:mailto:|https?:\/\/)(?:\([^\s()]*\)|\](?!\()|[^\s()\]])+\s*\)/i.test(line);

function saysHeading(line: string): boolean {
  const sign = signOf(line);
  return sign?.kind === 'heading' && sign.level > 1 && line.trim().length > sign.level;
}

/** `|---|:--:|`: the line under a table's head, two columns or more. */
function partsTable(line: string): boolean {
  const cells = line.trim().replace(/^\||\|$/g, '').split('|');
  return cells.length > 1 && cells.every(cell => /^:?-+:?$/.test(cell.trim()));
}

/** A table's head and the line under it. */
const opensTable = (lines: readonly string[], at: number): boolean => at > 0 && lines[at - 1]!.includes('|') && partsTable(lines[at]!);

/** A line hardly anyone writes in plain text without meaning Markdown. */
const speaksForItself = (line: string): boolean => saysHeading(line) || saysQuote(line) || isTask(line) || isRule(line) || holdsLink(line);

// ---- sums of money ---------------------------------------------------------------------------------------------

const SIGNED = /^([\s\u00a0]*)([-+\u2212\u2013])[\s\u00a0]+(.*)$/su;
const SUM = /^(?:(?:\p{Lu}{0,3}\p{Sc}|\p{Lu}{3}|(?:R[pms]|[Kk]r|Fr|(?:S\/|R)(?!\d))\.?)?[\s\u00a0]?)\p{Nd}/u;

/** The lines of a tally: sums right under each other, some added (`+ $6`) and some taken off (`- $5`), which are no list. */
export function talliedLines(lines: readonly string[]): Set<number> {
  const tallied = new Set<number>();
  let run: Array<{ at: number; indent: string; sign: string; sum: boolean }> = [];
  let touching = false;
  let afterBlank = false;
  const close = () => {
    const added = run.filter(({ sign }) => sign === '+').length;
    if (added > 0 && added < run.length && run.every(({ sum, indent }) => sum && indent === run[0]!.indent)) run.forEach(({ at }) => tallied.add(at));
    run = [];
    touching = false;
  };
  lines.forEach((line, at) => {
    if (!line.trim()) {
      afterBlank = true;
      return;
    }
    const signed = SIGNED.exec(line);
    if (!signed || (afterBlank && touching)) close();
    if (signed) {
      touching ||= run.length > 0 && !afterBlank;
      run.push({ at, indent: signed[1]!, sign: signed[2]!, sum: SUM.test(signed[3]!) });
    }
    afterBlank = false;
  });
  close();
  return tallied;
}

// ---- the whole text --------------------------------------------------------------------------------------------

const rowsOf = (text: string): string[] => text.split(/\r\n?|\n/).map(line => (line.trim() ? line : ''));
const unquoted = (line: string): string => line.replace(/^(?: {0,3}> ?)+/, '');

/** Whether `line` may stand right under `above`: an item under another, a list's first item under a heading. */
function goesOn(above: string, line: string): boolean {
  const over = signOf(above.trimStart());
  const sign = signOf(line);
  if (!sign) return over?.kind === 'item' && signOf(line.trimStart()) !== null;
  return sign.kind === 'quote' || (sign.kind === 'item' && (sign.opens || over !== null));
}

/** Whether two numbered lines as far in as each other can't be of one list. */
function miscounts(before: string, line: string): boolean {
  const [was, now] = [before, line].map(row => /^( *)(\d{1,9})[.)][ \t]/.exec(row));
  if (!was || !now || was[1] !== now[1]) return false;
  const [from, to] = [Number(was[2]), Number(now[2])];
  return to !== from + 1 && !(from === 1 && to === 1);
}

export function readsAsMarkdown(text: string): boolean {
  const all = rowsOf(text);
  const lines = all.slice(all.findIndex(Boolean), all.findLastIndex(Boolean) + 1);
  if (lines.some((line, at) => isFence(line) || opensTable(lines, at))) return true;
  const apart = lines.every((line, at) => !line || (!lines[at - 1] && !/^(?:\t| {4})/.test(line))) && lines.some(speaksForItself);
  const tallied = talliedLines(lines);
  if (!apart && !lines.some((line, at) => signOf(line) && !tallied.has(at))) return false;

  const bare = lines.map(unquoted);
  let before = '';
  for (const [at, line] of bare.entries()) {
    if (!line.trim()) continue;
    const above = bare[at - 1] ?? '';
    if ((above.trim() && !goesOn(above, line)) || miscounts(before, line)) return false;
    before = line;
  }
  if (apart || lines.includes('')) return true;
  const items = isItem(lines[0]!) ? lines : lines.slice(1);
  return items.length > 1 && items.every(line => isItem(line.trimStart()));
}

const PATCHES = /^(?:@@ |diff --git |(?:---|\+\+\+) \S)/;
const SETTING = /^\s*(?:-\s? *)?[\w."'/@-]+:(?:\s|$)/;

/** Text copied as code, from an editor or a box on a page, that is Markdown rather than a program, a patch or settings. */
export function isMarkdownNotCode(text: string): boolean {
  if (!readsAsMarkdown(text)) return false;
  const rows = rowsOf(text);
  const said = rows.filter(Boolean);
  const share = (test: (line: string) => boolean) => said.filter(test).length / said.length;
  if (said.some(line => PATCHES.test(line))) return false;
  if (share(line => SETTING.test(line)) > 1 / 2 || share(line => /^\s*(?:\/\*|\*(?:$|[\s/]))/.test(line)) > 1 / 2) return false;
  if (share(line => /[{};]$/.test(line.trimEnd())) >= 0.3) return false;

  const listed = (line: string) => /^(?:[-+]|(?:\*|\d{1,9}[.)])[ \t])/.test(line.trimStart());
  const alone = (at: number) => !rows[at - 1] && !rows[at + 1];
  let sentences = 0;
  for (const [at, line] of rows.entries()) {
    if (!line) continue;
    if (isFence(line) || saysHeading(line) || saysQuote(line) || isTask(line) || opensTable(rows, at) || (holdsLink(line) && !listed(line))) return true;
    if (!alone(at)) continue;
    if (isRule(line) && (said.length === 1 || (line !== said[0] && line !== said.at(-1)))) return true;
    const words = line.trim();
    if (!isItem(line) && words.split(/\s+/).length > 3 && /[.!?:)]$/.test(words)) sentences++;
  }
  return sentences > 1;
}

// ---- whether to ask --------------------------------------------------------------------------------------------

const MAYBE = /^(?: {0,3}#{1,6}[ \t]+\S|[ \t]*(?:[*-]|\d{1,9}[.)])[ \t]+\S|>[ \t]+[^>\s]| {0,3}(?:```|~~~)|\s*(?:-{3,}|\*{3,})\s*$)/;

const LISTED = /^(\s*)(?:[*-]|(\d+)([.)]))\s+(.*)$/;
const FENCED = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/** The text without its code boxes, and whether it had one. */
function outsideCode(lines: readonly string[]): { rest: string[]; boxed: boolean } {
  const rest: string[] = [];
  let boxed = false;
  for (let at = 0; at < lines.length; at++) {
    const [, fence, tail = ''] = FENCED.exec(lines[at]!) ?? [];
    if (!fence || (fence[0] === '`' && tail.includes('`'))) {
      rest.push(lines[at]!);
      continue;
    }
    const ends = lines.findIndex((line, later) => {
      const [, closing = '', after = ''] = FENCED.exec(line) ?? [];
      return later > at && closing.startsWith(fence) && !after.trim();
    });
    const body = lines.slice(at + 1, ends === -1 ? undefined : ends);
    if (ends === -1 && body.every(line => !line.trim())) {
      rest.push(lines[at]!, ...body);
      break;
    }
    boxed = true;
    rest.push('');
    if (ends === -1) break;
    at = ends;
  }
  return { rest, boxed };
}

/** Whether a line opens a list, by the count its numbers keep. */
function holdsList(lines: readonly string[]): boolean {
  const lists: Array<{ indent: number; items: NumberedLine[] }> = [];
  const all: NumberedLine[][] = [];
  let blank = false;
  for (const line of lines) {
    const [, space = '', number, , words = ''] = LISTED.exec(line) ?? [];
    if (LISTED.test(line) && !number) return true;
    if (!line.trim()) {
      blank = true;
      continue;
    }
    if (!number) {
      lists.length = 0;
      blank = false;
      continue;
    }
    const indent = space.replaceAll('\t', '    ').length;
    while (lists.length && indent < lists.at(-1)!.indent - 1) lists.pop();
    const list = lists.at(-1);
    if (blank && list && startsOver(list.items, number)) lists.length = 0;
    blank = false;
    if (lists.length && indent < lists.at(-1)!.indent + 2) lists.at(-1)!.items.push({ number, words });
    else {
      const items = [{ number, words }];
      lists.push({ indent, items });
      all.push(items);
    }
  }
  const numbers = new Set(all.flat().map(({ number }) => number));
  return all.some(items => numberedRuns(items, undefined, numbers) !== null);
}

/** Whether text that came in as words would be more than paragraphs as Markdown: a cell of a table takes lists only. */
export function worthAsking(text: string, inCell: boolean): boolean {
  const lines = text.split(/\r\n?|\n/);
  const tallied = talliedLines(lines);
  if (!lines.some((line, at) => MAYBE.test(line) && !tallied.has(at))) return false;
  const { rest, boxed } = outsideCode(lines);
  if (inCell) return holdsList(rest.map(line => (/^(?: {0,3}>|\s*(?:-{3,}|\*{3,})\s*$)/.test(line) ? '.' : line)));
  return boxed || rest.some(line => /^(?: {0,3}#{1,6}\s|>|\s*(?:-{3,}|\*{3,})\s*$)/.test(line)) || holdsList(rest);
}
