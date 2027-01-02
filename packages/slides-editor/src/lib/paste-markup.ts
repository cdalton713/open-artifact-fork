import { normalizeRuns, parseHtml, type HtmlElement, type HtmlNode, type Marks, type Run } from '@openartifactsai/slides-core';
import { PASTE_LIMITS, pastedAddress, strikeMarks, type PasteLine } from './paste-lines.ts';
import { isRaisedOver, raiseDigits } from './raised-digits.ts';

/** Reads copied markup as lines: what a browser, a word processor or a chat window puts on the clipboard. */

export interface MarkupLines {
  lines: PasteLine[];
  /** Lines with an empty paragraph above them. */
  spaced: Set<PasteLine>;
  /** The tick box in front of a line, which copied text rarely spells. */
  ticks: Map<PasteLine, string>;
}

const words = (list: string): ReadonlySet<string> => new Set(list.split(' '));
const SILENT = words('script style title textarea xmp template noscript svg table');
const LINE_TAGS = words('p div br li ul ol pre blockquote hr section article header footer dt dd figcaption summary h1 h2 h3 h4 h5 h6');
const BLOCK_DISPLAYS = words('block flex grid');
const BULLETS = '\u2022\u25e6\u25aa\u00b7';
/** What word processors draw a bullet with, in their symbol fonts. */
const SYMBOL_BULLETS = `${BULLETS}\u00a7o-\u2013*\u27a2\u2610\uf0b7\uf0a7`;

type NumberStyle = '1' | 'a' | 'A' | 'i' | 'I';
const NUMBER_STYLES: Readonly<Record<string, NumberStyle>> = {
  '1': '1', decimal: '1', a: 'a', A: 'A', i: 'i', I: 'I',
  'lower-alpha': 'a', 'lower-latin': 'a', 'upper-alpha': 'A', 'upper-latin': 'A', 'lower-roman': 'i', 'upper-roman': 'I',
};

/** The letters for one, five and ten of the ones, tens, hundreds and thousands. */
const ROMAN_LETTERS = ['ivx', 'xlc', 'cdm', 'm'];
/** Which of the three a digit from 0 to 9 is written with. */
const ROMAN_DIGITS = ['', '0', '00', '000', '01', '1', '10', '100', '1000', '02'];

const roman = (n: number): string => [...String(n)].map((digit, i, { length }) =>
  ROMAN_DIGITS[Number(digit)]!.replace(/\d/g, (letter) => ROMAN_LETTERS[length - 1 - i]![Number(letter)]!)).join('');

const lettered = (n: number): string => (n > 0 ? lettered(Math.floor((n - 1) / 26)) + String.fromCharCode(97 + ((n - 1) % 26)) : '');

/** `n` as a list of that style counts. */
export function counterText(n: number, style: NumberStyle): string {
  if (style === '1' || n < 1 || n > 3999) return String(n);
  const text = style.toLowerCase() === 'i' ? roman(n) : lettered(n);
  return style === 'A' || style === 'I' ? text.toUpperCase() : text;
}

/** A list the reader is inside of. */
interface OpenList {
  tag: 'ul' | 'ol';
  next: number;
  step: 1 | -1;
  style: NumberStyle | undefined;
}

interface Place {
  marks: Marks;
  /** Its blanks and line ends count. */
  pre: boolean;
  /** Inside `<pre>`, where a bullet is only a character. */
  code: boolean;
  lists: OpenList[];
  heading?: number;
  /** The items of a flex or grid box each take a line. */
  apart: boolean;
}

/** What a line starts with; its words follow. */
type Lead = Omit<PasteLine, 'runs'>;

interface OpenLine {
  lead: Lead;
  runs: Run[];
  tick?: string;
  /** A list paragraph of a word processor, whose marker is in its words. */
  marker?: number;
  /** Its marker is a picture. */
  pictured?: boolean;
  pre: boolean;
  code: boolean;
}

const attribute = (el: HtmlElement, name: string): string | undefined => el.attrs.find((attr) => attr.name === name)?.value ?? undefined;
const lineWords = (runs: readonly Run[]): string => runs.map((run) => run.text).join('');
const whole = (text: string | undefined, digits: number): number | undefined => (text && text.length <= digits && /^\d+$/.test(text) ? Number(text) : undefined);

type Style = Readonly<Record<string, string>>;

/** The inline style of `el`, in lower case. */
function inlineStyle(el: HtmlElement): Style {
  const declarations = (attribute(el, 'style') ?? '').toLowerCase().split(';').map((declaration) => declaration.split(':'));
  return Object.fromEntries(declarations.filter((parts) => parts.length > 1).map(([name = '', ...value]) => [name.trim(), value.join(':').trim()]));
}

/** The marks inside `el`: what its tag and its inline style add or take away. */
function marksIn(el: HtmlElement, style: Style, outside: Marks): Marks {
  const { tag } = el;
  let marks: Marks = { ...outside };
  const weight = style['font-weight'];
  const heavy = weight === undefined ? undefined : weight.startsWith('bold') || Number(weight) >= 600;
  if (heavy ?? (tag === 'b' || tag === 'strong')) marks.b = true;
  else if (heavy === false && (weight === 'normal' || weight === 'lighter' || Number(weight) <= 500)) delete marks.b;
  const slant = style['font-style'];
  if (slant === undefined ? tag === 'i' || tag === 'em' : slant.startsWith('italic') || slant.startsWith('oblique')) marks.i = true;
  else if (slant === 'normal') delete marks.i;
  const line = `${style['text-decoration'] ?? ''} ${style['text-decoration-line'] ?? ''}`;
  if (tag === 'u' || tag === 'ins' || line.includes('underline')) marks.u = true;
  if (tag === 's' || tag === 'del' || tag === 'strike' || line.includes('line-through')) marks = strikeMarks(marks);
  if (tag === 'a') {
    const href = pastedAddress(attribute(el, 'href'));
    if (href) marks.href = href;
  }
  return marks;
}

/** The items a list holds itself, not those of the lists in it. */
function ownItems(nodes: readonly HtmlNode[]): number {
  let count = 0;
  for (const node of nodes) {
    if (node.type !== 'element' || node.tag === 'ul' || node.tag === 'ol') continue;
    count += (node.tag === 'li' ? 1 : 0) + ownItems(node.children);
  }
  return count;
}

const textIn = (node: HtmlNode): string => (node.type === 'text' ? node.value : node.type === 'element' ? node.children.map(textIn).join('') : '');

/** A row that spells one amount in pieces, as price tags do: `$`, `12`, `.50`, `/mo`. */
function spellsAmount(el: HtmlElement, style: Style): boolean {
  if (style.display !== 'flex' || style.gap || style['flex-direction']?.startsWith('column') || style['justify-content']?.startsWith('space')) return false;
  const pieces = el.children.filter((node) => node.type === 'element' || textIn(node).trim()).map(textIn);
  if (pieces.some((piece, i) => i > 0 && /\d$/.test(pieces[i - 1]!) && /^\d/.test(piece))) return false;
  const amount = pieces.join('');
  return /[%\p{Sc}]/u.test(amount) && /^[-+\u2212]?\p{Sc}?\d[\d,]*(\.\d+)?[KMB]?[%\p{Sc}]?(\/\w+)?$/u.test(amount);
}

/** Cuts `count` characters off the front of `runs`. */
function withoutFirst(runs: readonly Run[], count: number): Run[] {
  let left = count;
  return runs.flatMap((run): Run[] => {
    const cut = Math.min(left, run.text.length);
    left -= cut;
    return cut < run.text.length ? [{ ...run, text: run.text.slice(cut) }] : [];
  });
}

/** `runs` without blanks at their ends; `keepIndent` leaves those in front. */
function trimmed(runs: readonly Run[], keepIndent = false): Run[] {
  const text = lineWords(runs);
  const start = keepIndent ? 0 : text.length - text.trimStart().length;
  const out = withoutFirst(runs, start).map((run) => ({ ...run }));
  for (let end = out.at(-1); end; end = out.at(-1)) {
    end.text = end.text.trimEnd();
    if (end.text) break;
    out.pop();
  }
  return out;
}

/** A number a word processor wrote in front of a paragraph: `1.`, `(iv)`, `1.2.3`. */
const WRITTEN_NUMBER = /^(\(?(?:\d+(?:\.\d+)*|[a-z]{1,6})[.)]?)\s+/i;

class MarkupReader {
  readonly lines: PasteLine[] = [];
  readonly spaced = new Set<PasteLine>();
  readonly ticks = new Map<PasteLine, string>();
  private line: OpenLine | undefined;
  private gap = false;
  private room = 4 * PASTE_LIMITS.text;

  private readonly withAlts: boolean;

  constructor(withAlts: boolean) {
    this.withAlts = withAlts;
  }

  read(nodes: readonly HtmlNode[], place: Place): void {
    for (const node of nodes) {
      if (node.type === 'text') this.say(node.value, place);
      else if (node.type === 'element') this.element(node, place);
    }
  }

  private startLine(lead: Lead, place: Place, more?: Partial<OpenLine>): void {
    this.endLine();
    this.line = { lead, runs: [], pre: place.pre, code: place.code, ...more };
  }

  endLine(): void {
    const { line } = this;
    this.line = undefined;
    if (!line) return;
    const runs = trimmed(line.runs, line.pre).map(({ text: said, marks }): Run => ({ text: said, marks: marks?.href ? { ...marks, u: undefined } : marks }));
    const text = lineWords(runs);
    if (!text.trim()) return;
    const done = this.finished(line, runs, text);
    this.lines.push(done);
    if (this.gap) this.spaced.add(done);
    this.gap = false;
    if (line.tick) this.ticks.set(done, line.tick);
  }

  /** The line with a bullet or number typed into its words read as its marker. */
  private finished(line: OpenLine, runs: Run[], text: string): PasteLine {
    const { lead, marker } = line;
    if (marker !== undefined) {
      const symbol = SYMBOL_BULLETS.includes(text[0]!) && /^\s/.test(text.slice(1));
      if (symbol || line.pictured) return { runs: symbol ? trimmed(withoutFirst(runs, 1)) : runs, list: 'ul', level: marker };
      const number = WRITTEN_NUMBER.exec(text);
      return number ? { runs: trimmed(withoutFirst(runs, number[0].length)), list: 'ol', level: marker, label: number[1]! } : { runs };
    }
    if (!lead.list && !lead.heading && !line.code && BULLETS.includes(text[0]!)) {
      const after = text[1] === '\ufe0e' ? 2 : 1;
      if (/^\s+\S/.test(text.slice(after)) || (text[0] === '\u2022' && /^\p{L}/u.test(text.slice(1)))) {
        return { runs: trimmed(withoutFirst(runs, after)), list: 'ul', level: 0 };
      }
    }
    return { ...lead, runs };
  }

  private say(text: string, place: Place): void {
    if (this.room <= 0) return;
    this.room -= text.length;
    if (place.pre) {
      text.replace(/\r\n?/g, '\n').split('\n').forEach((part, i) => {
        if (i > 0) this.breakLine();
        if (part) this.append(part.replaceAll('\u00a0', ' '), place);
      });
      return;
    }
    const open = this.line ? lineWords(this.line.runs) : '';
    const said = text.replace(/\s+/g, ' ');
    const words = open === '' || /\s$/.test(open) ? said.replace(/^ /, '') : said;
    if (words) this.append(words, place);
  }

  private append(text: string, place: Place): void {
    this.line ??= { lead: place.heading ? { heading: place.heading } : {}, runs: [], pre: place.pre, code: place.code };
    this.line.runs.push({ text, marks: place.marks });
  }

  /** Ends the line at a break; a break on an empty line leaves one blank. */
  private breakLine(): void {
    if (this.line && lineWords(this.line.runs).trim()) this.endLine();
    else this.gap = true;
  }

  private element(el: HtmlElement, place: Place): void {
    const { tag } = el;
    if (SILENT.has(tag)) return;
    if (tag === 'html' || tag === 'body') {
      this.read(el.children, place);
      return;
    }
    if (tag === 'br') {
      this.breakLine();
      return;
    }
    if (tag === 'img') {
      const alt = attribute(el, 'alt')?.trim();
      if (this.withAlts && alt) this.say(alt, { ...place, pre: false });
      if (this.line?.marker !== undefined && !lineWords(this.line.runs).trim()) this.line.pictured = true;
      return;
    }
    const style = inlineStyle(el);
    const space = style['white-space'];
    const inside: Place = {
      ...place,
      marks: marksIn(el, style, place.marks),
      pre: space === undefined ? place.pre || tag === 'pre' : !['normal', 'nowrap'].includes(space),
      code: place.code || tag === 'pre',
      apart: ['flex', 'grid'].includes(style.display ?? '') && !spellsAmount(el, style),
    };
    if (tag === 'ul' || tag === 'ol') this.list(el, style, inside);
    else if (tag === 'li') this.item(el, style, inside);
    else if (LINE_TAGS.has(tag)) this.block(el, style, inside);
    else if (place.apart || BLOCK_DISPLAYS.has(style.display ?? '')) this.looseBlock(el, inside, place);
    else if (tag === 'sup' || style['vertical-align'] === 'super') this.raised(el, inside);
    else this.read(el.children, inside);
  }

  private block(el: HtmlElement, style: Style, inside: Place): void {
    const rank = /^h([1-6])$/.exec(el.tag)?.[1] ?? (attribute(el, 'role') === 'heading' ? (attribute(el, 'aria-level') ?? '2') : undefined);
    const heading = rank === undefined ? inside.heading : Math.min(3, whole(rank, 1) || 2);
    const place = { ...inside, ...(heading && { heading }) };
    // The first paragraph of a list item goes on its marker's line.
    const fresh = this.line?.lead.list !== undefined && this.line.runs.length === 0 && heading === undefined;
    if (!fresh) this.endLine();
    else this.line!.pre = place.pre;
    const level = /level(\d+)/.exec(style['mso-list'] ?? '')?.[1];
    if (level) this.startLine({}, place, { marker: Number(level) - 1 });
    const before = this.lines.length;
    this.read(el.children, place);
    const empty = this.lines.length === before && !this.line?.runs.length;
    if (empty && el.tag === 'p') this.gap = true;
    if (!(fresh && empty)) this.endLine();
  }

  /** A box in a line of text: words of their own, unless they belong to the marker or heading before them. */
  private looseBlock(el: HtmlElement, inside: Place, outside: Place): void {
    const holds = (): boolean => {
      const text = this.line ? lineWords(this.line.runs).trim() : '';
      return this.line !== undefined && (this.line.lead.list !== undefined || this.line.lead.heading !== undefined || this.line.marker !== undefined || (text.length === 1 && BULLETS.includes(text)));
    };
    const part = (): void => {
      if (holds()) this.say(' ', { ...outside, pre: false });
      else this.endLine();
    };
    part();
    this.read(el.children, inside);
    part();
  }

  private raised(el: HtmlElement, inside: Place): void {
    const from = this.line?.runs.length ?? 0;
    const line = this.line;
    const before = lineWords(line?.runs ?? []).at(-1) ?? '';
    this.read(el.children, inside);
    if (!line || this.line !== line) return;
    const raised = line.runs.slice(from);
    if (isRaisedOver(before, lineWords(raised))) line.runs.splice(from, raised.length, ...raised.map((run) => ({ ...run, text: raiseDigits(run.text) })));
  }

  private list(el: HtmlElement, style: Style, inside: Place): void {
    const reversed = attribute(el, 'reversed') !== undefined || el.attrs.some((attr) => attr.name === 'reversed');
    const start = attribute(el, 'start');
    const first = start !== undefined && /^\d{1,6}$/.test(start.trim()) ? Number(start) : reversed ? ownItems(el.children) : 1;
    this.endLine();
    const list: OpenList = { tag: el.tag as 'ul' | 'ol', next: first, step: reversed ? -1 : 1, style: numberStyle(el, style) };
    this.read(el.children, { ...inside, lists: [...inside.lists, list] });
    this.endLine();
  }

  private item(el: HtmlElement, style: Style, inside: Place): void {
    const list = inside.lists.at(-1);
    const said = whole(attribute(el, 'data-aria-level') ?? attribute(el, 'aria-level'), 2) ?? 0;
    const indent = whole(attribute(el, 'data-stringify-indent'), 2);
    const level = Math.max(1, inside.lists.length, said, indent === undefined ? 0 : indent + 1) - 1;
    const checked = attribute(el, 'data-checked');
    const tick = checked === 'true' ? '[x] ' : checked === 'false' ? '[ ] ' : undefined;
    if (list?.tag !== 'ol') this.startLine({ list: 'ul', level }, inside, { tick });
    else {
      const number = whole(attribute(el, 'value'), 6) ?? list.next;
      list.next = number + list.step;
      const counted = numberStyle(el, style) ?? list.style;
      const written = attribute(el, 'data-listid') !== undefined || style['mso-list'] !== undefined;
      const label = counted && (counted !== '1' || written) ? { label: `${counterText(number, counted)}.` } : {};
      this.startLine({ list: 'ol', level, number, ...label }, inside, { tick });
    }
    this.read(el.children, inside);
    this.endLine();
  }
}

/** The way a list or an item of it says to count. */
function numberStyle(el: HtmlElement, style: Style): NumberStyle | undefined {
  const type = attribute(el, 'type');
  const named = style['list-style-type'] ?? style['list-style']?.split(/\s+/).find((word) => word in NUMBER_STYLES);
  return NUMBER_STYLES[named ?? ''] ?? (type && type.length === 1 ? NUMBER_STYLES[type] : undefined);
}

/**
 * The lines of `html`. `withAlts` reads pictures as the words that describe them; `apart` gives every outermost box a
 * line of its own, as the items of a flex box are copied without the box.
 */
export function linesOfMarkup(html: string, withAlts: boolean, apart = false): MarkupLines {
  const reader = new MarkupReader(withAlts);
  reader.read(parseHtml(html), { marks: {}, pre: false, code: false, lists: [], apart });
  reader.endLine();
  for (const line of reader.lines) line.runs = normalizeRuns(line.runs);
  return { lines: reader.lines, spaced: reader.spaced, ticks: reader.ticks };
}
