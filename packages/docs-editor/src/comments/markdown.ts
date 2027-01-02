import { mayStartMention, mentionSource } from './mentions.ts';

export type MdInline =
  | { t: 'text'; text: string }
  | { t: 'mention'; text: string }
  | { t: 'code'; text: string }
  | { t: 'em' | 'strong' | 'del'; c: MdInline[] }
  | { t: 'link'; href: string; c: MdInline[] };

export type MdBlock =
  | { t: 'p'; c: MdInline[] }
  | { t: 'h'; level: number; c: MdInline[] }
  | { t: 'code'; text: string; lang: string }
  | { t: 'quote'; c: MdBlock[] }
  | { t: 'list'; ordered: boolean; start: number; items: MdBlock[][]; /** Each item's number as typed, where they do not simply count up. */ numbers?: number[] }
  | { t: 'hr' }
  /** Empty lines a person left between two blocks. */
  | { t: 'blank'; n: number };

/** Past these a comment is drawn as plain text. */
export const COMMENT_MARKDOWN_LIMITS = {
  /** Characters of text. */
  length: 20_000,
  /** Blocks or inline marks inside each other. */
  depth: 50,
  /** Emphasis delimiter runs in one paragraph (more are left as typed). */
  delimiters: 400,
};

class TooCostly extends Error {}

/**
 * The comment's blocks; `null` when it is too big or nested too deep to draw (show it as plain text).
 * `mentions`: the names an `@name` may be (people and the agent). `typed`: a person wrote it, who may not know Markdown:
 * a backslash may be meant as such (a path, a shrug), `>5` is no quote, and empty lines, indented words and the numbers
 * of a list are kept as they were typed.
 */
export function parseCommentMarkdown(text: string, mentions: readonly string[] = [], typed = false): MdBlock[] | null {
  if (text.length > COMMENT_MARKDOWN_LIMITS.length || nestedTooDeep(text)) return null;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const context: Context = { mentions: mentionPattern(mentions), typed, blanks: typed };
  try {
    return parseBlocks(lines, 0, context);
  } catch (error) {
    if (error instanceof TooCostly) return null;
    throw error;
  }
}

/** The blocks are one paragraph: the text can be drawn inline (folded by lines like plain text). */
export function inlineOnly(blocks: readonly MdBlock[]): MdInline[] | null {
  return blocks.length === 1 && blocks[0]!.t === 'p' ? blocks[0]!.c : blocks.length === 0 ? [] : null;
}

/** The address a link may open: http(s), mailto and tel; `www.` gets `http://`. Anything else is not a link. */
export function safeHref(url: string): string | null {
  const href = url.trim();
  if (/[\u0000-\u001f\u007f\s\\]/.test(href)) return null;
  if (/^www\./i.test(href)) return `http://${href}`;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1]?.toLowerCase();
  if (scheme === 'http' || scheme === 'https') return /^https?:\/\/[^/?#\s]/i.test(href) ? href : null;
  if (scheme === 'mailto' || scheme === 'tel') return href.length > scheme.length + 1 ? href : null;
  return null;
}

function nestedTooDeep(text: string): boolean {
  return text.split(/[\n\r]/).some(line => (line.match(/>|(?:[-+*]|\d[.)])(?=[ \t])/g)?.length ?? 0) >= 50 || /^(?:[ >]{0,3}\t|[ >]{4}){25}/.test(line));
}

interface Context {
  mentions: RegExp | null;
  typed: boolean;
  /** The empty lines between blocks are shown (a person's, outside a quote). */
  blanks: boolean;
  /** The blocks start right under a line of words, where `3. x` does not start a list. */
  underWords?: boolean;
}

/** `@name` at the start of the rest of a text, for the names given (longest first, as splitMentions does). */
function mentionPattern(names: readonly string[]): RegExp | null {
  const source = mentionSource(names);
  return source ? new RegExp(`^${source}`, 'iu') : null;
}

// ---- blocks ------------------------------------------------------------------------------------------------------

const FENCE = /^( {0,3})(`{3,}|~{3,})[ \t]*([^`]*)$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/** Under a paragraph's lines it makes them a heading. */
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
/** What follows a `>` that compares: `>5`, `>= -$3`, `>.5`. */
const COMPARED = /^(?:= ?)?[-+~−≈]?[£$€]?\.?\p{Nd}/u;
const ITEM = /^( {0,3})([-+*]|(\d{1,9})([.)]))(?:([ \t]+)(.*))?$/;

const isBlank = (line: string) => /^[ \t]*$/.test(line);
const expandTabs = (line: string) => line.replace(/^[ \t]+/, lead => lead.replace(/\t/g, '    '));
const indentOf = (line: string) => /^ */.exec(expandTabs(line))![0].length;

interface Item {
  ordered: boolean;
  /** The marker's kind: `-`, `+`, `*`, `.` or `)`. */
  kind: string;
  n: number;
  /** Where the item's own text starts: continuation lines indented this far belong to it. */
  content: number;
  rest: string;
}

/** A list item's first line; one that would break a paragraph must have text, and an ordered one start at 1. */
function listItem(line: string, interrupting: boolean): Item | null {
  if (RULE.test(line)) return null;
  const match = ITEM.exec(expandTabs(line));
  if (!match) return null;
  const [, lead = '', marker = '', number, delimiter = '', gap = '', rest = ''] = match;
  if (gap === '' && rest !== '') return null;
  if (interrupting && (rest.trim() === '' || (number !== undefined && Number(number) !== 1))) return null;
  const pad = gap.length > 4 || rest === '' ? 1 : gap.length;
  return {
    ordered: number !== undefined,
    kind: number !== undefined ? delimiter : marker,
    n: number !== undefined ? Number(number) : 1,
    content: lead.length + marker.length + pad,
    rest: ' '.repeat(Math.max(0, gap.length - pad)) + rest,
  };
}

function fence(line: string): { indent: number; ch: string; n: number; lang: string } | null {
  const match = FENCE.exec(line);
  if (!match) return null;
  const [, indent = '', marks = '', info = ''] = match;
  return { indent: indent.length, ch: marks[0]!, n: marks.length, lang: info.trim().split(/\s+/)[0] ?? '' };
}

/** The line that ends a block of code. */
const closing = (open: { ch: string; n: number }) => new RegExp(`^ {0,3}${open.ch}{${open.n},}[ \\t]*$`);

/** Whether a line starts a quote; one a person typed as "more than 5" does not. */
const opensQuote = (line: string, typed: boolean): boolean => QUOTE.test(line) && !(typed && COMPARED.test(line.slice(line.indexOf('>') + 1)));

/** Whether a line starts a block that ends the paragraph before it. */
function breaksParagraph(line: string, typed: boolean): boolean {
  return fence(line) !== null || RULE.test(line) || HEADING.test(line) || opensQuote(line, typed) || listItem(line, true) !== null;
}

/** Whether a line of a quote ends in the words of a paragraph, which a line without its `>` may go on with. */
function endsInWords(line: string): boolean {
  let rest = line;
  for (;;) {
    if (QUOTE.test(rest)) rest = rest.replace(QUOTE, '');
    else {
      const item = listItem(rest, false);
      if (!item) return !isBlank(rest) && !HEADING.test(rest) && !RULE.test(rest) && !fence(rest);
      rest = item.rest;
    }
  }
}

/** A line that goes on with a quote's or an item's words, not read as the underline of a heading there. */
const goesOn = (line: string): string => (UNDERLINE.test(line) ? `    ${line}` : line);

/** Adds a block after `blank` empty lines; two paragraphs with their empty lines shown are one run of text. */
function add(out: MdBlock[], block: MdBlock, blank: number, context: Context): void {
  const last = out.at(-1);
  if (context.blanks && last?.t === 'p' && block.t === 'p') last.c = merge([...last.c, { t: 'text', text: '\n'.repeat(blank + 1) }, ...block.c], 0);
  else {
    if (context.blanks && last && blank > 0) out.push({ t: 'blank', n: blank });
    out.push(block);
  }
}

function parseBlocks(lines: readonly string[], depth: number, context: Context): MdBlock[] {
  if (depth > COMMENT_MARKDOWN_LIMITS.depth) throw new TooCostly();
  const out: MdBlock[] = [];
  let at = 0;
  let blank = 0;
  const push = (block: MdBlock) => {
    add(out, block, blank, context);
    blank = 0;
  };
  const underWords = () => blank === 0 && (out.length ? out.at(-1)!.t === 'p' : context.underWords);
  while (at < lines.length) {
    const line = lines[at]!;
    if (isBlank(line)) {
      blank++;
      at++;
      continue;
    }
    const open = fence(line);
    if (open) {
      const body: string[] = [];
      at++;
      const close = closing(open);
      while (at < lines.length && !close.test(lines[at]!)) {
        const inner = lines[at]!;
        body.push(inner.slice(Math.min(open.indent, indentOf(inner))));
        at++;
      }
      at++;
      push({ t: 'code', text: body.join('\n'), lang: open.lang });
      continue;
    }
    if (!context.typed && indentOf(line) >= 4) {
      const body: string[] = [];
      for (; at < lines.length && (isBlank(lines[at]!) || indentOf(lines[at]!) >= 4); at++) body.push(expandTabs(lines[at]!).slice(4));
      push({ t: 'code', text: body.join('\n').replace(/\n[ \n]*$/, ''), lang: '' });
      continue;
    }
    if (RULE.test(line)) {
      push({ t: 'hr' });
      at++;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      push({ t: 'h', level: heading[1]!.length, c: parseInline(heading[2] ?? '', depth, context) });
      at++;
      continue;
    }
    if (opensQuote(line, context.typed)) {
      const inner: string[] = [];
      let inFence: RegExp | null = null;
      for (; at < lines.length; at++) {
        const next = lines[at]!;
        if (!QUOTE.test(next)) {
          if (inFence || isBlank(next) || breaksParagraph(next, context.typed) || !endsInWords(inner.at(-1) ?? '')) break;
          inner.push(goesOn(next));
          continue;
        }
        const quoted = next.replace(QUOTE, '');
        const mark: ReturnType<typeof fence> = inFence ? null : fence(quoted);
        if (inFence?.test(quoted)) inFence = null;
        else if (mark) inFence = closing(mark);
        inner.push(quoted);
      }
      push({ t: 'quote', c: parseBlocks(inner, depth + 1, { ...context, blanks: false, underWords: underWords() }) });
      continue;
    }
    const first = listItem(line, out.length === 0 && blank === 0 && context.underWords === true);
    if (first) {
      const list = parseList(lines, at, first, depth, { ...context, underWords: underWords() });
      push(list.block);
      at = list.end;
      blank = list.blank;
      continue;
    }
    const paragraph = [line];
    for (at++; at < lines.length && !isBlank(lines[at]!) && !UNDERLINE.test(lines[at]!) && !breaksParagraph(lines[at]!, context.typed); at++) paragraph.push(lines[at]!);
    const words = parseInline(paragraph.join('\n').replace(/^[ \t]+/, ''), depth, context);
    if (UNDERLINE.test(lines[at] ?? '')) push({ t: 'h', level: lines[at++]!.includes('=') ? 1 : 2, c: words });
    else push({ t: 'p', c: words });
  }
  return out;
}

/** A list from its first item at `start`, the line after it, and how many empty lines lie before that. */
function parseList(lines: readonly string[], start: number, first: Item, depth: number, context: Context): { block: MdBlock; end: number; blank: number } {
  const items: MdBlock[][] = [];
  const numbers: number[] = [];
  let item: Item | null = first;
  let at = start;
  let blank = 0;
  while (item) {
    const current: Item = item;
    const body = [current.rest];
    let next: Item | null = null;
    blank = 0;
    for (at++; at < lines.length; at++) {
      const line = lines[at]!;
      if (isBlank(line)) {
        blank++;
        body.push('');
        continue;
      }
      const indent = indentOf(line);
      // An item without words ends at an empty line.
      if (indent >= current.content && !(blank > 0 && isBlank(current.rest) && body.length === blank + 1)) {
        body.push(expandTabs(line).slice(current.content));
        blank = 0;
        continue;
      }
      const sibling = listItem(line, false);
      if (sibling && sibling.ordered === first.ordered && sibling.kind === first.kind) next = sibling;
      else if (blank === 0 && !sibling && !breaksParagraph(line, context.typed) && endsInWords(body[body.length - 1]!)) {
        // A lazy line: the paragraph of the item goes on.
        body.push(goesOn(line.trimStart()));
        continue;
      }
      break;
    }
    while (body.length && isBlank(body[body.length - 1]!)) body.pop();
    const blocks = parseBlocks(body, depth + 1, items.length ? { ...context, underWords: false } : context);
    // The empty lines before the next item; an item without words has its own line besides.
    if (next && blank > 0 && context.blanks) blocks.push({ t: 'blank', n: blank + (blocks.length ? 0 : 1) });
    items.push(blocks);
    numbers.push(current.n);
    item = next;
  }
  const counted = numbers.every(n => n === 1) || numbers.every((n, index) => n === first.n + index);
  return { block: { t: 'list', ordered: first.ordered, start: first.n, items, ...(context.typed && first.ordered && !counted ? { numbers } : {}) }, end: at, blank };
}

// ---- inline ------------------------------------------------------------------------------------------------------

interface Delimiter {
  t: 'delim';
  ch: string;
  /** Where the run starts in the text. */
  from: number;
  /** Characters of the run still unmatched. */
  n: number;
  /** The run's length as typed. */
  orig: number;
  open: boolean;
  close: boolean;
}

type Token = MdInline | Delimiter;

const PUNCTUATION = /[\p{P}\p{S}]/u;
const SPACE = /\s/u;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]/u;
const ESCAPABLE = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const GAP = /[ \t]*(\n?)[ \t]*/y;
/** An address in the text ends at a space, a quotation mark or Chinese and Japanese punctuation. */
const BARE_URL = /^(?:https?:\/\/|www\.)[^\s<>"—…、。“-‟〈-】〔-〛〝-〟！-／：-＠［-｀｛-｝｟-､]+/i;
/** A host with Chinese, Japanese, Korean or Thai words right after it, which are not part of the address. */
const HOST_THEN_WORDS = /^((?:https?:\/\/)?(?:[\w-]+\.)*[\w-]+(?::\d+)?)(?:\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}|\p{Script=Thai})[^#./?]*$/iu;
const AUTOLINK = /^<((?:https?|mailto|tel):[^\s<>]*)>/i;

const isSpace = (c: string | undefined) => c === undefined || SPACE.test(c);
const isPunct = (c: string | undefined) => c !== undefined && PUNCTUATION.test(c);

/** Whether a delimiter run between `before` and `after` can open or close emphasis (CommonMark's flanking rules). */
function flanking(ch: string, before: string | undefined, after: string | undefined): { open: boolean; close: boolean } {
  // Next to Chinese, Japanese or Korean text there are no spaces to tell by: only white space keeps a run from flanking.
  const cjk = (before !== undefined && CJK.test(before)) || (after !== undefined && CJK.test(after));
  // Beside a tilde a star or an underscore also flanks (`*~~a~~*b`).
  const beside = (c: string | undefined) => cjk || (ch !== '~' && c === '~');
  const left = !isSpace(after) && (beside(after) || !isPunct(after) || isSpace(before) || isPunct(before));
  const right = !isSpace(before) && (beside(before) || !isPunct(before) || isSpace(after) || isPunct(after));
  if (ch === '_') return { open: left && (!right || isPunct(before)), close: right && (!left || isPunct(after)) };
  return { open: left, close: right };
}

const FACTOR_ENDS = /[\p{Nd})%]/u;
const FACTOR_STARTS = /[\p{Nd}($]/u;
const JOINS_WORDS = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Nd}]/u;

/** Whether a star multiplies: `3*4`, `(1+2)*3`, `10%*$5`. */
const multiplies = (before = '', after = ''): boolean => FACTOR_ENDS.test(before) && FACTOR_STARTS.test(after) && before + after !== '%(';

/** Whether two single stars stand inside words (`a*b c*d`), where only a run of letters between them is emphasis. */
function starsInsideWords(text: string, open: number, close: number): boolean {
  const inner = text.slice(open + 1, close);
  return JOINS_WORDS.test(text[open - 1] ?? '') && JOINS_WORDS.test(text[close + 1] ?? '') && /^\p{LC}/u.test(inner) && inner.replace(/\p{L}|\p{M}|\p{No}/gu, '') !== '';
}

const AMOUNT = /^(?:[A-Z]{1,3}(?=\p{Sc}))?\p{Sc}?\p{Nd}/u;

/** Whether two tildes each say "about" before an amount (`~$5/~$10`), which strikes nothing out. */
const aboutAmounts = (text: string, open: number, close: number): boolean =>
  AMOUNT.test(text.slice(open + 1, close)) && AMOUNT.test(text.slice(close + 1, close + 9)) && /["*,/:_\p{Pd}\p{Pi}\p{Ps}\p{Sm}]/u.test(text[close - 1] ?? '');

/** What tells that a line's backslashes are part of its words: `C:\Users`, `\d+`, `\\server\share`, `com\.example`, `¯\_(ツ)_/¯`. */
const BACKSLASH_MEANT = [/\b[a-z]:\\(?!\\)/i, /(?<!\\)\\(?:\p{L}|\p{N})/u, /(?<!\\|:|\p{L}|\p{N})\\{2}(?:\p{L}|\p{N})/u, /\p{L}\\\.\p{L}/u, /¯\\_/];

/** Where in a typed paragraph a backslash stays before punctuation: on the lines with one that is part of the words. */
function backslashStays(text: string): (at: number) => boolean {
  const ends: number[] = [];
  const meant = text.split('\n').map(line => {
    ends.push((ends.at(-1) ?? 0) + line.length + 1);
    const words = line.replace(/`[^`]*`/g, ' ');
    return BACKSLASH_MEANT.some(sign => sign.test(words));
  });
  if (!meant.includes(true)) return () => false;
  return at => {
    if (!meant[ends.findIndex(end => at < end)]) return false;
    const [before = ' ', mark, after = ''] = [text[at - 1], text[at + 1], text[at + 2]];
    // Even there `a\~b`, `\>` after a space and `\|` are escapes.
    if (mark === '~') return !(/[\p{L}\p{N}_]/u.test(before) && /[\p{L}\p{N}_]/u.test(after));
    if (mark === '>') return !SPACE.test(before);
    return mark !== '|';
  };
}

const LONGEST_SIGNS = 128;

/** The run of underscores around a place, escaped ones included. */
function underscores(text: string, at: number): { from: number; to: number; n: number } {
  let from = at;
  let to = at;
  while (text[from - 1] === '_') from--;
  while (text[to] === '_') to++;
  return { from, to, n: to - from };
}

/** Whether underscores are a place to fill in (`____name____`, `__/__`), which is no bold. */
function blankToFillIn(text: string, opener: Delimiter, closer: Delimiter): boolean {
  const open = underscores(text, opener.from);
  const close = underscores(text, closer.from);
  if (open.n < 2 || close.n < 2) return false;
  if (open.n > 3) return true;
  const inner = text.slice(open.to, close.from);
  if (close.n > 3 && !/^(?:\p{L}|\p{N})/u.test(inner)) return true;
  if (inner.length > LONGEST_SIGNS) return false;
  const onlySigns = /^(?:[\s_/.,:;+=×~"／．，：、～]|\p{Ps}|\p{Pe}|\p{Pi}|\p{Pf}|\p{Pd}|\p{Sc})+$/u.test(inner);
  return onlySigns || /\p{Ps}$/u.test(inner) || (/^[\p{Pe}»]/u.test(inner) && !/\p{L}/u.test(inner));
}

/** A bare URL without the words it touches, the punctuation that ends the sentence around it, nor a closing parenthesis it did not open. */
function trimUrl(found: string): string {
  const url = HOST_THEN_WORDS.exec(found)?.[1] ?? found;
  let end = url.length;
  for (;;) {
    const c = url[end - 1];
    const kept = url.slice(0, end);
    if (c !== undefined && /[?!.,:;*_~'"]/.test(c)) end--;
    else if (c === ')' && kept.split(')').length > kept.split('(').length) end--;
    else return kept;
  }
}

/** A `[label](destination "title")` at `open`: the label's text, the destination and where it ends. */
function linkAt(text: string, open: number): { label: string; href: string; end: number } | null {
  let level = 0;
  let close = -1;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === '`') {
      const run = /^`+/.exec(text.slice(i))![0];
      const end = text.indexOf(run, i + run.length);
      if (end > 0) i = end + run.length - 1;
      continue;
    }
    if (c === '[') level++;
    else if (c === ']' && --level === 0) {
      close = i;
      break;
    }
  }
  if (close < 0 || text[close + 1] !== '(') return null;
  let at = close + 2;
  while (text[at] === ' ' || text[at] === '\t' || text[at] === '\n') at++;
  let href = '';
  if (text[at] === '<') {
    const end = text.indexOf('>', at);
    if (end < 0 || /[\n<]/.test(text.slice(at + 1, end))) return null;
    href = text.slice(at + 1, end);
    at = end + 1;
  } else {
    let parens = 0;
    const from = at;
    for (; at < text.length; at++) {
      const c = text[at]!;
      if (c === '\\' && ESCAPABLE.test(text[at + 1] ?? '')) {
        at++;
        continue;
      }
      if (SPACE.test(c) || c < ' ') break;
      if (c === '(') parens++;
      else if (c === ')') {
        if (parens === 0) break;
        parens--;
      }
    }
    if (parens !== 0) return null;
    href = text.slice(from, at).replace(/\\([!-/:-@[-`{-~])/g, '$1');
  }
  while (text[at] === ' ' || text[at] === '\t' || text[at] === '\n') at++;
  const title = /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\))/.exec(text.slice(at));
  if (title && at > 0 && SPACE.test(text[at - 1]!)) {
    at += title[0].length;
    while (text[at] === ' ' || text[at] === '\t' || text[at] === '\n') at++;
  }
  if (text[at] !== ')') return null;
  return { label: text.slice(open + 1, close), href, end: at + 1 };
}

/** `stays`: whether the backslash at a place is no escape. */
function parseInline(text: string, depth: number, context: Context, inLink = false, stays: (at: number) => boolean = context.typed ? backslashStays(text) : () => false): MdInline[] {
  if (depth > COMMENT_MARKDOWN_LIMITS.depth) throw new TooCostly();
  const tokens: Token[] = [];
  let run = '';
  let delimiters = 0;
  const flush = () => {
    if (run) tokens.push({ t: 'text', text: run });
    run = '';
  };
  let at = 0;
  while (at < text.length) {
    const ch = text[at]!;
    const before = at > 0 ? text[at - 1] : undefined;
    if (ch === ' ' || ch === '\t' || ch === '\n') {
      // The spaces around a line break, and at the end, are not shown.
      GAP.lastIndex = at;
      const [gap = '', lineEnd] = GAP.exec(text) ?? [];
      at += gap.length;
      run += lineEnd || (at === text.length && !inLink ? '' : gap);
      continue;
    }
    if (ch === '\\' && text[at + 1] === '\n') {
      // At the end of a line it only says that the line ends there.
      if (stays(at)) run += ch;
      at++;
      continue;
    }
    if (ch === '\\' && ESCAPABLE.test(text[at + 1] ?? '')) {
      run += stays(at) ? text.slice(at, at + 2) : text[at + 1];
      at += 2;
      continue;
    }
    if (ch === '`') {
      const ticks = /^`+/.exec(text.slice(at))![0];
      let close = -1;
      for (let i = text.indexOf(ticks, at + ticks.length); i >= 0; i = text.indexOf(ticks, i + 1)) {
        const length = /^`+/.exec(text.slice(i))![0].length;
        if (length === ticks.length && text[i - 1] !== '`') {
          close = i;
          break;
        }
        i += length - 1;
      }
      if (close < 0) {
        run += ticks;
        at += ticks.length;
        continue;
      }
      let code = text.slice(at + ticks.length, close).replace(/\n/g, ' ');
      if (code.length > 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') code = code.slice(1, -1);
      flush();
      tokens.push({ t: 'code', text: code });
      at = close + ticks.length;
      continue;
    }
    if (ch === '<') {
      const auto = AUTOLINK.exec(text.slice(at));
      const href = auto && !inLink ? safeHref(auto[1]!) : null;
      if (auto && href) {
        flush();
        tokens.push({ t: 'link', href, c: [{ t: 'text', text: auto[1]! }] });
        at += auto[0].length;
        continue;
      }
      run += ch;
      at++;
      continue;
    }
    if (ch === '!' && text[at + 1] === '[') {
      // A picture stays as typed: comments show no images.
      const picture = linkAt(text, at + 1);
      if (picture) {
        run += text.slice(at, picture.end);
        at = picture.end;
        continue;
      }
    }
    if (ch === '[' && !inLink) {
      const link = linkAt(text, at);
      if (link) {
        const href = safeHref(link.href);
        const from = at + 1;
        const label = href ? parseInline(link.label, depth + 1, context, true, inner => stays(from + inner)) : [];
        flush();
        // A link to anywhere else (javascript:, data:, a relative path) stays as typed.
        tokens.push(href ? { t: 'link', href, c: label.length ? label : [{ t: 'text', text: link.href }] } : { t: 'text', text: text.slice(at, link.end) });
        at = link.end;
        continue;
      }
    }
    if ((ch === 'h' || ch === 'H' || ch === 'w' || ch === 'W') && !inLink && (before === undefined || (ch.toLowerCase() === 'h' ? !/[a-z]/i.test(before) : /[\s(*_[\]~]/.test(before)))) {
      const bare = BARE_URL.exec(text.slice(at));
      const url = bare ? trimUrl(bare[0]) : '';
      const href = url && !/^www\.$/i.test(url) && !/^https?:\/\/$/i.test(url) ? safeHref(url) : null;
      if (href) {
        flush();
        tokens.push({ t: 'link', href, c: [{ t: 'text', text: url }] });
        at += url.length;
        continue;
      }
      if (url.includes('\\')) {
        // No address has a backslash: all of it stays as typed.
        run += url;
        at += url.length;
        continue;
      }
    }
    if (ch === '@' && context.mentions && mayStartMention(before)) {
      const mention = context.mentions.exec(text.slice(at));
      if (mention) {
        flush();
        tokens.push({ t: 'mention', text: mention[0] });
        at += mention[0].length;
        continue;
      }
    }
    if (ch === '*' || ch === '_' || ch === '~') {
      const length = /^(\*+|_+|~+)/.exec(text.slice(at))![0].length;
      const f = flanking(ch, before, text[at + length]);
      const times = ch === '*' && length === 1 && multiplies(before, text[at + 1]);
      if ((f.open || f.close) && !times && (ch !== '~' || length <= 2) && delimiters < COMMENT_MARKDOWN_LIMITS.delimiters) {
        flush();
        tokens.push({ t: 'delim', ch, from: at, n: length, orig: length, ...f });
        delimiters++;
      } else run += text.slice(at, at + length);
      at += length;
      continue;
    }
    run += ch;
    at++;
  }
  flush();
  return merge(emphasis(tokens, text), depth);
}

const isDelimiter = (token: Token): token is Delimiter => token.t === 'delim';
const asInline = (token: Token): MdInline => (isDelimiter(token) ? { t: 'text', text: token.ch.repeat(token.n) } : token);

/** Pairs delimiter runs into em, strong and del, CommonMark's way (the rule of three included). */
function emphasis(input: Token[], text: string): MdInline[] {
  // Runs that are a place to fill in: the rest is paired anew without them.
  const blanks = new Set<Delimiter>();
  let tokens = input.map(token => ({ ...token }));
  let at = 0;
  while (at < tokens.length) {
    const closer = tokens[at]!;
    if (!isDelimiter(closer) || !closer.close || closer.n === 0) {
      at++;
      continue;
    }
    let opener = -1;
    for (let i = at - 1; i >= 0; i--) {
      const token = tokens[i]!;
      if (!isDelimiter(token) || token.ch !== closer.ch || !token.open || token.n === 0) continue;
      if (closer.ch === '~') {
        if (token.n === closer.n) opener = i;
        if (opener >= 0) break;
        continue;
      }
      const odd = (token.close || closer.open) && closer.n % 3 !== 0 && (token.n + closer.n) % 3 === 0;
      if (!odd) {
        opener = i;
        break;
      }
    }
    if (opener < 0) {
      at++;
      continue;
    }
    const open = tokens[opener] as Delimiter;
    if (closer.ch === '*' && open.orig === 1 && closer.orig === 1 && starsInsideWords(text, open.from, closer.from)) {
      tokens[opener] = asInline(open);
      tokens[at++] = asInline(closer);
      continue;
    }
    if (closer.ch === '_' && blankToFillIn(text, open, closer)) {
      for (const token of input) if (isDelimiter(token) && (token.from === open.from || token.from === closer.from)) blanks.add(token);
      tokens = input.map(token => (isDelimiter(token) && blanks.has(token) ? asInline(token) : { ...token }));
      at = 0;
      continue;
    }
    if (closer.ch === '~' && closer.n === 1 && aboutAmounts(text, open.from, closer.from)) {
      tokens[opener] = asInline(open);
      tokens[at++] = asInline(closer);
      continue;
    }
    const used = closer.ch === '~' ? closer.n : open.n >= 2 && closer.n >= 2 ? 2 : 1;
    const node: MdInline = { t: closer.ch === '~' ? 'del' : used === 2 ? 'strong' : 'em', c: tokens.slice(opener + 1, at).map(asInline) };
    open.n -= used;
    closer.n -= used;
    const head = open.n > 0 ? opener + 1 : opener;
    const tail = closer.n > 0 ? at : at + 1;
    tokens.splice(head, tail - head, node);
    at = head + 1;
  }
  return tokens.map(asInline);
}

/** Adjacent text runs joined, empty ones dropped; deeper than the limit is too costly. */
function merge(nodes: MdInline[], depth: number): MdInline[] {
  const out: MdInline[] = [];
  for (const node of nodes) {
    if (node.t === 'em' || node.t === 'strong' || node.t === 'del' || node.t === 'link') {
      if (depth > COMMENT_MARKDOWN_LIMITS.depth) throw new TooCostly();
      out.push({ ...node, c: merge(node.c, depth + 1) });
      continue;
    }
    if (node.t === 'text') {
      if (!node.text) continue;
      const last = out[out.length - 1];
      if (last?.t === 'text') {
        out[out.length - 1] = { t: 'text', text: last.text + node.text };
        continue;
      }
    }
    out.push(node);
  }
  return out;
}

/** The text a reader sees, without the marks (for a label or a check). */
export function plainText(nodes: readonly MdInline[]): string {
  return nodes.map(node => (node.t === 'text' || node.t === 'mention' || node.t === 'code' ? node.text : plainText(node.c))).join('');
}
