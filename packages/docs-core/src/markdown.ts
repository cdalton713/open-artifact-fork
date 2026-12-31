/**
 * Markdown in (writes and births) and out (exports, reads in markdown form).
 *
 * In: CommonMark-ish blocks (ATX headings, paragraphs, bullet / ordered / task lists nested by indentation,
 * blockquotes, fenced code, rules, GFM pipe tables) and inline marks (**bold**, *italic*, ~~strike~~, `code`,
 * [links](url), <u>underline</u>, ==highlight==, <span data-text-color="red">a text colour</span>, $formulas$, a
 * trailing backslash or two spaces for a line break). A chip is a `<?oa block KEY?>` token whose definition is `chips[KEY]`: alone on its line a block chip (pending, an empty
 * paragraph, an embed), inside text an inline one (date, mention, dropdown, a link to a tab).
 */
import { BLOB_REF } from './blobs.ts';
import { mediaLabel } from './chip-text.ts';
import { type IdSource, textToInline } from './content.ts';
import { isContents } from './contents.ts';
import { embedOf, embedText, type ExportSource, listStart, spanOf } from './export-source.ts';
import { footnoteAtomKey, footnoteKeyFrom, footnoteNumbers, noteKeyOf } from './footnotes.ts';
import { hostedVideoAttrs, hostedVideoOf, videoStills, youtubeLinkOf } from './hosted-video.ts';
import { drawsAsFormula, type DollarSpan, formulaAt } from './inline-math.ts';
import { fencedCode, type LinePiece, markdownLine } from './markdown-line.ts';
import { type Atom, type Block, footnoteKeyOf, type Inline, type Marks, isAtom, isFormulaMarks, newBlock, textColorOf } from './model.ts';
import { fitTableRow, isLoneLine, type NumberedLine, numberedRuns, onlySigns, type PastedInto, starsEscaped, startsOver, underscoresStay } from './pasted-text.ts';

export type Chip = Record<string, unknown> & { type: string };
export type Chips = Record<string, Chip>;

export class MarkdownError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const CHIP = /<\?oa\s+block\s+([A-Za-z0-9_$:.-]+)\s*\?>/;
const CHIP_LINE = /^\s*<\?oa\s+block\s+([A-Za-z0-9_$:.-]+)\s*\?>\s*$/;

export interface MarkdownContext {
  /** The person writing, for `{"type":"mention","user":"me"}`. */
  me?: { id: string; name?: string; email?: string };
  /** Chip keys → the id each chip got (the ack's `keys`). */
  keys?: Record<string, string>;
  /** A file from elsewhere (import-markdown.ts): entities, bare URLs and the common inline HTML are read as such. */
  lenient?: boolean;
  /** `$…$` stays as it is written, for the page to turn into formulas in a step of its own. */
  keepDollars?: boolean;
  /** Plain text someone pastes, and where it goes in: names, dates and stray bars in it stay what they are (pasted-text.ts). */
  pasted?: PastedInto;
  /** The footnotes a paste holds the notes of: any other `[^1]` in it is words. */
  noted?: ReadonlySet<string>;
  /** Pasted into a table's cell, where a `>` and a line of dashes stay words. */
  inCell?: boolean;
  /** What `![alt](src)` shows, as a `media` atom's attrs; null leaves it a link. A `blob/<id>` needs none of this. */
  image?: (alt: string, src: string) => Record<string, unknown> | null;
  /** The type of the stored file a `blob/<id>` names, so a video written back as `![…](blob/…)` stays a video. */
  mediaType?: (ref: string) => string | null | undefined;
  /** Footnote keys the tab already uses: a `[^1]` in the source gets a key of its own beside them. */
  footnoteKeys?: ReadonlySet<number>;
  /** Shared footnote label ledger across ops of one `applyOps` write, pairing split `[^1]` / `[^1]:` ops. */
  footnoteBatch?: FootnoteBatch;
}

/** A source's footnote labels (`[^1]`, `[^note]`) and the keys they get. */
class FootnoteLabels {
  private keys = new Map<string, number>();
  private taken: Set<number>;
  private onAssign?: (label: string, key: number) => void;
  constructor(taken?: ReadonlySet<number>, preassigned?: ReadonlyMap<string, number>, onAssign?: (label: string, key: number) => void) {
    this.taken = new Set(taken ?? []);
    if (preassigned) for (const [label, key] of preassigned) this.keys.set(label, key);
    this.onAssign = onAssign;
  }
  key(label: string): number {
    let key = this.keys.get(label);
    if (key === undefined) {
      const asNumber = footnoteKeyOf(label);
      key = asNumber !== null && !this.taken.has(asNumber) ? asNumber : footnoteKeyFrom(label, this.taken);
      this.keys.set(label, key);
      this.taken.add(key);
      this.onAssign?.(label, key);
    }
    return key;
  }
}

/**
 * Shared footnote label ledger for one multi-op `applyOps` call. When one op writes `[^1]` without a note and another
 * op in the same write supplies `[^1]: …` (or vice versa), both resolve to the same key. Self-contained ops that carry
 * both `[^1]` and `[^1]: …` still get fresh keys of their own so independent sections can reuse `[^1]` without colliding.
 */
export class FootnoteBatch {
  private taken: Set<number>;
  private unpairedRefs = new Map<string, number>();
  private unpairedNotes = new Map<string, number>();
  constructor(taken?: ReadonlySet<number>) {
    this.taken = new Set(taken ?? []);
  }
  syncTaken(keys?: ReadonlySet<number>): void {
    if (!keys) return;
    for (const key of keys) this.taken.add(key);
  }
  labelsFor(refs: ReadonlySet<string>, notes: ReadonlySet<string>): FootnoteLabels {
    const preassigned = new Map<string, number>();
    for (const label of notes) {
      if (!refs.has(label) && this.unpairedRefs.has(label)) {
        preassigned.set(label, this.unpairedRefs.get(label)!);
        this.unpairedRefs.delete(label);
      }
    }
    for (const label of refs) {
      if (!notes.has(label) && this.unpairedNotes.has(label)) {
        preassigned.set(label, this.unpairedNotes.get(label)!);
        this.unpairedNotes.delete(label);
      }
    }
    return new FootnoteLabels(this.taken, preassigned, (label, key) => {
      this.taken.add(key);
      if (refs.has(label) && !notes.has(label)) this.unpairedRefs.set(label, key);
      else if (notes.has(label) && !refs.has(label)) this.unpairedNotes.set(label, key);
    });
  }
}

/** Scans non-code markdown lines for footnote reference labels (`[^id]`) and note definition labels (`[^id]:`). */
function scanFootnoteLabels(lines: Line[], inlineOnly = false): { refs: Set<string>; notes: Set<string> } {
  const refs = new Set<string>();
  const notes = new Set<string>();
  let fence: { ch: string; len: number } | null = null;
  for (const line of lines) {
    const text = line.text;
    if (!inlineOnly) {
      if (fence) {
        if (new RegExp(`^ *${fence.ch}{${fence.len},}\\s*$`).test(text)) fence = null;
        continue;
      }
      const open = FENCE.exec(text);
      if (open) {
        fence = { ch: open[1]![0]!, len: open[1]!.length };
        continue;
      }
      const note = NOTE.exec(text);
      if (note) {
        notes.add(note[1]!);
        continue;
      }
    }
    // Skip inline code spans and escaped brackets when finding `[^label]` references.
    let index = 0;
    while (index < text.length) {
      const ch = text[index]!;
      if (ch === '\\') {
        index += 2;
        continue;
      }
      if (ch === '`') {
        const ticks = /^`+/.exec(text.slice(index))![0];
        const close = text.indexOf(ticks, index + ticks.length);
        index = close > 0 ? close + ticks.length : index + ticks.length;
        continue;
      }
      if (ch === '[') {
        const ref = FOOTNOTE_REF.exec(text.slice(index));
        if (ref) {
          refs.add(ref[1]!);
          index += ref[0].length;
          continue;
        }
      }
      index++;
    }
  }
  return { refs, notes };
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', copy: '©', reg: '®', trade: '™', laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', middot: '·', times: '×' };
const decodeEntities = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? whole;
    const code = decimal ? Number.parseInt(decimal, 10) : Number.parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
/** The inline HTML a markdown file is likely to hold, as its mark. */
const HTML_MARKS: Record<string, keyof Marks> = { b: 'bold', strong: 'bold', i: 'italic', em: 'italic', s: 'strike', del: 'strike', strike: 'strike', code: 'code' };
/** An address a pasted link may lead to; the brackets of `list[0](x)` are code. */
const LEADS_OUT = /^(?:#|[a-z][a-z\d+.-]*:|blob\/|file\/)/i;
const BARE_URL = /^https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/;

// ---- blocks ----------------------------------------------------------------------------------------------------

interface Line {
  text: string;
  indent: number;
}

const blank = (line: Line | undefined): boolean => !line || line.text.trim() === '';
const expandTabs = (line: string) => line.replace(/^\t+/, tabs => '    '.repeat(tabs.length));
const indentOf = (line: string) => /^ */.exec(line)![0].length;
const LIST_ITEM = /^( *)([-*+]|\d{1,9}[.)])( +|$)(.*)$/;
const FENCE = /^ *(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/;
const HR = /^ {0,3}([-*_])( *\1){2,} *$/;
const HEADING = /^ {0,3}(#{1,6})(?: +(.*?))?(?: +#+)? *$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const TABLE_SEP = /^ *\|? *:?-{1,}:? *(\| *:?-{1,}:? *)*\|? *$/;
/** `<details>`, with its `<summary>` on the same line or not: a toggle, which the page keeps as a bullet that folds. */
const DETAILS_OPEN = /^ {0,3}<details(?:\s[^>]*)?>\s*(.*)$/i;
const DETAILS_CLOSE = /^\s*<\/details>\s*$/i;
const SUMMARY = /^\s*<summary(?:\s[^>]*)?>(.*?)<\/summary>\s*(.*)$/i;
/** `<figure>...</figure>`: a picture (or embed) with its caption paragraphs in one captioned block. */
const FIGURE_OPEN = /^ {0,3}<figure(?:\s[^>]*)?>\s*(.*)$/i;
const FIGURE_CLOSE = /^\s*<\/figure>\s*$/i;
const FIGCAPTION_OPEN = /^ {0,3}<figcaption(?:\s[^>]*)?>\s*(.*)$/i;
const FIGCAPTION_CLOSE = /<\/figcaption>\s*$/i;
/** `[^label]: the note`: a footnote's note, its later lines and paragraphs indented four spaces. */
const NOTE = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)$/;
const FOOTNOTE_REF = /^\[\^([^\]\s]+)\]/;

/** Whether a table starts at `index`: a row of cells over the row of dashes. */
function startsTable(lines: Line[], index: number): boolean {
  const rule = lines[index + 1]?.text;
  return lines[index]!.text.includes('|') && !!rule?.includes('-') && TABLE_SEP.test(rule);
}

export function parseMarkdown(markdown: string, ids: IdSource, chips: Chips = {}, context: MarkdownContext = {}): Block[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n').map(expandTabs).map(text => ({ text, indent: indentOf(text) }));
  let labels: FootnoteLabels;
  if (context.footnoteBatch) {
    context.footnoteBatch.syncTaken(context.footnoteKeys);
    const { refs, notes } = scanFootnoteLabels(lines, false);
    labels = context.footnoteBatch.labelsFor(refs, notes);
  } else {
    labels = new FootnoteLabels(context.footnoteKeys);
  }
  if (context.pasted) context = { ...context, noted: scanFootnoteLabels(lines).notes };
  return new BlockParser(ids, chips, context, labels).blocks(lines);
}

/** Markdown that must stay inline (a replace of chars, an insert inside a line): one paragraph's content. */
export function parseMarkdownInline(markdown: string, ids: IdSource, chips: Chips = {}, context: MarkdownContext = {}): Inline[] {
  const text = markdown.replace(/\r\n?/g, '\n').trim();
  if (/\n\s*\n/.test(text) || /^(#{1,6} |[-*+] |\d+[.)] |> |```|~~~|\|)/m.test(text))
    throw new MarkdownError('markdown_blocks', 'this place takes inline text; to write blocks, target a block (side before/after) or the root');
  let labels: FootnoteLabels;
  if (context.footnoteBatch) {
    context.footnoteBatch.syncTaken(context.footnoteKeys);
    const { refs, notes } = scanFootnoteLabels([{ text, indent: 0 }], true);
    labels = context.footnoteBatch.labelsFor(refs, notes);
  } else {
    labels = new FootnoteLabels(context.footnoteKeys);
  }
  return new InlineParser(ids, chips, context, labels).parse(text);
}

/** A numbered line of a paste, with the lines that go with it. */
interface PastedItem extends NumberedLine {
  sign: string;
  lines: Line[];
}

class BlockParser {
  private ids: IdSource;
  private chips: Chips;
  private context: MarkdownContext;
  /** The lists made of toggles, so the next toggle joins the one just before it. */
  private toggleLists = new WeakSet<Block>();
  private labels: FootnoteLabels;
  /** Whether what a paste starts with is behind. */
  private landed = false;
  /** Of a paste: the number of each list line in it, empty for a bullet. */
  private listLines?: string[];
  /** Of a paste: whether it is one line, which a number in front makes no list. */
  private loneLine = false;
  constructor(ids: IdSource, chips: Chips, context: MarkdownContext, labels: FootnoteLabels) {
    this.ids = ids;
    this.chips = chips;
    this.context = context;
    this.labels = labels;
  }

  private inline(text: string): Inline[] {
    if (this.context.pasted) text = text.split('\n').map(starsEscaped).join('\n');
    return new InlineParser(this.ids, this.chips, this.context, this.labels).parse(text);
  }

  /** A list's line. A paste's `*` on a line of its own is a character. */
  private item(text: string): RegExpExecArray | null {
    const found = LIST_ITEM.exec(text);
    return found && this.context.pasted && text.endsWith(found[2]!) ? null : found;
  }

  private quote(text: string): RegExpExecArray | null {
    return this.context.inCell ? null : QUOTE.exec(text);
  }

  private rule(text: string): boolean {
    return !this.context.inCell && HR.test(text);
  }

  /** A footnote's note: its first line's words, and the lines indented under it (blank lines part its paragraphs). */
  private note(lines: Line[], start: number, out: Block[]): number {
    const match = NOTE.exec(lines[start]!.text)!;
    const key = this.labels.key(match[1]!);
    const paragraphs: string[][] = [[match[2]!.trim()]];
    let index = start + 1;
    while (index < lines.length) {
      const line = lines[index]!;
      if (line.text.trim() === '') {
        const next = lines.slice(index).find(entry => entry.text.trim() !== '');
        if (!next || next.indent < 4) break;
        while (lines[index]!.text.trim() === '') index++;
        paragraphs.push([]);
        continue;
      }
      if (line.indent < 4 && (NOTE.test(line.text) || FENCE.test(line.text) || this.rule(line.text) || HEADING.test(line.text) || this.quote(line.text) || this.item(line.text) || FIGURE_OPEN.test(line.text)))
        break;
      paragraphs.at(-1)!.push(line.text.trim());
      index++;
    }
    for (const body of paragraphs) out.push(this.paragraph(joinLines(body), { footnote: key }));
    return index;
  }

  private paragraph(text: string, attrs?: Record<string, unknown>): Block {
    const block = newBlock('paragraph', this.ids.take(), attrs);
    block.inline = this.inline(this.context.pasted ? text.replace(/[ \t]+/g, ' ') : text);
    return block;
  }

  /** With `opensOnWords` the first line is only words, whatever it looks like: `- 3. März` is no list in a list. */
  blocks(lines: Line[], opensOnWords = false): Block[] {
    const out: Block[] = [];
    if (this.context.pasted && !this.listLines) {
      this.listLines = lines.flatMap(line => this.item(line.text)?.[2] ?? []).map(sign => sign.replace(/\D/g, ''));
      this.loneLine = isLoneLine(lines.map(line => line.text));
    }
    let index = opensOnWords && !blank(lines[0]) ? this.words(lines, 0, out) : 0;
    while (index < lines.length) {
      const line = lines[index]!;
      const text = line.text;
      if (blank(line)) {
        index++;
        continue;
      }
      // A chip alone on its line.
      const chipLine = CHIP_LINE.exec(text);
      if (chipLine) {
        const chip = this.chip(chipLine[1]!);
        if (chip.kind === 'block') {
          out.push(chip.make());
          index++;
          continue;
        }
      }
      if (DETAILS_OPEN.test(text)) {
        index = this.toggle(lines, index, out);
        continue;
      }
      if (FIGURE_OPEN.test(text)) {
        index = this.figure(lines, index, out);
        continue;
      }
      if (NOTE.test(text)) {
        index = this.note(lines, index, out);
        continue;
      }
      const fence = FENCE.exec(text);
      if (fence) {
        const marker = fence[1]!;
        const language = fence[2] || undefined;
        const body: string[] = [];
        index++;
        while (index < lines.length && !new RegExp(`^ *${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`).test(lines[index]!.text)) {
          body.push(lines[index]!.text.slice(Math.min(line.indent, lines[index]!.indent)));
          index++;
        }
        index++;
        const block = newBlock('codeBlock', this.ids.take(), language ? { language } : undefined);
        block.inline = textToInline(body.join('\n'), this.ids);
        out.push(block);
        continue;
      }
      if (this.rule(text)) {
        out.push(newBlock('horizontalRule', this.ids.take()));
        index++;
        continue;
      }
      const heading = HEADING.exec(text);
      if (heading) {
        out.push(this.paragraph(heading[2] ?? '', { heading: heading[1]!.length }));
        index++;
        continue;
      }
      if (this.quote(text)) {
        const inner: Line[] = [];
        while (index < lines.length && !blank(lines[index]) && (this.quote(lines[index]!.text) || (inner.length && !this.context.pasted))) {
          const quoted = this.quote(lines[index]!.text);
          if (!quoted && (this.item(lines[index]!.text) || HEADING.test(lines[index]!.text) || FENCE.test(lines[index]!.text))) break;
          const body = quoted ? quoted[1]! : lines[index]!.text;
          inner.push({ text: body, indent: indentOf(body) });
          index++;
        }
        const quote = newBlock('blockquote', this.ids.take());
        quote.children = this.blocks(inner);
        if (!quote.children.length) quote.children.push(newBlock('paragraph', this.ids.take()));
        out.push(quote);
        continue;
      }
      if (startsTable(lines, index)) {
        const rows: string[][] = [splitRow(text)];
        const columns = this.context.pasted && splitRow(lines[index + 1]!.text).every(cell => cell.includes('---')) ? rows[0]!.length : undefined;
        const aligns = splitRow(lines[index + 1]!.text).map(cell => (/^:-+:$/.test(cell) ? 'center' : /^-+:$/.test(cell) ? 'right' : undefined));
        index += 2;
        while (index < lines.length && !blank(lines[index]) && lines[index]!.text.includes('|')) {
          rows.push(splitRow(lines[index]!.text, columns));
          index++;
        }
        out.push(this.table(rows, aligns));
        continue;
      }
      const item = this.item(text);
      if (item) {
        const consumed = this.list(lines, index, out);
        index = consumed;
        continue;
      }
      index = this.words(lines, index, out);
    }
    return out;
  }

  /** A paragraph: lines until a blank line or another block starts. */
  private words(lines: Line[], start: number, out: Block[]): number {
    const body = [lines[start]!.text.trim()];
    let index = start + 1;
    while (index < lines.length) {
      const next = lines[index]!;
      if (
        blank(next) ||
        FENCE.test(next.text) ||
        this.rule(next.text) ||
        HEADING.test(next.text) ||
        this.quote(next.text) ||
        this.item(next.text) ||
        CHIP_LINE.test(next.text) ||
        DETAILS_OPEN.test(next.text) ||
        FIGURE_OPEN.test(next.text) ||
        NOTE.test(next.text) ||
        (this.context.pasted && startsTable(lines, index))
      )
        break;
      body.push(next.text.replace(/^ +/, ''));
      index++;
    }
    out.push(this.paragraph(joinLines(body)));
    return index;
  }

  /** A `<details>` up to its own `</details>`: one toggle, its summary the first line and the rest its body. */
  private toggle(lines: Line[], start: number, out: Block[]): number {
    let rest = DETAILS_OPEN.exec(lines[start]!.text)![1] ?? '';
    let index = start + 1;
    let title = '';
    const body: Line[] = [];
    const takeSummary = (text: string): string | null => {
      const summary = SUMMARY.exec(text);
      if (!summary) return null;
      title = summary[1] ?? '';
      return summary[2] ?? '';
    };
    let titled = false;
    const after = rest ? takeSummary(rest) : null;
    if (after !== null) {
      titled = true;
      rest = after;
    }
    let depth = 1;
    const closes = (text: string) => DETAILS_CLOSE.test(text) || /<\/details>\s*$/i.test(text);
    if (rest && closes(rest)) {
      rest = rest.replace(/<\/details>\s*$/i, '');
      depth = 0;
    }
    if (rest.trim()) body.push({ text: rest, indent: indentOf(rest) });
    while (depth > 0 && index < lines.length) {
      const line = lines[index]!;
      index++;
      if (DETAILS_OPEN.test(line.text)) depth++;
      if (closes(line.text)) {
        depth--;
        if (depth === 0) {
          const before = line.text.replace(/<\/details>\s*$/i, '');
          if (before.trim()) body.push({ text: before, indent: indentOf(before) });
          break;
        }
      }
      if (!titled && depth === 1 && line.text.trim()) {
        const left = takeSummary(line.text);
        if (left !== null) {
          titled = true;
          if (left.trim()) body.push({ text: left, indent: indentOf(left) });
          continue;
        }
      }
      body.push(line);
    }
    const item = newBlock('listItem', this.ids.take(), { toggle: true });
    item.children = [this.paragraph(title.trim()), ...this.blocks(dedent(body))];
    // A toggle joins the toggles before it, and a bulleted list it follows line on line (the way a list prints).
    const last = out[out.length - 1];
    const close = start > 0 && lines[start - 1]!.text.trim() !== '';
    if (last && (this.toggleLists.has(last) || (close && last.type === 'list' && last.attrs?.kind === 'bullet'))) last.children!.push(item);
    else {
      const list = newBlock('list', this.ids.take(), { kind: 'bullet' });
      list.children = [item];
      this.toggleLists.add(list);
      out.push(list);
    }
    return index;
  }

  /** A `<figure>` up to its `</figure>`: a media paragraph or embed followed by caption paragraphs (`<figcaption>` optional). */
  private figure(lines: Line[], start: number, out: Block[]): number {
    let rest = FIGURE_OPEN.exec(lines[start]!.text)![1] ?? '';
    let index = start + 1;
    const raw: Line[] = [];
    const closes = (text: string) => FIGURE_CLOSE.test(text) || /<\/figure>\s*$/i.test(text);
    let closed = false;
    if (rest && closes(rest)) {
      rest = rest.replace(/<\/figure>\s*$/i, '');
      closed = true;
    }
    if (rest.trim()) raw.push({ text: rest, indent: indentOf(rest) });
    while (!closed && index < lines.length) {
      const line = lines[index]!;
      index++;
      if (closes(line.text)) {
        const before = line.text.replace(/<\/figure>\s*$/i, '');
        if (before.trim()) raw.push({ text: before, indent: indentOf(before) });
        closed = true;
        break;
      }
      raw.push(line);
    }
    // Unwrap `<figcaption>...</figcaption>` into separated caption paragraphs so `![img](...)` + `<figcaption>` never merge into one paragraph.
    const body: Line[] = [];
    const pushBlank = () => {
      if (body.length && body.at(-1)!.text !== '') body.push({ text: '', indent: 0 });
    };
    for (const line of dedent(raw)) {
      const open = FIGCAPTION_OPEN.exec(line.text);
      if (open) {
        pushBlank();
        let inner = open[1] ?? '';
        const ends = FIGCAPTION_CLOSE.test(inner);
        if (ends) inner = inner.replace(FIGCAPTION_CLOSE, '');
        if (inner.trim()) body.push({ text: inner.trim(), indent: 0 });
        if (ends) pushBlank();
        continue;
      }
      if (FIGCAPTION_CLOSE.test(line.text)) {
        const before = line.text.replace(FIGCAPTION_CLOSE, '');
        if (before.trim()) body.push({ text: before.trim(), indent: 0 });
        pushBlank();
        continue;
      }
      body.push(line);
    }
    const inner = this.blocks(body);
    const [picture, ...captions] = inner;
    const pictured = picture && (picture.type === 'embed' || (picture.type === 'paragraph' && (picture.inline ?? []).some(item => isAtom(item) && item.atom === 'media')));
    if (pictured && captions.every(caption => caption.type === 'paragraph')) {
      const block = newBlock('figure', this.ids.take());
      block.children = inner;
      out.push(block);
    } else {
      out.push(...inner);
    }
    return index;
  }

  private list(lines: Line[], start: number, out: Block[]): number {
    const first = this.item(lines[start]!.text)!;
    const baseIndent = first[1]!.length;
    const ordered = /\d/.test(first[2]!);
    const task = !this.context.pasted && /^\[[ xX]\]( |$)/.test(first[4] ?? '');
    const kind = task ? 'check' : ordered ? 'ordered' : 'bullet';
    const startNumber = ordered ? Number.parseInt(first[2]!, 10) : 1;
    const list = newBlock('list', this.ids.take(), { kind, ...(ordered && startNumber !== 1 ? { start: startNumber } : {}) });
    const pasted = this.context.pasted && kind === 'ordered' ? { into: this.into(out), items: [] as PastedItem[] } : null;
    let index = start;
    while (index < lines.length) {
      const match = this.item(lines[index]!.text);
      if (!match || match[1]!.length !== baseIndent) break;
      const sameKind = /\d/.test(match[2]!) === ordered;
      if (!sameKind) break;
      if (pasted?.items.length && lines[index - 1]!.text.trim() === '' && startsOver(pasted.items, match[2]!.slice(0, -1))) break;
      let content = match[4] ?? '';
      const contentIndent = match[1]!.length + match[2]!.length + Math.max(1, Math.min(match[3]!.length, 4));
      let checked: boolean | undefined;
      const box = /^\[([ xX])\](?: +|$)(.*)$/.exec(content);
      if (kind === 'check' && box) {
        checked = box[1] !== ' ';
        content = box[2] ?? '';
      }
      const itemLines: Line[] = [{ text: content, indent: 0 }];
      pasted?.items.push({ number: match[2]!.slice(0, -1), words: content, sign: match[2]!, lines: itemLines });
      index++;
      // Continuation: indented lines (nested lists, more paragraphs), and lazy lines of the first paragraph.
      let sawBlank = false;
      while (index < lines.length) {
        const next = lines[index]!;
        if (next.text.trim() === '') {
          sawBlank = true;
          itemLines.push({ text: '', indent: 0 });
          index++;
          continue;
        }
        const nested = next.indent >= Math.min(contentIndent, baseIndent + 2);
        if (nested) {
          const body = next.text.slice(Math.min(next.indent, contentIndent));
          itemLines.push({ text: body, indent: indentOf(body) });
          sawBlank = false;
          index++;
          continue;
        }
        if (
          !sawBlank &&
          !this.context.pasted &&
          !this.item(next.text) &&
          !HEADING.test(next.text) &&
          !FENCE.test(next.text) &&
          !this.quote(next.text) &&
          !this.rule(next.text) &&
          !CHIP_LINE.test(next.text) &&
          !DETAILS_OPEN.test(next.text) &&
          !FIGURE_OPEN.test(next.text)
        ) {
          itemLines.push({ text: next.text.trim(), indent: 0 });
          index++;
          continue;
        }
        break;
      }
      while (itemLines.length && itemLines[itemLines.length - 1]!.text === '') itemLines.pop();
      const listItem = newBlock('listItem', this.ids.take(), kind === 'check' ? { checked: !!checked } : undefined);
      listItem.children = this.blocks(itemLines, !!this.context.pasted);
      // An item starts with a paragraph (the schema): an empty one above an item that opens with a code fence or a quote.
      if (listItem.children[0]?.type !== 'paragraph') listItem.children.unshift(newBlock('paragraph', this.ids.take()));
      list.children!.push(listItem);
      // A blank line followed by something that is not an item of this list ends it.
      if (index < lines.length && lines[index]!.text.trim() === '') {
        let peek = index;
        while (peek < lines.length && lines[peek]!.text.trim() === '') peek++;
        const again = peek < lines.length ? this.item(lines[peek]!.text) : null;
        if (again && again[1]!.length === baseIndent && /\d/.test(again[2]!) === ordered) index = peek;
      }
    }
    // Bullets right under a toggle carry on its list.
    const last = out[out.length - 1];
    const afterToggle = last?.type === 'list' && last.attrs?.kind === 'bullet' && last.children?.at(-1)?.attrs?.toggle === true;
    if (afterToggle && kind === 'bullet' && start > 0 && lines[start - 1]!.text.trim() !== '') last.children!.push(...list.children!);
    else if (pasted) out.push(...this.pastedLists(list, pasted));
    else out.push(list);
    return index;
  }

  /** Where a list goes in: only what a paste starts with joins the line it lands in. */
  private into(out: Block[]): PastedInto {
    const into = out.length === 0 && !this.landed ? this.context.pasted! : 'line';
    this.landed = true;
    return into;
  }

  /** The lists a pasted numbered list makes: several where its numbers start again, only lines where they are no count. */
  private pastedLists(list: Block, { into, items }: { into: PastedInto; items: PastedItem[] }): Block[] {
    const all = list.children!;
    const starts = this.loneLine ? null : numberedRuns(items, into, new Set(this.listLines));
    if (starts)
      return starts.map((from, run) => {
        const part = run === 0 ? list : newBlock('list', this.ids.take(), { kind: 'ordered' });
        part.children = all.slice(from, starts[run + 1]);
        return part;
      });
    return items.flatMap(({ sign, words, lines }) => [this.paragraph(`${sign} ${words}`), ...this.blocks(lines.slice(1))]);
  }

  private table(rows: string[][], aligns: Array<string | undefined>): Block {
    const table = newBlock('table', this.ids.take());
    const width = Math.max(...rows.map(row => row.length));
    rows.forEach((cells, rowIndex) => {
      const row = newBlock('tableRow', this.ids.take());
      for (let col = 0; col < width; col++) {
        const attrs: Record<string, unknown> = {};
        if (rowIndex === 0) attrs.header = true;
        if (aligns[col]) attrs.align = aligns[col];
        const cell = newBlock('cell', this.ids.take(), attrs);
        cell.children = [this.paragraph(cells[col] ?? '')];
        row.children!.push(cell);
      }
      table.children!.push(row);
    });
    return table;
  }

  private chip(key: string): { kind: 'block'; make: () => Block } | { kind: 'inline' } {
    const chip = this.chips[key];
    if (!chip) throw new MarkdownError('chip_unknown', `<?oa block ${key}?> has no entry in blocks`);
    switch (chip.type) {
      case 'pending':
        return {
          kind: 'block',
          make: () => {
            const block = newBlock('pending', this.ids.take(), { intent: String(chip.intent ?? '') });
            this.context.keys && (this.context.keys[key] = block.id);
            return block;
          },
        };
      case 'paragraph':
        return {
          kind: 'block',
          make: () => {
            const block = newBlock('paragraph', this.ids.take());
            this.context.keys && (this.context.keys[key] = block.id);
            return block;
          },
        };
      case 'embed':
        return {
          kind: 'block',
          make: () => {
            const { type: _type, ...rest } = chip;
            const block = newBlock('embed', this.ids.take(), rest);
            this.context.keys && (this.context.keys[key] = block.id);
            return block;
          },
        };
      default:
        return { kind: 'inline' };
    }
  }
}

/** Lines moved left by the indent they all share. */
function dedent(lines: Line[]): Line[] {
  const shared = Math.min(...lines.filter(line => line.text.trim()).map(line => line.indent));
  if (!Number.isFinite(shared) || shared === 0) return lines;
  return lines.map(line => {
    const text = line.text.slice(Math.min(shared, line.indent));
    return { text, indent: indentOf(text) };
  });
}

/** Where the bars of a row part its cells: not the escaped ones, nor those in code and formulas. */
function rowBars(text: string): number[] {
  const bars: number[] = [];
  let code = false;
  for (let index = 0; index < text.length; index++) {
    const ch = text[index]!;
    if (ch === '\\' && text[index + 1] === '|') {
      index++;
      continue;
    }
    const formula = ch === '$' && !code ? writtenFormulaAt(text, index) : null;
    if (formula) {
      index = formula.to - 1;
      continue;
    }
    if (ch === '`') code = !code;
    if (ch === '|' && !code) bars.push(index);
  }
  return bars;
}

/** A row's cells: with `columns`, no more than those, the bars beyond them words of the last cell. */
function splitRow(line: string, columns?: number): string[] {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
  let bars = rowBars(text);
  if (columns !== undefined && bars.length >= columns) {
    text = fitTableRow(text, columns, bars);
    bars = rowBars(text);
  }
  const cells = [-1, ...bars].map((bar, index) => text.slice(bar + 1, bars[index]).replaceAll('\\|', '|').trim());
  return columns === undefined ? cells : cells.slice(0, columns);
}

/** Paragraph lines: a soft break is a space; a trailing backslash or two spaces is a hard break (kept as "\n"). */
function joinLines(lines: string[]): string {
  let out = '';
  lines.forEach((line, index) => {
    const last = index === lines.length - 1;
    if (!last && /(\\| {2,})$/.test(line)) out += line.replace(/(\\| {2,})$/, '') + '\n';
    else out += line.trimEnd() + (last ? '' : ' ');
  });
  return out;
}

// ---- inline ----------------------------------------------------------------------------------------------------

const QUOTED_FORMULA = /\$(?<ticks>`+)(?<tex>[^\n]*?[^`\n])\k<ticks>\$/y;

/** A formula as Markdown writes it, from its opening dollar sign: `$…$` that reads as one, or `` $`…`$ ``, which always is. */
function writtenFormulaAt(text: string, from: number): (DollarSpan & { quoted: boolean }) | null {
  QUOTED_FORMULA.lastIndex = from;
  const quoted = QUOTED_FORMULA.exec(text);
  const tex = quoted?.groups!.tex;
  if (tex && drawsAsFormula(tex)) return { from, to: from + quoted![0].length, tex, quoted: true };
  const bare = formulaAt(text, from);
  return bare && !bare.tex.includes('`') ? { ...bare, quoted: false } : null;
}

class InlineParser {
  private ids: IdSource;
  private chips: Chips;
  private context: MarkdownContext;
  private out: Inline[] = [];
  private labels: FootnoteLabels;
  constructor(ids: IdSource, chips: Chips, context: MarkdownContext, labels: FootnoteLabels) {
    this.ids = ids;
    this.chips = chips;
    this.context = context;
    this.labels = labels;
  }

  parse(text: string): Inline[] {
    this.run(text, undefined);
    return this.out;
  }

  private text(text: string, marks: Marks | undefined): void {
    if (!text) return;
    const parts = text.split('\n');
    parts.forEach((part, index) => {
      if (index > 0) this.out.push({ id: this.ids.take(), atom: 'hardBreak', ...(marks ? { marks: { ...marks } } : {}) });
      this.out.push(...textToInline(part, this.ids, marks));
    });
  }

  private run(text: string, marks: Marks | undefined): void {
    let plain = '';
    let index = 0;
    const flush = () => {
      this.text(this.context.lenient && !marks?.code ? decodeEntities(plain) : plain, marks);
      plain = '';
    };
    while (index < text.length) {
      const ch = text[index]!;
      const rest = text.slice(index);
      if (this.context.lenient && !marks?.link && (ch === 'h' || ch === 'H') && !/[A-Za-z0-9]/.test(text[index - 1] ?? '')) {
        const url = BARE_URL.exec(rest)?.[0].replace(/[.,;:!?)\]'*_~]+$/, '');
        if (url) {
          flush();
          this.text(url, { ...(marks ?? {}), link: url });
          index += url.length;
          continue;
        }
      }
      if (ch === '\\' && index + 1 < text.length && /[\\`*_{}[\]()#+\-.!|~<>=$]/.test(text[index + 1]!)) {
        plain += text[index + 1];
        index += 2;
        continue;
      }
      const formula = ch === '$' && !marks?.code ? writtenFormulaAt(text, index) : null;
      if (formula) {
        flush();
        if (this.context.keepDollars && !formula.quoted) this.text(text.slice(index, formula.to), marks);
        else this.text(formula.tex, { ...(marks ?? {}), code: 'latex' });
        index = formula.to;
        continue;
      }
      const reference = ch === '[' ? FOOTNOTE_REF.exec(rest) : null;
      if (reference && (!this.context.pasted || this.context.noted?.has(reference[1]!))) {
        flush();
        this.out.push({ id: this.ids.take(), atom: 'footnote', attrs: { footnote: this.labels.key(reference[1]!) } });
        index += reference[0].length;
        continue;
      }
      const chip = CHIP.exec(rest);
      if (chip && chip.index === 0) {
        flush();
        this.chip(chip[1]!, marks);
        index += chip[0].length;
        continue;
      }
      if (ch === '`') {
        const ticks = /^`+/.exec(rest)![0];
        const close = text.indexOf(ticks, index + ticks.length);
        if (close > 0) {
          flush();
          let code = text.slice(index + ticks.length, close);
          if (/^ .* $/.test(code)) code = code.slice(1, -1);
          this.text(code, { ...(marks ?? {}), code: true });
          index = close + ticks.length;
          continue;
        }
      }
      if (ch === '[' || (ch === '!' && text[index + 1] === '[')) {
        const link = parseLink(text, ch === '!' ? index + 1 : index);
        if (link && (!this.context.pasted || LEADS_OUT.test(link.href))) {
          flush();
          const attrs = ch === '!' ? this.imageAttrs(link.label, link.href) : linkedStill(link.label, link.href);
          if (attrs) this.out.push({ id: this.ids.take(), atom: 'media', attrs, ...(marks ? { marks: { ...marks } } : {}) });
          // A picture nothing can be shown for keeps what it said and where it was.
          else this.run(link.label || (ch === '!' ? link.href : ''), { ...(marks ?? {}), link: link.href });
          index = link.end;
          continue;
        }
      }
      if (ch === '<') {
        if (this.context.lenient) {
          const br = /^<br\s*\/?>/i.exec(rest);
          if (br) {
            flush();
            this.out.push({ id: this.ids.take(), atom: 'hardBreak', ...(marks ? { marks: { ...marks } } : {}) });
            index += br[0].length;
            continue;
          }
          const tag = /^<(b|strong|i|em|s|del|strike|code)>([\s\S]*?)<\/\1>/i.exec(rest);
          if (tag) {
            flush();
            this.run(tag[2]!, { ...(marks ?? {}), [HTML_MARKS[tag[1]!.toLowerCase()]!]: true });
            index += tag[0].length;
            continue;
          }
          const anchor = /^<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(rest);
          if (anchor) {
            flush();
            this.run(anchor[2]!, { ...(marks ?? {}), link: anchor[1]! });
            index += anchor[0].length;
            continue;
          }
        }
        const auto = /^<((?:https?|mailto|open-artifacts?):[^\s>]+)>/.exec(rest);
        if (auto) {
          flush();
          this.text(auto[1]!, { ...(marks ?? {}), link: auto[1]! });
          index += auto[0].length;
          continue;
        }
        const u = /^<u>([\s\S]*?)<\/u>/.exec(rest);
        if (u) {
          flush();
          this.run(u[1]!, { ...(marks ?? {}), underline: true });
          index += u[0].length;
          continue;
        }
        // A text colour, spelled as the page copies it: <span data-text-color="red">…</span>.
        const span = /^<span\s+data-text-color=(["']?)([A-Za-z-]+(?:#[0-9A-Fa-f]{6})?)\1\s*>([\s\S]*?)<\/span>/.exec(rest);
        const color = span && textColorOf(span[2]);
        if (span && color) {
          flush();
          this.run(span[3]!, { ...(marks ?? {}), textColor: color });
          index += span[0].length;
          continue;
        }
      }
      const delimiter = (this.context.pasted ? /^(\*\*|__|~~|\*|_)/ : /^(\*\*|__|~~|==|\*|_)/).exec(rest)?.[1];
      if (delimiter) {
        const close = findClose(text, index, delimiter);
        const kept = close > 0 && this.context.pasted && delimiter.startsWith('_') ? underscoresKept(text, index, close, delimiter) : 0;
        if (kept) {
          plain += rest.slice(0, kept);
          index += kept;
          continue;
        }
        if (close > 0) {
          flush();
          const inner = text.slice(index + delimiter.length, close);
          const name = delimiter === '**' || delimiter === '__' ? 'bold' : delimiter === '~~' ? 'strike' : delimiter === '==' ? 'highlight' : 'italic';
          this.run(inner, { ...(marks ?? {}), ...(name === 'highlight' ? { highlight: '' } : { [name]: true }) });
          index = close + delimiter.length;
          continue;
        }
      }
      plain += ch;
      index++;
    }
    flush();
  }

  /** The attrs of the `media` atom `![alt](src)` makes: the doc's own image by its `blob/<id>`, a YouTube video by its link, or what the reader makes of it. */
  private imageAttrs(alt: string, src: string): Record<string, unknown> | null {
    if (BLOB_REF.test(src)) {
      const mime = this.context.mediaType?.(src);
      return { blob: src, ...(alt ? { alt } : {}), ...(mime ? { mime } : {}) };
    }
    return hostedVideoAttrs(src, unescapeMarkdown(alt)) ?? this.context.image?.(alt, src) ?? null;
  }

  private chip(key: string, marks: Marks | undefined): void {
    const chip = this.chips[key];
    if (!chip) throw new MarkdownError('chip_unknown', `<?oa block ${key}?> has no entry in blocks`);
    const id = this.ids.take();
    let atom: Atom;
    switch (chip.type) {
      case 'date':
        atom = { id, atom: 'date', attrs: { ts: String(chip.value ?? chip.ts ?? '') } };
        break;
      case 'mention': {
        if (typeof chip.ref === 'string') atom = { id, atom: 'mention', attrs: { principal: null, ref: chip.ref } };
        else {
          const me = chip.user === 'me' || chip.user === undefined ? this.context.me : undefined;
          const principal = me ? me.id : String(chip.user ?? chip.principal ?? '');
          atom = { id, atom: 'mention', attrs: { principal, ...(me?.name ? { name: me.name } : {}), ...(me?.email ? { email: me.email } : {}) } };
        }
        break;
      }
      case 'dropdown':
        atom = { id, atom: 'dropdown', attrs: { enum: String(chip.enum ?? ''), index: chip.index ?? null } };
        break;
      default:
        throw new MarkdownError('chip_place', `<?oa block ${key}?> is a ${chip.type} block: put it alone on its line`);
    }
    if (marks) atom.marks = { ...marks };
    this.out.push(atom);
    if (this.context.keys) this.context.keys[key] = id;
  }
}

function parseLink(text: string, open: number): { label: string; href: string; end: number } | null {
  let depth = 0;
  let close = -1;
  for (let index = open; index < text.length; index++) {
    const ch = text[index];
    if (ch === '\\') {
      index++;
      continue;
    }
    const formula = ch === '$' ? writtenFormulaAt(text, index) : null;
    if (formula) index = formula.to - 1;
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        close = index;
        break;
      }
    }
  }
  if (close < 0 || text[close + 1] !== '(') return null;
  let depthParen = 0;
  for (let index = close + 1; index < text.length; index++) {
    const ch = text[index];
    if (ch === '(') depthParen++;
    else if (ch === ')') {
      depthParen--;
      if (depthParen === 0) {
        const target = text.slice(close + 2, index).trim();
        const href = /^<(.*)>$/.exec(target)?.[1] ?? target.split(/\s+/)[0] ?? '';
        return { label: text.slice(open + 1, close), href, end: index + 1 };
      }
    }
  }
  return null;
}

/**
 * A YouTube video as a file writes it, its still picture linked to it: the `media` atom that shows the video again.
 * Null for any other link, a picture that isn't that video's still included.
 */
function linkedStill(label: string, href: string): Record<string, unknown> | null {
  if (!label.startsWith('![')) return null;
  const video = youtubeLinkOf(href);
  const picture = video ? parseLink(label, 1) : null;
  if (!video || !picture || picture.end !== label.length || !videoStills(video.id).includes(picture.href)) return null;
  return hostedVideoAttrs(video.url, unescapeMarkdown(picture.label));
}

/** How many characters of a paste's `_words_` stay as they are: a name's underscores, a run of signs. 0 when they slant the words. */
function underscoresKept(text: string, open: number, close: number, delimiter: string): number {
  const words = text.slice(open + delimiter.length, close);
  if ((open > 0 && !/\s/.test(text[open - 1]!)) || onlySigns(words) || underscoresStay(words, text.slice(close + delimiter.length), delimiter === '__')) return delimiter.length;
  const inner = words.replace(/`[^`]*`|\\./g, held => ' '.repeat(held.length)).indexOf('_');
  if (inner < 0) return 0;
  return delimiter === '__' ? delimiter.length : delimiter.length + inner + 1;
}

/** The closing delimiter: same run, not right after whitespace, and (for * and _) not inside a word for _. */
function findClose(text: string, open: number, delimiter: string): number {
  const after = text[open + delimiter.length];
  if (after === undefined || /\s/.test(after)) return -1;
  if (delimiter === '_' || delimiter === '__') {
    const before = text[open - 1];
    if (before && /\w/.test(before)) return -1;
  }
  // What it opens on may itself be code or an escape, whose end is not the end of the run.
  const first = open + delimiter.length;
  let index = first;
  while (index <= text.length - delimiter.length) {
    if (text[index] === '`') {
      let end = index + 1;
      while (text[end] === '`') end++;
      const close = text.indexOf(text.slice(index, end), end);
      index = close > 0 ? close + end - index : end;
      continue;
    }
    if (text[index] === '\\') {
      index += 2;
      continue;
    }
    const formula = text[index] === '$' ? writtenFormulaAt(text, index) : null;
    if (formula) {
      index = formula.to;
      continue;
    }
    if (index > first && text.startsWith(delimiter, index) && !/\s/.test(text[index - 1]!)) {
      // ** inside a * run: skip doubled delimiters for single ones.
      if (delimiter.length === 1 && text[index + 1] === delimiter) {
        index += 2;
        continue;
      }
      if ((delimiter === '_' || delimiter === '__') && /\w/.test(text[index + delimiter.length] ?? '')) {
        index++;
        continue;
      }
      return index;
    }
    index++;
  }
  return -1;
}

// ---- out -------------------------------------------------------------------------------------------------------

export interface ExportContext extends Pick<ExportSource, 'visual'> {
  /** Enum id → option names, for dropdown chips. */
  enums?: Record<string, string[]>;
  /** Principal → display name, for mentions. */
  names?: Record<string, string>;
  /** Link ref (`file/<tab id>`) → the text it shows, for links to tabs. */
  refs?: Record<string, string>;
  /**
   * For a file: where a link inside the doc (`#…`, a tab chip too) goes in it, as `#<a heading's name there>`, or null to
   * leave its words unlinked. Without it, as an agent reads the tab: the links as the doc holds them.
   */
  fragment?: (href: string) => string | null;
  /**
   * For a file: a table of contents as the file shows it, or null to leave it out. Without it, as an agent reads the
   * tab: a `toc` code block.
   */
  contents?: (block: Block) => string | null;
  /** For a file: a YouTube video as its still picture linked to it, which any reader of markdown shows. Without it, `![title](its link)`. */
  stills?: boolean;
  /**
   * For a file with its pictures beside it: where an uploaded picture is, or null to write its words instead. Without
   * it, `blob/<id>`.
   */
  picture?: (item: Atom) => string | null;
  /** For a file with its pictures beside it: where a chart's picture is, or null to write its name and caption alone. */
  drawing?: (block: Block) => string | null;
  /** The footnotes' numbers by key (footnoteNumbers), worked out once for the whole tab. */
  footnotes?: ReadonlyMap<number, number>;
  /** In a table's cell, whose words begin no list and no heading. */
  inCell?: boolean;
  /**
   * For a site, whose own reader of Markdown makes a page of it. Without it, the Markdown is for this file to read back.
   * With it there is no HTML in it, as many sites drop that, and it reads back in any reader of CommonMark and GFM.
   */
  site?: SiteMarkdown;
}

/** What the doc's parts are on a site: whoever writes for one knows its pictures and links, this file how Markdown writes them. */
export interface SiteMarkdown {
  /** The blocks to write of these. */
  blocks: (blocks: Block[]) => Block[];
  /** A block that is a picture there, as Markdown; '' when nothing is left of it, null for any other. */
  picture: (block: Block) => string | null;
  /** What a paragraph or a heading says. */
  line: (block: Block) => LinePiece[];
  /** A heading's level there; 0 for any other block. */
  level: (block: Block) => number;
  code: (block: Block) => { text: string; language: string };
  /** Told of each merged cell: a table in Markdown has none, and its words go into the first of those it covers. */
  onMerged: () => void;
}

/** What the start of a line of words would be read as: a heading, an item or a rule. */
const READ_AS_SIGN = [/^([ \t]*)(#{1,6}(?!\S))/, /^([ \t]*)([-+](?!\S))/, /^([ \t]*)(-(?=[- \t]*-[- \t]*$))/, /^([ \t]*\d{1,9})([.)](?!\S))/];

/** The lines of a paragraph, each of which reads back as words. */
const asWords = (text: string): string =>
  text
    .split('\n')
    .map(line => READ_AS_SIGN.reduce((words, sign) => words.replace(sign, '$1\\$2'), line))
    .join('\n');

/** A heading is one line, and number signs at its end are its own. */
const asHeading = (text: string): string => text.replaceAll('\\\n', ' ').replace(/( |^)(#+)(?=\s*$)/, '$1\\$2');

const escapeMarkdown = (text: string) => text.replace(/([\\`*_[\]<>|~=])/g, '\\$1');
const unescapeMarkdown = (text: string) => text.replace(/\\([\\`*_[\]<>|~=$])/g, '$1');

/** Stand in a line being written for a dollar sign of its text, and round a formula, until the whole line is there. */
const [DOLLAR, FORMULA, FORMULA_END] = ['\ufdd0', '\ufdd1', '\ufdd2'];
const HELD_DOLLARS = new RegExp(`${DOLLAR}|${FORMULA}([^${FORMULA_END}]*)${FORMULA_END}`, 'g');

/**
 * The line with its dollar signs written: as they are where they read back as what they are. One of the text that would
 * open a formula is escaped, and a formula that would not read as one between dollar signs alone is quoted.
 */
function withDollars(line: string): string {
  const guarded = new Set<number>();
  for (;;) {
    const written: Array<{ at: number; end: number; tex: string | undefined; index: number }> = [];
    let grown = 0;
    let index = 0;
    const out = line.replace(HELD_DOLLARS, (held: string, tex: string | undefined, offset: number) => {
      const guard = guarded.has(index);
      const ticks = guard && tex !== undefined ? '`'.repeat(1 + Math.max(0, ...[...tex.matchAll(/`+/g)].map(([run]) => run.length))) : '';
      const text = tex === undefined ? `${guard ? '\\' : ''}$` : `$${ticks}${tex}${ticks}$`;
      const at = offset + grown;
      written.push({ at, end: at + text.length, tex, index: index++ });
      grown += text.length - held.length;
      return text;
    });
    const wrong = written.filter(({ at, end, tex, index: each }) => {
      if (guarded.has(each)) return false;
      const read = writtenFormulaAt(out, at);
      return tex === undefined ? read !== null : read?.to !== end;
    });
    if (!wrong.length) return out;
    for (const each of wrong) guarded.add(each.index);
  }
}

function inlineToMarkdown(inline: Inline[], context: ExportContext, code = false): string {
  if (code) return inline.map(item => (isAtom(item) ? (item.atom === 'hardBreak' ? '\n' : '') : item.ch)).join('');
  let out = '';
  let index = 0;
  while (index < inline.length) {
    const item = inline[index]!;
    if (isAtom(item)) {
      out += atomToMarkdown(item, context);
      index++;
      continue;
    }
    let end = index + 1;
    while (end < inline.length && !isAtom(inline[end]!) && JSON.stringify(inline[end]!.marks ?? null) === JSON.stringify(item.marks ?? null)) end++;
    const text = inline
      .slice(index, end)
      .map(entry => (entry as { ch: string }).ch)
      .join('');
    const formula = isFormulaMarks(item.marks);
    const written = formula ? FORMULA + text + FORMULA_END : item.marks?.code ? '`' + text + '`' : escapeMarkdown(text).replaceAll('$', DOLLAR);
    out += wrapMarks(written, item.marks, context);
    index = end;
  }
  return withDollars(out);
}

function wrapMarks(text: string, marks: Marks | undefined, context: ExportContext): string {
  if (!marks) return text;
  let out = text;
  const lead = /^\s*/.exec(out)![0];
  const trail = /\s*$/.exec(out)![0];
  out = out.trim();
  if (!out) return text;
  if (marks.underline) out = `<u>${out}</u>`;
  const color = textColorOf(marks.textColor);
  if (color) out = `<span data-text-color="${color}">${out}</span>`;
  if (marks.highlight !== undefined) out = `==${out}==`;
  if (marks.strike) out = `~~${out}~~`;
  if (marks.italic) out = `*${out}*`;
  if (marks.bold) out = `**${out}**`;
  const href = marks.link !== undefined && marks.link.startsWith('#') && context.fragment ? context.fragment(marks.link) : marks.link;
  if (href !== undefined && href !== null) out = `[${out}](${href})`;
  return lead + out + trail;
}

const oneLine = (text: string) => escapeMarkdown(text.replace(/\s+/g, ' '));
const pictureWords = (attrs: Record<string, unknown>) => oneLine(mediaLabel(attrs));

function atomToMarkdown(item: Atom, context: ExportContext): string {
  const attrs = item.attrs ?? {};
  switch (item.atom) {
    case 'hardBreak':
      return '\\\n';
    case 'date':
      return String(attrs.ts ?? '');
    case 'mention':
      if (attrs.ref) {
        const label = escapeMarkdown(String(context.refs?.[String(attrs.ref)] ?? attrs.label ?? attrs.ref));
        const href = context.fragment ? context.fragment(`#${String(attrs.ref)}`) : `#${String(attrs.ref)}`;
        return href ? `[${label}](${href})` : label;
      }
      return '@' + String(attrs.name ?? context.names?.[String(attrs.principal)] ?? attrs.label ?? attrs.principal ?? 'someone');
    case 'dropdown': {
      const options = context.enums?.[String(attrs.enum)];
      const index = attrs.index === null || attrs.index === undefined ? -1 : Number(attrs.index);
      return options && index >= 0 ? (options[index] ?? '') : '';
    }
    case 'media': {
      const video = hostedVideoOf(attrs);
      if (video) {
        const title = escapeMarkdown(video.title);
        return context.stills ? `[![${title}](${videoStills(video.id)[1]})](${video.url})` : `![${title}](${video.url})`;
      }
      if (context.picture && typeof attrs.blob === 'string') {
        const file = context.picture(item);
        return file === null ? pictureWords(attrs) : `![${oneLine(String(attrs.alt ?? attrs.name ?? ''))}](${file})`;
      }
      return `![${String(attrs.alt ?? '')}](${String(attrs.blob ?? (typeof attrs.src === 'string' ? attrs.src : attrs.url) ?? '')})`;
    }
    case 'footnote': {
      const key = footnoteAtomKey(item);
      return key === null ? '' : `[^${context.footnotes?.get(key) ?? key}]`;
    }
  }
}

/** The words a heading shows once the file is read: its text and what its chips say. GitHub names it by these. */
export function shownWords(inline: Inline[], context: ExportContext): string {
  return inline
    .map(item => {
      if (!isAtom(item)) return item.ch;
      const attrs = item.attrs ?? {};
      switch (item.atom) {
        case 'date':
          return String(attrs.ts ?? '');
        case 'mention':
          return attrs.ref ? String(context.refs?.[String(attrs.ref)] ?? attrs.label ?? attrs.ref) : atomToMarkdown(item, context);
        case 'dropdown':
          return atomToMarkdown(item, context);
        case 'media':
          return context.picture && typeof attrs.blob === 'string' && context.picture(item) === null ? mediaLabel(attrs) : '';
        default:
          return '';
      }
    })
    .join('')
    .trim();
}

/** A toggle as the `<details>` it is read from: its first paragraph the summary, the rest its body. */
function toggleToMarkdown(item: Block, context: ExportContext): string {
  const [title, ...rest] = item.children ?? [];
  const summary = title?.type === 'paragraph' ? inlineToMarkdown(title.inline ?? [], context) : '';
  const body = blocksToMarkdown(title?.type === 'paragraph' ? rest : (item.children ?? []), context);
  return [`<details><summary>${summary}</summary>`, ...(body ? ['', body, ''] : []), '</details>'].join('\n');
}

export function blocksToMarkdown(blocks: Block[], context: ExportContext = {}): string {
  if (context.site) return siteBlocks(blocks, context.site).join('\n\n');
  const footnotes = context.footnotes ?? footnoteNumbers(blocks);
  const shared = context.footnotes ? context : { ...context, footnotes };
  return blocks
    .map((block, index) => {
      const key = noteKeyOf(block);
      if (key === null) return blockToMarkdown(block, shared);
      // A note's later paragraphs are indented under its first.
      const text = inlineToMarkdown(block.inline ?? [], shared);
      const previous = index > 0 ? noteKeyOf(blocks[index - 1]!) : null;
      return previous === key ? asWords(text).replace(/^/gm, '    ') : `[^${footnotes.get(key) ?? key}]: ${asWords(text)}`;
    })
    .filter(text => text !== null)
    .join('\n\n');
}

function blockToMarkdown(block: Block, context: ExportContext): string | null {
  const attrs = block.attrs ?? {};
  switch (block.type) {
    case 'paragraph': {
      const text = inlineToMarkdown(block.inline ?? [], context);
      if (attrs.heading) return `${'#'.repeat(Number(attrs.heading))} ${asHeading(text)}`;
      return context.inCell ? text : asWords(text);
    }
    case 'codeBlock': {
      if (context.contents && isContents(block)) return context.contents(block);
      const text = inlineToMarkdown(block.inline ?? [], context, true);
      const fence = text.includes('```') ? '~~~' : '```';
      return `${fence}${String(attrs.language ?? '')}\n${text}\n${fence}`;
    }
    case 'horizontalRule':
      return '---';
    case 'pending':
      return `<!-- pending: ${String(attrs.intent ?? '')} -->`;
    case 'embed': {
      const file = context.drawing?.(block);
      if (file) {
        const { drawing, caption } = embedOf(block, context);
        const picture = `![${oneLine(drawing?.title ?? '')}](${file})`;
        return caption && caption !== drawing?.title ? `${picture}\n\n_${oneLine(caption)}_` : picture;
      }
      const words = embedText(block, context);
      if (words) return `_${oneLine(words)}_`;
      const safe = typeof attrs.ref === 'string' && /^[\w./-]+$/.test(attrs.ref) && !attrs.ref.includes('--');
      return safe ? `<!-- embed ${attrs.ref} -->` : '<!-- embed -->';
    }
    case 'blockquote':
      return blocksToMarkdown(block.children ?? [], context)
        .split('\n')
        .map(line => (line ? `> ${line}` : '>'))
        .join('\n');
    case 'list': {
      const kind = attrs.kind;
      let number = Number(attrs.start ?? 1);
      return (block.children ?? [])
        .map(item => {
          if (item.attrs?.toggle === true) return toggleToMarkdown(item, context);
          const marker = kind === 'ordered' ? `${number++}.` : kind === 'check' ? `- [${item.attrs?.checked ? 'x' : ' '}]` : '-';
          const body = blocksToMarkdown(item.children ?? [], context);
          const pad = ' '.repeat(kind === 'ordered' ? marker.length + 1 : 2);
          return body
            .split('\n')
            .map((line, index) => (index === 0 ? `${marker} ${line}` : line ? pad + line : ''))
            .join('\n');
        })
        .join('\n');
    }
    case 'table': {
      const inCell = { ...context, inCell: true };
      const rows = (block.children ?? []).map(row => (row.children ?? []).map(cell => blocksToMarkdown(cell.children ?? [], inCell).replace(/\n+/g, ' ').replace(/\|/g, '\\|')));
      if (!rows.length) return '';
      const width = Math.max(...rows.map(row => row.length));
      const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, index) => cells[index] ?? '').join(' | ')} |`;
      const aligns = (block.children?.[0]?.children ?? []).map(cell => (cell.attrs?.align === 'center' ? ':---:' : cell.attrs?.align === 'right' ? '---:' : '---'));
      return [line(rows[0]!), line(Array.from({ length: width }, (_, index) => aligns[index] ?? '---')), ...rows.slice(1).map(line)].join('\n');
    }
    default:
      return blocksToMarkdown(block.children ?? [], context);
  }
}

// ---- out, for a site ---------------------------------------------------------------------------------------------

/** The blocks that say something, each as Markdown that a blank line goes around. */
function siteBlocks(blocks: Block[], site: SiteMarkdown): string[] {
  const out: string[] = [];
  let mark = '';
  for (const block of site.blocks(blocks)) {
    // Two lists one after the other are one to a reader of Markdown, unless their marks differ.
    const [one, other] = block.attrs?.kind === 'ordered' ? ['.', ')'] : ['-', '*'];
    const own = block.type !== 'list' ? '' : mark === one ? other : one;
    const text = own ? siteList(block, site, own) : siteBlock(block, site);
    if (!text) continue;
    out.push(text);
    mark = own;
  }
  return out;
}

function siteBlock(block: Block, site: SiteMarkdown): string {
  const picture = site.picture(block);
  if (picture !== null) return picture;
  switch (block.type) {
    case 'paragraph': {
      const level = site.level(block);
      const text = markdownLine(site.line(block), level ? 'heading' : 'paragraph');
      return level && text ? `${'#'.repeat(level)} ${text}` : text;
    }
    case 'codeBlock': {
      const { text, language } = site.code(block);
      return fencedCode(text, language);
    }
    case 'horizontalRule':
      // At the start of a file, `---` opens what a site keeps there about the post; in a list, stars would be an item's.
      return '___';
    case 'blockquote':
      return siteBlocks(block.children ?? [], site)
        .join('\n\n')
        .split('\n')
        .map(line => (line ? `> ${line}` : '>'))
        .join('\n');
    case 'table':
      return siteTable(block, site);
    default:
      return siteBlocks(block.children ?? [], site).join('\n\n');
  }
}

/** A list Markdown reads right under a line of words, without a blank line, which would set the items of the list around it apart. */
const LIST_UNDER_WORDS = /^(?:[-*]|1[.)]) \S/;

function siteList(list: Block, site: SiteMarkdown, mark: string): string {
  const items = list.children ?? [];
  const { kind } = list.attrs ?? {};
  // A number has nine digits at most.
  let number = Math.min(Math.max(listStart(list), 0), 999_999_999 - items.length);
  return items
    .map(item => {
      const [first, ...rest] = item.children ?? [];
      const line = first?.type === 'paragraph' && !site.level(first) ? first : null;
      const box = kind === 'check' ? `[${item.attrs?.checked === true ? 'x' : ' '}]` : '';
      const words = [box, line ? siteBlock(line, site) : ''].filter(Boolean).join(' ');
      const under = siteBlocks(line ? rest : (item.children ?? []), site);
      const body = [...(words ? [words] : []), ...under].join('\n\n');
      const text = words && LIST_UNDER_WORDS.test(under[0] ?? '') ? body.replace(`${words}\n`, () => words) : body;
      const marker = kind === 'ordered' ? `${number++}${mark}` : mark;
      const pad = ' '.repeat(marker.length + 1);
      return `${marker} ${text}`
        .trimEnd()
        .split('\n')
        .map((each, at) => (at && each ? pad + each : each))
        .join('\n');
    })
    .join('\n');
}

/** A table has no merged cells in Markdown: the words of one go into the first of the cells it covers, and the others stay empty. */
function siteTable(table: Block, site: SiteMarkdown): string {
  const { children = [] } = table;
  const rows: string[][] = children.map(() => []);
  for (const [at, row] of children.entries()) {
    let column = 0;
    for (const cell of row.children ?? []) {
      while (rows[at]![column] !== undefined) column++;
      const [across, down] = [spanOf(cell.attrs?.colspan), spanOf(cell.attrs?.rowspan)];
      if (across > 1 || down > 1) site.onMerged();
      const words = cellWords(cell.children ?? [], site).replaceAll('|', '\\|');
      for (const [below, covered] of rows.slice(at, at + down).entries()) for (let beside = 0; beside < across; beside++) covered[column + beside] = below || beside ? '' : words;
      column += across;
    }
  }
  const width = Math.max(0, ...rows.map(row => row.length));
  if (!width) return '';
  const [head, ...body] = rows.map(row => `| ${Array.from({ length: width }, (_, column) => row[column] ?? '').join(' | ')} |`);
  return [head, `|${' --- |'.repeat(width)}`, ...body].join('\n');
}

/** What a cell says on the one line it has in Markdown: its paragraphs one after the other, the items of a list with their marks. */
function cellWords(blocks: Block[], site: SiteMarkdown): string {
  const words = site.blocks(blocks).map(block => {
    const picture = site.picture(block);
    if (picture !== null) return picture;
    if (block.type === 'codeBlock') return markdownLine([{ text: site.code(block).text, marks: { code: true } }], 'cell');
    if (block.inline) return markdownLine(site.line(block), 'cell');
    if (block.type !== 'list') return cellWords(block.children ?? [], site);
    const start = listStart(block);
    const markOf = (item: Block, at: number) => (block.attrs?.kind === 'ordered' ? `${start + at}.` : block.attrs?.kind !== 'check' ? '•' : item.attrs?.checked === true ? '☑' : '☐');
    return (block.children ?? []).map((item, at) => `${markOf(item, at)} ${cellWords(item.children ?? [], site)}`.trimEnd()).join(' ');
  });
  return words.filter(Boolean).join(' ');
}
