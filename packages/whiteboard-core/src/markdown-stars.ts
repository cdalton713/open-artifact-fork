/**
 * Which stars in Markdown text can format: a run of stars pairs up with
 * another into emphasis, or stands loose and is only a star.
 */

import { createCodeSpanScanner, escapeInlineMarkdown, tokenizeInlineMarkdown, type InlineToken } from './text/inline-markdown.ts';

const escaped = /\\[\\*`[\]|]/g;

/** Keep source offsets while scanning backticks, including escaped backticks. */
function rewriteParts(text: string, plain: (part: string) => string, code = (part: string) => part): string {
  if (!text.includes('`')) return plain(text);
  const next = createCodeSpanScanner(text.replace(escaped, 'xx'));
  let written = '';
  let from = 0;
  for (let span = next(0); span !== undefined; span = next(span.end)) {
    written += plain(text.slice(from, span.start)) + code(text.slice(span.start, span.end));
    from = span.end;
  }
  return written + plain(text.slice(from));
}

export function blankedCodeAndEscapes(text: string): string {
  const mask = (part: string) => 'x'.repeat(part.length);
  return rewriteParts(text, part => part.replace(escaped, mask), mask);
}

function protectPaths(text: string): string {
  if (!text.includes('\\')) return text;
  const path = /\\[\p{N}\p{L}]|\b[a-z]:\\|[.%\w]\\\*\.[*\w]/iu;
  let found = false;
  const protectedText = rewriteParts(text, part => {
    found ||= path.test(part);
    return part.replace(/\\(?:[`\\[\]]|\*+)/g, escapeInlineMarkdown);
  });
  return found ? protectedText : text;
}

const protectedStar = '\ufdd5';

export function pastedInlineTokens(text: string): InlineToken[] {
  const source = rewriteParts(
    text.replaceAll(protectedStar, ''),
    part => part,
    code => code.includes('**') ? code : code.replaceAll('*', protectedStar),
  );
  const tokens = tokenizeInlineMarkdown(source, { escapes: true });
  for (const token of tokens) {
    token.text = token.text.replaceAll(protectedStar, '*');
    if (token.kind === 'link') token.href = token.href.replaceAll(protectedStar, '*');
  }
  return tokens;
}

const isAsciiWordChar = (char: string): boolean => /^[A-Za-z0-9]$/.test(char);
const isAsciiPunctuation = (char: string): boolean => /^[!-/:-@[-`{-~]$/.test(char);
const joinsWord = (char: string): boolean => /[\p{N}\p{Sc}\p{Ll}\p{Lu}]/u.test(char) || (char !== '' && '%)]}\u00b0\u2032\u2033'.includes(char));

/** The end of a run of address characters (no spaces or parentheses) from `at`. */
function addressRunEnd(text: string, at: number): number {
  let end = at;
  while (end < text.length && !/[\s()]/.test(text[end]!)) end++;
  return end;
}

/** Link addresses with one pair of parentheses in them (`](https://x.dev/a(b))`), the parentheses percent-encoded. */
export function linkParenthesesEncoded(text: string): string {
  return rewriteParts(text, encodeAddressPairs);
}

function encodeAddressPairs(text: string): string {
  let written = '';
  let from = 0;
  for (let at = text.indexOf('](http', from); at >= 0; at = text.indexOf('](http', at + 1)) {
    const scheme = text.startsWith('](https://', at) ? 10 : text.startsWith('](http://', at) ? 9 : 0;
    if (scheme === 0 || at < from) continue;
    const head = addressRunEnd(text, at + scheme);
    if (text[head] !== '(') continue;
    const inside = addressRunEnd(text, head + 1);
    if (text[inside] !== ')') continue;
    const tail = addressRunEnd(text, inside + 1);
    if (text[tail] !== ')') continue;
    written += `${text.slice(from, head)}%28${text.slice(head + 1, inside)}%29${text.slice(inside + 1, tail + 1)}`;
    from = tail + 1;
  }
  return written + text.slice(from);
}

interface StarRun {
  at: number;
  size: number;
  opens: boolean;
  closes: boolean;
  paired: number;
  followsWord: boolean;
  precedesWord: boolean;
  startsExponent: boolean;
  lastSpace: number;
}

function starRuns(text: string): StarRun[] {
  let lastSpace = -1;
  let scanned = 0;
  return [...blankedCodeAndEscapes(text).matchAll(/\*+/g)].map(({ index: at, 0: stars }) => {
    while (scanned < at) {
      if (/\s/.test(text[scanned]!)) lastSpace = scanned;
      scanned++;
    }
    const before = text.charAt(at - 1);
    const after = text.charAt(at + stars.length);
    const single = stars.length === 1;
    const followsWord = joinsWord(before);
    const precedesWord = joinsWord(after);
    const startsExponent = /[+\p{N}-]/u.test(after);
    const glob = before === '/' && (after === '/' || (after === '.' && /\w/.test(text.charAt(at + stars.length + 1))));
    const suffix = single && (
      /[.:/]/.test(after) || (followsWord && !/[\p{Pi}\p{Lo}]/u.test(after)) || (before === '/' && !/[\p{N}\p{L}]/u.test(after))
    );
    const prefix = isAsciiWordChar(after) && (single ? isAsciiPunctuation(before) : /[[{=(,]/.test(before));
    const product = single && /\p{N}/u.test(before) && /\p{N}/u.test(after);
    const opens = !glob && !suffix && after !== '' && !/[\s,;)\]}]/.test(after);
    const closes = !glob && !prefix && !product && /\S/.test(before);
    return { at, size: stars.length, opens, closes, paired: 0, followsWord, precedesWord, startsExponent, lastSpace };
  });
}

function mayPair(opener: StarRun, closer: StarRun): boolean {
  if (opener.size === 2 && closer.size === 1) return false;
  const embedded = opener.size > 1 && opener.followsWord && closer.precedesWord;
  return !embedded || (!opener.startsExponent && closer.lastSpace < opener.at);
}

/** Pairs runs that close with the runs still waiting before them, nearest first, star by star. */
function pairStarRuns(runs: readonly StarRun[]): void {
  const waiting: StarRun[] = [];
  for (const run of runs) {
    while (run.closes && run.paired < run.size && waiting.length > 0) {
      const opener = waiting[waiting.length - 1]!;
      if (!mayPair(opener, run)) break;
      const count = Math.min(run.size - run.paired, opener.size - opener.paired);
      run.paired += count;
      opener.paired += count;
      if (opener.paired === opener.size) waiting.pop();
    }
    if (run.opens && run.paired < run.size) waiting.push(run);
  }
}

/** Stars escaped where they cannot pair up into emphasis: a run none of whose stars found a partner is escaped whole. */
export function starsEscapedWhereLoose(source: string): string {
  const text = protectPaths(source);
  if (!text.includes('*')) return text;
  const runs = starRuns(text);
  pairStarRuns(runs);
  const loose = new Map(runs.filter((run) => run.paired === 0).map((run) => [run.at, run.size]));
  let written = '';
  for (let at = 0; at < text.length; at++) {
    const size = loose.get(at);
    if (size === undefined) written += text[at];
    else {
      written += '\\*'.repeat(size);
      at += size - 1;
    }
  }
  return written;
}
