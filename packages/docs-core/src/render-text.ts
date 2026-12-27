/** The live views of a CSV or Markdown block, as HTML built from escaped text (nothing in the source runs). */
import { csvRows } from './csv-cells.ts';
import { type ListItem, itemIn, taskIn } from './list-line.ts';

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A CSV block as a table; its first row is the header. Empty when there is nothing to show. */
export function csvToHtml(source: string): string {
  const rows = csvRows(source);
  if (!rows.length) return '';
  const width = Math.max(...rows.map(row => row.length));
  const [head, ...body] = rows.map((row, at) => {
    const tag = at ? 'td' : 'th';
    return `<tr>${Array.from({ length: width }, (_, column) => `<${tag}>${escapeHtml(row[column]?.text ?? '')}</${tag}>`).join('')}</tr>`;
  });
  return `<table><thead>${head}</thead><tbody>${body.join('')}</tbody></table>`;
}

const raw = String.raw;

/**
 * Emphasis reads `*` as a mark only where nobody multiplies or marks a footnote with it. Not after a number, currency
 * or closing bracket with a number behind it (`2x*3`), not between a letter and a letter with another `*` further on
 * (`a*b + c *d`), and not where it ends a word before punctuation (`price*, `).
 */
const PRODUCT = raw`[\p{LC}\p{N}\p{Sc})%°]\*[-\u2212.(\p{Sc}]{0,3}\p{Nd}`;
const TIMES_LETTER = raw`[\p{sc=Latn}\p{Nd}]\*\p{LC}`;
const VARIABLES = raw`${TIMES_LETTER}[^*]*\s\*`;
const FOOTNOTE = raw`[\p{L}\p{M}\p{N}%]\*(?:[,;:)\uff0c\u3001\u060c]|\.\s)`;
const EMPHASIS = new RegExp(raw`(^|(?!${PRODUCT})(?!${VARIABLES})(?!${FOOTNOTE})[^*])\*([^*\s][^*]*)\*`, 'gu');
const BETWEEN_DIGITS = /(?<=\p{Nd})\*(?=\p{Nd})/gu;
/** Several terms in a row that each open with a `*` before a number: `*2 … (*3 … *.5`. */
const FIRST_TERM = raw`(?:^|[\s(])\*[\p{Nd}./]`;
const NEXT_TERM = raw`[^*]*[\s(]\*(?=\p{Nd}|\.\p{L}| \*)`;
const STARRED_TERMS = new RegExp(`${FIRST_TERM}(?:${NEXT_TERM})+`, 'gu');
/** Stands for a `*` that is none of Markdown's; escaped text holds no `<`. */
const STAR = '<star>';

const OPENS_PRODUCT = new RegExp(`^${TIMES_LETTER}`, 'u');
/** The last factor: a letter, number or dollar after the mark, or a bracket after a number and the mark. */
const CLOSES_PRODUCT = [/\*[$\p{Nd}\p{LC}]/u, /\p{Nd}\*\(/u];
const ONLY_LETTERS = /^[\p{L}\p{M}\p{No}]*$/u;

/** `a*b*c` between letters and numbers, with something other than letters between the marks, is a product too. */
function isProduct(whole: string, inside: string, after: string): boolean {
  if (ONLY_LETTERS.test(inside) || !OPENS_PRODUCT.test(whole)) return false;
  const end = whole.slice(-2) + after;
  return CLOSES_PRODUCT.some(close => close.test(end));
}

/** Words between two marks on each side, as in `~~this~~`. */
const doubled = (mark: string): RegExp => new RegExp(`[${mark}]{2}([^${mark}]+)[${mark}]{2}`, 'g');
const STRUCK = doubled('~');
const BOLD = doubled('*');

/** An address may hold brackets in pairs, and a `]` that opens no other address. */
const ADDRESS = raw`(?:(?:[^()\s\]]|\](?!\()|\([^()\s]*\))+|[^)\s[]+)`;
const LINK = new RegExp(raw`\[([^\]]+)\]\((${ADDRESS})\)`, 'g');
const IN_PAGE = /^#[\w\-.~!$&'()*+,;=:@/?%]{1,256}$/;
const LONGEST_ADDRESS = 8192;

function link(whole: string, label: string, address: string): string {
  if (IN_PAGE.test(address)) return `<a href="${address}">${label}</a>`;
  if (!/^(?:https?:\/\/|mailto:)/i.test(address) || address.length > LONGEST_ADDRESS) return whole;
  return `<a href="${address.replaceAll('\\', '/')}" target="_blank" rel="noopener noreferrer">${label}</a>`;
}

const CODE_AT = '\ue000';

/** Inline Markdown on one line: code, strikethrough, bold, italic, and links to the web, to mail and within the page. */
export function markdownInline(line: string): string {
  const codes: string[] = [];
  const kept = escapeHtml(line).replace(/`([^`]+)`/g, (_, code: string) => `${CODE_AT}${codes.push(code) - 1}${CODE_AT}`);
  return kept
    .replace(BETWEEN_DIGITS, STAR)
    .replace(STARRED_TERMS, terms => terms.replaceAll('*', STAR))
    .replace(STRUCK, '<s>$1</s>')
    .replace(BOLD, '<strong>$1</strong>')
    .replace(EMPHASIS, (whole: string, before: string, inside: string, at: number, text: string) =>
      isProduct(whole, inside, text.charAt(at + whole.length)) ? whole : `${before}<em>${inside}</em>`,
    )
    .replaceAll(STAR, '*')
    .replace(LINK, link)
    .replace(new RegExp(`${CODE_AT}(\\d+)${CODE_AT}`, 'g'), (_, at: string) => (codes[Number(at)] === undefined ? '' : `<code>${codes[Number(at)]}</code>`));
}

const HEADING = /^ {0,3}(?<marks>#{1,6})\s+(?<words>.*)$/;
const RULE = /^\s*(?:-{3,}|\*{3,})\s*$/;
const DIVIDER = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

const isRow = (line: string): boolean => /^\|.*\|$/.test(line.trim());

/** What stands between the bars of a row; its outer bars, where it has them, close no cell. */
function cellsOf(line: string): string[] {
  const cells = line.trim().split(/(?<!\\)\|/);
  if (!cells[0]) cells.shift();
  if (!cells.at(-1)) cells.pop();
  return cells.map(cell => cell.trim().replaceAll('\\|', '|'));
}

const alignOf = (divider: string): string => {
  const side = /^:-+:$/.test(divider) ? 'center' : /^-+:$/.test(divider) ? 'right' : /^:-+$/.test(divider) ? 'left' : '';
  return side && ` style="text-align:${side}"`;
};

/** A table as wide as its header: what a row has beyond it is left out. */
function tableToHtml(header: string, divider: string, rows: readonly string[]): string {
  const columns = cellsOf(header);
  const aligns = cellsOf(divider).map(alignOf);
  const row = (line: string, tag: 'th' | 'td') => {
    const cells = cellsOf(line);
    return `<tr>${columns.map((_, at) => `<${tag}${aligns[at] ?? ''}>${markdownInline(cells[at] ?? '')}</${tag}>`).join('')}</tr>`;
  };
  const body = rows.map(line => row(line, 'td')).join('');
  return `<table><thead>${row(header, 'th')}</thead>${body && `<tbody>${body}</tbody>`}</table>`;
}

interface Item {
  /** Where its opening tag stands in the output. */
  at: number;
  number: string;
  mark: string;
  words: string;
}

interface OpenList {
  tag: 'ul' | 'ol';
  indent: number;
  at: number;
  items: Item[];
}

const LARGEST_NUMBER = 2 ** 31 - 1;
/** A number a page can count to, written without zeros before it. */
const counts = (number: string): boolean => /^[1-9]\d*$/.test(number) && Number(number) <= LARGEST_NUMBER;
/** The start of a date as most of Europe writes it, day first: `1. März`, `1. 5. 2024`. */
const DATE =
  /^\s*(?:\d{1,2}\.\s|(?:januar|jänner|februar|märz|mart?s|april|ma[ij]|ju[nl]i|august|(?:sept|nov|de[zcs])ember|oktober|[a-zä]+kuuta|ledna|února|března|dubna|května|června|července|srpna|září|října|listopadu|prosince)(?!\p{L}))/iu;

/**
 * How a numbered list is numbered by the page itself: `run` counts up from its first number, `ones` writes 1 before
 * every item. Null when only the numbers as written will do, as for a list of dates that all begin with `1.`.
 */
function countOf(items: readonly Item[]): 'run' | 'ones' | null {
  if (!items.every(({ number }) => counts(number))) return null;
  if (items.every(({ number }, at) => !at || Number(number) === Number(items[at - 1]!.number) + 1)) return 'run';
  return items.every(({ number }) => number === '1') && !items.every(({ words }) => DATE.test(words)) ? 'ones' : null;
}

/** Whether `next`, after a gap, goes on with a list that began at `first` and stands at `last`. */
function goesOn(first: string, last: string, next: string): boolean {
  const [from, to, now] = [first, last, next].map(number => (number.length > 15 ? Number.NaN : Number(number))) as [number, number, number];
  return now !== 1 && (from !== 1 || now === to + 1);
}

/** Writes the blocks of a Markdown source one after another, keeping track of the lists that are still open. */
class MarkdownWriter {
  private readonly out: string[] = [];
  private readonly lists: OpenList[] = [];
  private words: string[] = [];

  /** Adds a line of text to the paragraph being written. */
  text(line: string): void {
    this.endLists();
    this.words.push(line);
  }

  block(html: string): void {
    this.endParagraph();
    this.endLists();
    this.out.push(html);
  }

  endParagraph(): void {
    if (this.words.length) this.out.push(`<p>${this.words.map(markdownInline).join('<br>')}</p>`);
    this.words = [];
  }

  item(line: ListItem): void {
    this.endParagraph();
    const { number, close, words } = line;
    const tag = number === null ? 'ul' : 'ol';
    const indent = this.indentOf(line);
    while (this.lists.length && indent < this.lists.at(-1)!.indent - 1) this.endList();
    const list = this.lists.at(-1);
    if (!list || indent >= list.indent + 2) this.startList(tag, indent);
    else if (list.tag === tag) this.out.push('</li>');
    else {
      this.endList();
      this.startList(tag, list.indent);
    }
    if (number !== null) this.lists.at(-1)!.items.push({ at: this.out.length, number, mark: close, words });
    const task = number === null ? taskIn(words) : null;
    this.out.push(task ? '<li class="task">' : '<li>');
    if (task) this.out.push(`<input type="checkbox" disabled${task.done ? ' checked' : ''}>`);
    this.out.push(markdownInline(task?.words ?? words));
  }

  /** After empty lines, only a numbered list that `next` goes on with stays open. */
  gap(next: ListItem | null): void {
    this.endParagraph();
    const number = next?.number ?? null;
    const near = next && number !== null && this.lists.find(list => list.tag === 'ol' && Math.abs(list.indent - this.indentOf(next)) < 2);
    if (!near || !goesOn(near.items[0]!.number, near.items.at(-1)!.number, number!)) this.endLists();
  }

  finish(): string {
    this.endParagraph();
    this.endLists();
    return this.out.join('');
  }

  private indentOf({ indent }: ListItem): number {
    return indent.replaceAll('\t', '    ').length;
  }

  private startList(tag: OpenList['tag'], indent: number): void {
    this.lists.push({ tag, indent, at: this.out.length, items: [] });
    this.out.push(`<${tag}>`);
  }

  private endList(): void {
    const { tag, at, items } = this.lists.pop()!;
    this.out.push(`</li></${tag}>`);
    if (tag === 'ul') return;
    const count = countOf(items);
    if (count) {
      if (count === 'run' && items[0]!.number !== '1') this.out[at] = `<ol start="${items[0]!.number}">`;
      return;
    }
    for (const { at: opened, number, mark } of items) {
      const value = Math.min(Number(number), LARGEST_NUMBER);
      this.out[opened] = `<li value="${value}"${`${value}.` === number + mark ? '' : ` style="list-style-type:'${number}${mark} '"`}>`;
    }
  }

  private endLists(): void {
    while (this.lists.length) this.endList();
  }
}

/** A Markdown block as HTML: headings, rules, quoted lines, nested and task lists, tables and paragraphs. */
export function markdownToHtml(source: string): string {
  const lines = source.split('\n');
  const writer = new MarkdownWriter();
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!;
    const divider = lines[at + 1];
    if (isRow(line) && divider !== undefined && DIVIDER.test(divider)) {
      let end = at + 2;
      while (end < lines.length && isRow(lines[end]!)) end++;
      writer.block(tableToHtml(line, divider, lines.slice(at + 2, end)));
      at = end - 1;
      continue;
    }
    const heading = HEADING.exec(line)?.groups;
    const item = itemIn(line);
    if (heading) {
      const tag = `h${heading.marks!.length}`;
      writer.block(`<${tag}>${markdownInline(heading.words!)}</${tag}>`);
    } else if (RULE.test(line)) writer.block('<hr>');
    else if (line.startsWith('>')) writer.block(`<blockquote>${markdownInline(line.replace(/^>\s?/, ''))}</blockquote>`);
    else if (item) writer.item(item);
    else if (line.trim()) writer.text(line);
    else {
      while (at + 1 < lines.length && !lines[at + 1]!.trim()) at++;
      writer.gap(itemIn(lines[at + 1] ?? ''));
    }
  }
  return writer.finish();
}
