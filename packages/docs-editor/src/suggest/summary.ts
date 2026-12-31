/**
 * What a suggestion does, in one short sentence for its card: "Add “…”", "Delete paragraph", "Replace “…” with “…”",
 * "Format: Bold “…”", "Add paragraph break". Pure: it reads the tab's model and nothing else.
 */
import {
  colorParts,
  isAtom,
  isBreak,
  isContents,
  MARK_ORDER,
  marksWithChanges,
  readFormatChanges,
  readSettingChanges,
  type AtomType,
  type Block,
  type DocState,
  type Inline,
  type MarkName,
  type Marks,
  walk,
} from '@openartifactsai/docs-core';
import { uiFormat, uiLocale, uiText } from '@openartifactsai/ui/language';
import { findLanguage } from '../code/languages.ts';
import { uiSense } from '../i18n/sense.ts';

/** A piece of a sentence: plain words, or a quote of the doc's words (drawn in “…”). */
export interface SentencePart {
  text: string;
  quote?: true;
}
export type Sentence = SentencePart[];

export const UNRECOGNISED = uiText('(unrecognised change)');

/** Chinese characters and full-width marks sit against what is next to them; other words take a space. */
const CLOSE_SET = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;

const shownPart = (part: SentencePart) => (part.quote ? `“${part.text}”` : part.text);

/** What goes between two parts of a sentence. */
export const gapBetween = (before: SentencePart, after: SentencePart): ' ' | '' =>
  CLOSE_SET.test(shownPart(before).slice(-1)) || CLOSE_SET.test(shownPart(after).charAt(0)) ? '' : ' ';

/** The sentence as one line of text, for a screen reader or a notice. */
export function sentenceText(sentence: Sentence): string {
  return sentence
    .map((part, index) => `${index ? gapBetween(sentence[index - 1]!, part) : ''}${shownPart(part)}`)
    .join('')
    .replace(/ ,/g, ',');
}

export function decisionLabel(action: 'Accept' | 'Reject', sentence: Sentence): string {
  const line = sentenceText(sentence.map((part, index) => {
    if (part.quote || (index && !part.text.startsWith(', '))) return part;
    return { text: part.text.replace(/^(, )?([A-Z])/, prefix => prefix.toLowerCase()) };
  }));
  return action === 'Accept' ? uiFormat`Accept suggestion: ${line}` : uiFormat`Reject suggestion: ${line}`;
}

// ---- phrases ---------------------------------------------------------------------------------------------------

/** Two whole sentences, one after the other: a space between them where the script takes one. */
export const joinSentences = (first: string, next: string): string => `${first}${gapBetween({ text: first }, { text: next })}${next}`;

/** Names side by side: "Bold, Italic". */
export const commaList = (items: readonly string[]): string => new Intl.ListFormat(uiLocale(), { style: 'narrow' }).format(items);

/** Whole phrases one after another; "" for none. */
export const clauses = (list: readonly string[]): string => list.reduce((line, next) => (line ? uiFormat`${line}, ${next}` : next), '');

/** The stored names of sides and colours, as a sentence says them. */
const VALUE_WORDS: Readonly<Record<string, () => string>> = {
  left: () => uiText('left'),
  center: () => uiText('center'),
  right: () => uiText('right'),
  justified: () => uiText('justified'),
  none: () => uiText('none'),
  grey: () => uiText('grey'),
  red: () => uiText('red'),
  orange: () => uiText('orange'),
  yellow: () => uiText('yellow'),
  green: () => uiText('green'),
  teal: () => uiText('teal'),
  blue: () => uiText('blue'),
  purple: () => uiText('purple'),
  pink: () => uiText('pink'),
  'theme-muted': () => uiText('theme-muted'),
  'theme-accent-light': () => uiText('theme-accent-light'),
  'theme-accent': () => uiText('theme-accent'),
  'theme-accent-dark': () => uiText('theme-accent-dark'),
  'theme-surface': () => uiText('theme-surface'),
  'theme-header': () => uiText('theme-header'),
  'theme-accent-tint': () => uiText('theme-accent-tint'),
};

/** Words' colour of one's own (`red#c53030`) as `#C53030`; null for any other value. */
export const ownColorWord = (value: string): string | null => {
  const { name, hex } = colorParts(value);
  return name && hex ? hex.toUpperCase() : null;
};

/** A stored value as it reads; one with no word of its own as it is. */
export const valueWord = (value: string): string => (Object.hasOwn(VALUE_WORDS, value) ? VALUE_WORDS[value]!() : (ownColorWord(value) ?? value));

// ---- quoting ---------------------------------------------------------------------------------------------------

const QUOTE_LIMIT = 80;
const PARAGRAPH_SIGN = '¶';
const LINE_SIGN = '↵';
/** How a part's text spells the edges inside it: between blocks, and a hard line break. */
const BLOCK_EDGE = '\n';
const LINE_EDGE = '\u2028';
/** Zero-width, directional, or control characters that carry no visible ink on screen. */
// eslint-disable-next-line no-control-regex
const HIDDEN_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/;

/**
 * The doc's words as a card quotes them: one line, at most 80 code points, a paragraph break shown as ¶ and a line
 * break as ↵. Empty when nothing is left to show but those signs.
 */
export function quote(text: string): string {
  const spelled = text
    .replace(/\uFFFC/g, ' ')
    .replace(/\r\n?|\n/g, ` ${PARAGRAPH_SIGN} `)
    .replace(/[\u2028\u2029]/g, ` ${LINE_SIGN} `)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!spelled.replace(/[¶↵\s]/g, '')) return '';
  const points = [...spelled];
  return points.length > QUOTE_LIMIT ? points.slice(0, QUOTE_LIMIT - 1).join('').trimEnd() + '\u2026' : spelled;
}

export const hasOnlyHiddenChars = (text: string): boolean => !quote(text) && HIDDEN_CHARS.test(text);

// ---- the parts of a suggestion ---------------------------------------------------------------------------------

/**
 * A block the suggestion adds or takes away whole (its children go with it), joins to the text block before, or puts
 * round blocks already there (`wrap`) or takes off them while they stay (`unwrap`).
 */
export interface BlockPart {
  op: 'ins' | 'del' | 'join' | 'wrap' | 'unwrap' | 'set';
  /** A setting's change, as the model spells it (`set:{"heading":2}`), and the block's settings as they stand. */
  change?: string;
  was?: Record<string, unknown>;
  name: BlockName;
  text: string;
  /** A paragraph break: an added block whose words were already in the doc (they moved into it). */
  isBreak: boolean;
  heading?: number;
  listKind?: string;
  /** A footnote's note. */
  footnote?: boolean;
  /** A figure's caption lines: whether any has words, and whether they are all added by the suggestion. */
  caption?: { words: boolean; added: boolean };
}

/** Words and atoms next to each other in one block, all added, all struck, or all restyled by one change. */
export interface InlineRun {
  op: 'ins' | 'del' | 'fmt' | 'set';
  /** A restyle's or a setting's change, as the model spells it (`fmt:+bold`, `set:{"align":"center"}`). */
  change?: string;
  /** A picture's attrs as they stand, for a setting. */
  attrs?: Record<string, unknown>;
  block: string;
  text: string;
  chars: number;
  atoms: AtomType[];
  /** The marks of the run's first char. */
  marks?: Marks;
}

export interface SuggestionParts {
  blocks: BlockPart[];
  runs: InlineRun[];
}

export type BlockName =
  | 'paragraph'
  | 'heading'
  | 'code block'
  | 'table of contents'
  | 'list'
  | 'list item'
  | 'quote'
  | 'table'
  | 'row'
  | 'column'
  | 'cell'
  | 'divider'
  | 'embed'
  | 'figure'
  | 'block';

/** "Add paragraph", "Add 2 paragraphs": each kind of block added whole, one or several. */
const ADDED: Record<BlockName, (count: number) => string> = {
  paragraph: n => (n > 1 ? uiFormat`Add ${n} paragraphs` : uiText('Add paragraph')),
  heading: n => (n > 1 ? uiFormat`Add ${n} headings` : uiText('Add heading')),
  'code block': n => (n > 1 ? uiFormat`Add ${n} code blocks` : uiText('Add code block')),
  'table of contents': n => (n > 1 ? uiFormat`Add ${n} tables of contents` : uiText('Add table of contents')),
  list: n => (n > 1 ? uiFormat`Add ${n} lists` : uiText('Add list')),
  'list item': n => (n > 1 ? uiFormat`Add ${n} list items` : uiText('Add list item')),
  quote: n => (n > 1 ? uiFormat`Add ${n} quotes` : uiText('Add quote')),
  table: n => (n > 1 ? uiFormat`Add ${n} tables` : uiText('Add table')),
  row: n => (n > 1 ? uiFormat`Add ${n} rows` : uiText('Add row')),
  column: n => (n > 1 ? uiFormat`Add ${n} columns` : uiText('Add column')),
  cell: n => (n > 1 ? uiFormat`Add ${n} cells` : uiText('Add cell')),
  divider: n => (n > 1 ? uiFormat`Add ${n} dividers` : uiText('Add divider')),
  embed: n => (n > 1 ? uiFormat`Add ${n} embeds` : uiText('Add embed')),
  figure: n => (n > 1 ? uiFormat`Add ${n} figures` : uiText('Add figure')),
  block: n => (n > 1 ? uiFormat`Add ${n} blocks` : uiText('Add block')),
};

/** The same, struck whole. */
const DELETED: Record<BlockName, (count: number) => string> = {
  paragraph: n => (n > 1 ? uiFormat`Delete ${n} paragraphs` : uiText('Delete paragraph')),
  heading: n => (n > 1 ? uiFormat`Delete ${n} headings` : uiText('Delete heading')),
  'code block': n => (n > 1 ? uiFormat`Delete ${n} code blocks` : uiText('Delete code block')),
  'table of contents': n => (n > 1 ? uiFormat`Delete ${n} tables of contents` : uiText('Delete table of contents')),
  list: n => (n > 1 ? uiFormat`Delete ${n} lists` : uiText('Delete list')),
  'list item': n => (n > 1 ? uiFormat`Delete ${n} list items` : uiText('Delete list item')),
  quote: n => (n > 1 ? uiFormat`Delete ${n} quotes` : uiText('Delete quote')),
  table: n => (n > 1 ? uiFormat`Delete ${n} tables` : uiText('Delete table')),
  row: n => (n > 1 ? uiFormat`Delete ${n} rows` : uiText('Delete row')),
  column: n => (n > 1 ? uiFormat`Delete ${n} columns` : uiText('Delete column')),
  cell: n => (n > 1 ? uiFormat`Delete ${n} cells` : uiText('Delete cell')),
  divider: n => (n > 1 ? uiFormat`Delete ${n} dividers` : uiText('Delete divider')),
  embed: n => (n > 1 ? uiFormat`Delete ${n} embeds` : uiText('Delete embed')),
  figure: n => (n > 1 ? uiFormat`Delete ${n} figures` : uiText('Delete figure')),
  block: n => (n > 1 ? uiFormat`Delete ${n} blocks` : uiText('Delete block')),
};

/** A block's name inside a sentence. */
const NOUN: Record<BlockName, () => string> = {
  paragraph: () => uiText('paragraph'),
  heading: () => uiText('heading'),
  'code block': () => uiText('code block'),
  'table of contents': () => uiText('table of contents'),
  list: () => uiText('list'),
  'list item': () => uiText('list item'),
  quote: () => uiText('quote'),
  table: () => uiText('table'),
  row: () => uiText('row'),
  column: () => uiText('column'),
  cell: () => uiText('cell'),
  divider: () => uiText('divider'),
  embed: () => uiText('embed'),
  figure: () => uiText('figure'),
  block: () => uiText('block'),
};

/** A block's name on its own. */
const TITLE: Record<BlockName, () => string> = {
  paragraph: () => uiText('Paragraph'),
  heading: () => uiText('Heading'),
  'code block': () => uiText('Code block'),
  'table of contents': () => uiText('Table of contents'),
  list: () => uiText('List'),
  'list item': () => uiText('List item'),
  quote: () => uiText('Quote'),
  table: () => uiText('Table'),
  row: () => uiText('Row'),
  column: () => uiText('Column'),
  cell: () => uiText('Cell'),
  divider: () => uiText('Divider'),
  embed: () => uiText('Embed'),
  figure: () => uiText('Figure'),
  block: () => uiText('Block'),
};

function headingOf(block: Block): number | undefined {
  const level = block.attrs?.heading;
  return typeof level === 'number' && level > 0 ? level : undefined;
}

export function blockName(block: Block): BlockName {
  switch (block.type) {
    case 'paragraph':
      return headingOf(block) ? 'heading' : 'paragraph';
    case 'codeBlock':
      return isContents(block) ? 'table of contents' : 'code block';
    case 'list':
      return 'list';
    case 'listItem':
      return 'list item';
    case 'blockquote':
      return 'quote';
    case 'table':
      return 'table';
    case 'tableRow':
      return 'row';
    case 'cell':
      return 'cell';
    case 'horizontalRule':
      return 'divider';
    case 'embed':
      return 'embed';
    case 'figure':
      return 'figure';
    default:
      return 'block';
  }
}

const itemText = (item: Inline) => (isAtom(item) ? (item.atom === 'hardBreak' ? LINE_EDGE : '\uFFFC') : item.ch);

function textOf(block: Block): string {
  if (block.inline) return block.inline.map(itemText).join('');
  return (block.children ?? []).map(textOf).filter(Boolean).join(BLOCK_EDGE);
}

/** Every part of suggestion `id` in the tab, in document order. */
export function suggestionParts(doc: DocState, id: string): SuggestionParts {
  const parts: SuggestionParts = { blocks: [], runs: [] };
  const inColumns = new Set<string>();
  const visit = (blocks: Block[]) => {
    for (const block of blocks) {
      if (block.type === 'table' && block.suggest?.id !== id) {
        const columns = columnsOf(block, id);
        for (const cell of columns?.cells ?? []) inColumns.add(cell);
        for (let n = 0; n < (columns?.count ?? 0); n++) parts.blocks.push({ op: columns!.op, name: 'column', text: '', isBreak: false });
      }
      if (inColumns.has(block.id)) continue;
      if (block.suggest?.id === id) {
        const inline = block.inline ?? [];
        const toggles = block.type === 'list' && block.children?.length && block.children.every(item => item.attrs?.toggle === true);
        const listKind = toggles ? 'toggle' : typeof block.attrs?.kind === 'string' ? block.attrs.kind : undefined;
        const heading = headingOf(block);
        if (block.suggest.op.startsWith('set:')) {
          parts.blocks.push({ op: 'set', name: blockName(block), text: textOf(block), isBreak: false, change: block.suggest.op, was: { ...(block.attrs ?? {}), type: block.type } });
          continue;
        }
        const shaped = block.suggest.op === 'wrap' || block.suggest.op === 'unwrap';
        const captions = block.type === 'figure' ? (block.children ?? []).slice(1) : [];
        const part: BlockPart = {
          op: block.suggest.op === 'del' || block.suggest.op === 'join' || shaped ? (block.suggest.op as BlockPart['op']) : 'ins',
          name: blockName(block),
          text: textOf(block),
          isBreak: inline.length > 0 && isBreak(block),
          ...(heading ? { heading } : {}),
          ...(listKind ? { listKind } : {}),
          ...(block.type === 'paragraph' && block.attrs?.footnote !== undefined ? { footnote: true } : {}),
          ...(block.type === 'figure'
            ? { caption: { words: captions.some(line => !!textOf(line).trim()), added: captions.length > 0 && captions.every(line => line.suggest?.id === id && line.suggest.op === 'ins') } }
            : {}),
        };
        // A list's new items carry the list's wrap: the list names them.
        if (!(shaped && block.type === 'listItem')) parts.blocks.push(part);
        // A block added or struck whole carries its words with it; the words of a break or a join are the doc's own,
        // and so are the blocks a quote, list or caption is put round or taken off.
        if (shaped) {
          if (block.children) visit(block.children);
          continue;
        }
        if (part.op !== 'join' && !part.isBreak) continue;
      }
      let run: InlineRun | null = null;
      for (const item of block.inline ?? []) {
        const held = item.suggest?.id === id ? item.suggest.op : null;
        if (!held) {
          run = null;
          continue;
        }
        if (!run || (run.change ?? run.op) !== held) {
          const restyle = held.startsWith('fmt:');
          const setting = held.startsWith('set:');
          run = {
            op: restyle ? 'fmt' : setting ? 'set' : (held as 'ins' | 'del'),
            ...(restyle || setting ? { change: held } : {}),
            ...(setting && isAtom(item) ? { attrs: item.attrs ?? {} } : {}),
            block: block.id,
            text: '',
            chars: 0,
            atoms: [],
          };
          if (item.marks) run.marks = item.marks;
          parts.runs.push(run);
        }
        run.text += itemText(item);
        if (isAtom(item)) {
          if (item.atom !== 'hardBreak') run.atoms.push(item.atom);
        } else run.chars++;
      }
      if (block.children) visit(block.children);
    }
  };
  visit(doc.blocks);
  return parts;
}

/**
 * The cells suggestion `id` adds to or strikes from a table as whole columns: the same number in every row that stays,
 * all one way. Null when its cells there are anything else.
 */
function columnsOf(table: Block, id: string): { op: 'ins' | 'del'; count: number; cells: string[] } | null {
  const rows = (table.children ?? []).filter(row => row.suggest?.id !== id);
  const held = rows.map(row => (row.children ?? []).filter(cell => cell.suggest?.id === id));
  const cells = held.flat();
  const op = cells[0]?.suggest?.op;
  if (!cells.length || (op !== 'ins' && op !== 'del') || cells.some(cell => cell.suggest!.op !== op)) return null;
  const count = held[0]!.length;
  return held.every(row => row.length === count) ? { op, count, cells: cells.map(cell => cell.id) } : null;
}

// ---- words -----------------------------------------------------------------------------------------------------

const MARK_LABEL: Record<Exclude<MarkName, 'link'>, () => string> = {
  bold: () => uiText('Bold'),
  italic: () => uiText('Italic'),
  strike: () => uiText('Strikethrough'),
  code: () => uiText('Code'),
  underline: () => uiText('Underline'),
  highlight: () => uiText('Highlight'),
  textColor: () => uiText('Text color'),
  fontSize: () => uiText('Font size'),
  fontFamily: () => uiText('Font'),
  baseline: () => uiText('Superscript or subscript'),
};

function markLabel(name: Exclude<MarkName, 'link'>, marks: Marks): string {
  if ((name === 'highlight' || name === 'textColor') && marks[name]) return uiFormat`${MARK_LABEL[name]()} (${valueWord(marks[name])})`;
  return name === 'code' && marks.code === 'latex' ? uiText('Formula') : MARK_LABEL[name]();
}

/** What a picture, a mention and the like are called when only they are added or struck. */
interface AtomWords {
  phrase: (count: number) => string;
  added: (count: number) => string;
  struck: (count: number) => string;
}

const ATOM_WORDS: Partial<Record<AtomType, AtomWords>> = {
  mention: {
    phrase: n => (n > 1 ? uiFormat`${n} mentions` : uiText('a mention')),
    added: n => (n > 1 ? uiFormat`Add ${n} mentions` : uiText('Add a mention')),
    struck: n => (n > 1 ? uiFormat`Delete ${n} mentions` : uiText('Delete a mention')),
  },
  date: {
    phrase: n => (n > 1 ? uiFormat`${n} dates` : uiText('a date')),
    added: n => (n > 1 ? uiFormat`Add ${n} dates` : uiText('Add a date')),
    struck: n => (n > 1 ? uiFormat`Delete ${n} dates` : uiText('Delete a date')),
  },
  dropdown: {
    phrase: n => (n > 1 ? uiFormat`${n} dropdowns` : uiText('a dropdown')),
    added: n => (n > 1 ? uiFormat`Add ${n} dropdowns` : uiText('Add a dropdown')),
    struck: n => (n > 1 ? uiFormat`Delete ${n} dropdowns` : uiText('Delete a dropdown')),
  },
  media: {
    phrase: n => (n > 1 ? uiFormat`${n} images` : uiText('an image')),
    added: n => (n > 1 ? uiFormat`Add ${n} images` : uiText('Add an image')),
    struck: n => (n > 1 ? uiFormat`Delete ${n} images` : uiText('Delete an image')),
  },
};

/** "Add a mention", "Delete 2 images and a date"; null when none of the atoms has a name. */
function atomSentence(add: boolean, atoms: AtomType[]): string | null {
  const counts = new Map<AtomType, number>();
  for (const atom of atoms) if (ATOM_WORDS[atom]) counts.set(atom, (counts.get(atom) ?? 0) + 1);
  const [first] = counts;
  if (!first) return null;
  if (counts.size === 1) return ATOM_WORDS[first[0]]![add ? 'added' : 'struck'](first[1]);
  const phrases = [...counts].map(([atom, count]) => ATOM_WORDS[atom]!.phrase(count));
  const [head, last] = [commaList(phrases.slice(0, -1)), phrases.at(-1)!];
  return add ? uiFormat`Add ${head} and ${last}` : uiFormat`Delete ${head} and ${last}`;
}

function hostOf(href: string): string {
  try {
    return new URL(href).host || href;
  } catch {
    return href;
  }
}

const words = (text: string): Sentence => [{ text }];
const withQuote = (lead: string, text: string): Sentence => {
  const shown = quote(text);
  return shown ? [{ text: lead }, { text: shown, quote: true }] : [{ text: lead }];
};

/** Stand-ins for the quoted words while the translated sentence decides where they go. */
const FIRST = '\u0001';
const SECOND = '\u0002';

/** A whole sentence with quoted words in its slots, cut into parts at the quotes. */
function quoted(line: string, ...quotes: string[]): Sentence {
  // eslint-disable-next-line no-control-regex
  return line.split(/([\u0001\u0002])/).flatMap((piece): Sentence => {
    if (piece === FIRST || piece === SECOND) return [{ text: quotes[piece === FIRST ? 0 : 1]!, quote: true }];
    const text = piece.trim();
    return text ? [{ text }] : [];
  });
}

function joinRuns(runs: InlineRun[]): string {
  let out = '';
  runs.forEach((run, index) => {
    if (index > 0) out += runs[index - 1]!.block === run.block ? ' ' : BLOCK_EDGE;
    out += run.text;
  });
  return out;
}

/** Struck and added words that read the same: a change of look, named by what changed. */
function formatSentence(old: Marks | undefined, next: Marks | undefined, text: string): Sentence | null {
  const before = old ?? {};
  const after = next ?? {};
  const added: string[] = [];
  const removed: string[] = [];
  for (const name of MARK_ORDER) {
    if (name === 'link') continue;
    if (before[name] === after[name]) continue;
    if (after[name] !== undefined) added.push(markLabel(name, after));
    if (before[name] !== undefined && (after[name] === undefined || (name !== 'textColor' && name !== 'highlight'))) removed.push(markLabel(name, before));
  }
  const linkChanged = before.link !== after.link;
  if (linkChanged && !added.length && !removed.length) {
    if (!before.link) return withQuote(uiFormat`Add link (${hostOf(after.link!)})`, text);
    if (!after.link) return withQuote(uiText('Remove link'), text);
    return withQuote(uiFormat`Change link: ${hostOf(before.link)} → ${hostOf(after.link)}`, text);
  }
  if (!added.length && !removed.length) return null;
  const extra = linkChanged ? [after.link ? uiText('+Link') : uiText('−Link')] : [];
  if (!removed.length && !extra.length) return withQuote(uiFormat`Format: ${commaList(added)}`, text);
  if (!added.length && !extra.length) return withQuote(uiFormat`Remove format: ${commaList(removed)}`, text);
  return withQuote(uiFormat`Format: ${commaList([...added.map(name => `+${name}`), ...removed.map(name => `−${name}`), ...extra])}`, text);
}

/** Two sentences read as one: "Add “a”, Format: Bold “b”". */
function andThen(first: Sentence, next: Sentence): Sentence {
  const [lead, ...rest] = next;
  return lead ? [...first, { text: uiFormat`, ${lead.text}` }, ...rest] : first;
}

function runSentence(runs: InlineRun[]): Sentence {
  const edits = runs.filter(run => run.op === 'ins' || run.op === 'del');
  const restyles = new Map<string, InlineRun[]>();
  for (const run of runs) if (run.op === 'fmt' && run.change) restyles.set(run.change, [...(restyles.get(run.change) ?? []), run]);
  const settings = runs.filter(run => run.op === 'set').map(settingSentence);
  const sentences = [...(edits.length ? [editSentence(edits)] : []), ...[...restyles.values()].map(restyleSentence), ...settings];
  return sentences.length ? sentences.reduce(andThen) : words(UNRECOGNISED);
}

const ALIGN_WORDS: Record<string, () => string> = { center: () => uiText('Center'), right: () => uiText('Right') };
const alignWord = (value: unknown): string | undefined => (value == null || value === 'left' ? uiText('Left') : typeof value === 'string' ? ALIGN_WORDS[value]?.() : undefined);
const SIZE_WORDS: Record<string, () => string> = { small: () => uiText('Small'), medium: () => uiText('Medium'), large: () => uiText('Large'), full: () => uiText('Extra large') };
const sizeWord = (value: unknown): string | undefined =>
  typeof value === 'string' ? SIZE_WORDS[value]?.() : typeof value === 'number' && Number.isFinite(value) && value > 0 ? uiFormat`${Math.round(value)} px wide` : undefined;
const percent = (value: number) => `${Math.round(value * 1e4) / 100}%`;

function cropWords(value: unknown): string | null | undefined {
  if (value == null) return null;
  if (typeof value !== 'object') return undefined;
  const { x, y, w, h } = value as Record<string, unknown>;
  const parts = [x, y, w, h];
  if (!parts.every(part => typeof part === 'number' && Number.isFinite(part) && part >= 0 && part <= 1)) return undefined;
  return uiFormat`${percent(w as number)} × ${percent(h as number)}, from ${percent(x as number)} across and ${percent(y as number)} down`;
}

/** A picture's crop, size or alignment proposed: named by what each setting becomes. */
function settingSentence(run: InlineRun): Sentence {
  const changes = readSettingChanges(run.change) ?? {};
  const was = run.attrs ?? {};
  const said: string[] = [];
  if ('align' in changes) {
    const [before, after] = [alignWord(was.align), alignWord(changes.align)];
    if (before && after) said.push(uiFormat`Image alignment: ${before} → ${after}`);
  }
  if ('crop' in changes) {
    const crop = cropWords(changes.crop);
    if (crop === null) said.push(uiText('Remove image crop'));
    else if (crop) said.push(uiFormat`Crop image to ${crop}`);
  }
  if ('width' in changes) {
    if (changes.width == null) said.push(uiText('Original image size'));
    else {
      const [before, after] = [sizeWord(was.width), sizeWord(changes.width)];
      if (after) said.push(before ? uiFormat`Image size: ${before} → ${after}` : uiFormat`Image size: ${after}`);
    }
  }
  return words(clauses(said) || uiText('Change image'));
}

/** Words a format change restyles: named by what the change makes of them. */
function restyleSentence(runs: InlineRun[]): Sentence {
  const first = runs[0]!;
  const text = joinRuns(runs);
  return formatSentence(first.marks, marksWithChanges(first.marks, readFormatChanges(first.change) ?? []), text) ?? withQuote(uiText('Format'), text);
}

function editSentence(runs: InlineRun[]): Sentence {
  const added = runs.filter(run => run.op === 'ins');
  const struck = runs.filter(run => run.op === 'del');
  const addedText = joinRuns(added);
  const struckText = joinRuns(struck);
  if (added.length && struck.length) {
    if (addedText === struckText && added.length === 1 && struck.length === 1) {
      const format = formatSentence(struck[0]!.marks, added[0]!.marks, addedText);
      if (format) return format;
    }
    const old = quote(struckText);
    const next = quote(addedText);
    const oldHidden = !old && hasOnlyHiddenChars(struckText);
    const nextHidden = !next && hasOnlyHiddenChars(addedText);
    if (!old && !next) return words(oldHidden || nextHidden ? uiText('Replace (hidden characters)') : uiText('Replace text'));
    if (!next) return quoted(nextHidden ? uiFormat`Replace ${FIRST} with (hidden characters)` : uiFormat`Replace ${FIRST} with new text`, old);
    if (!old) return quoted(oldHidden ? uiFormat`Replace (hidden characters) with ${FIRST}` : uiFormat`Replace with ${FIRST}`, next);
    return quoted(uiFormat`Replace ${FIRST} with ${SECOND}`, old, next);
  }
  const add = added.length > 0;
  const list = add ? added : struck;
  const text = add ? addedText : struckText;
  const chars = list.reduce((sum, run) => sum + run.chars, 0);
  if (!chars) {
    const atoms = atomSentence(add, list.flatMap(run => run.atoms));
    if (atoms) return words(atoms);
    const breaks = [...text].filter(ch => ch === LINE_EDGE).length;
    if (breaks > 1) return words(add ? uiFormat`Add ${breaks} line breaks` : uiFormat`Delete ${breaks} line breaks`);
    if (breaks) return words(add ? uiText('Add line break') : uiText('Delete line break'));
  }
  const shown = quote(text);
  if (shown) return [{ text: add ? uiText('Add') : uiText('Delete') }, { text: shown, quote: true }];
  if (hasOnlyHiddenChars(text)) return words(add ? uiText('Add (hidden characters)') : uiText('Delete (hidden characters)'));
  return words(add ? uiText('Add text') : uiText('Delete text'));
}

// ---- blocks ----------------------------------------------------------------------------------------------------

const sameName = (parts: BlockPart[]): BlockName | null => {
  const names = new Set(parts.map(part => part.name));
  return names.size === 1 ? parts[0]!.name : null;
};

const MAKE_LIST: Record<string, () => string> = {
  bullet: () => uiText('Format: Make bulleted list'),
  ordered: () => uiText('Format: Make numbered list'),
  check: () => uiText('Format: Make checklist'),
  toggle: () => uiText('Format: Make toggle list'),
};
const makeList = (kind = 'bullet') => MAKE_LIST[kind]?.() ?? uiText('Format: Make list');

/** One block struck and the same words added back in a new style: a change of block style. */
function blockFormat(old: BlockPart, next: BlockPart): string | null {
  if (old.text !== next.text) return null;
  if (next.name === 'heading' && (old.name === 'paragraph' || (old.name === 'heading' && old.heading !== next.heading))) return uiFormat`Format: Heading ${next.heading}`;
  if (old.name === 'heading' && next.name === 'paragraph') return uiText('Format: Normal text');
  if (next.name === 'list' && old.name === 'list' && next.listKind !== old.listKind) return makeList(next.listKind);
  if (next.name === 'list' && old.name !== 'list') return makeList(next.listKind);
  if (old.name === 'list' && next.name !== 'list') return uiText('Format: Remove list');
  if (next.name === 'quote' && old.name !== 'quote') return uiText('Format: Make quote');
  if (old.name === 'quote' && next.name !== 'quote') return uiText('Format: Remove quote');
  return null;
}

/** Blocks added or struck whole; a mix of kinds is counted as blocks. */
const phrase = (said: Record<BlockName, (count: number) => string>, parts: BlockPart[]): string => said[sameName(parts) ?? 'block'](parts.length);

/** "Add paragraph break", "Delete 2 paragraph breaks": breaks the suggestion makes and takes out, or nothing. */
function breakWordsOf(parts: BlockPart[]): string {
  const made = parts.filter(part => part.isBreak).length;
  const taken = parts.filter(part => part.op === 'join').length;
  return clauses([
    ...(made ? [made > 1 ? uiFormat`Add ${made} paragraph breaks` : uiText('Add paragraph break')] : []),
    ...(taken ? [taken > 1 ? uiFormat`Delete ${taken} paragraph breaks` : uiText('Delete paragraph break')] : []),
  ]);
}

function blockSentence(parts: BlockPart[]): Sentence {
  const added = parts.filter(part => part.op === 'ins' && !part.isBreak);
  const struck = parts.filter(part => part.op === 'del');
  const breakWords = breakWordsOf(parts);
  const tail: Sentence = breakWords && (added.length || struck.length) ? [{ text: uiFormat`, ${breakWords}` }] : [];
  if (!added.length && !struck.length) return words(breakWords || UNRECOGNISED);
  if (added.length && !struck.length) {
    const lead = phrase(ADDED, added);
    return [...(added.length === 1 ? withQuote(lead, added[0]!.text) : words(lead)), ...tail];
  }
  if (struck.length && !added.length) {
    const lead = phrase(DELETED, struck);
    return [...(struck.length === 1 ? withQuote(lead, struck[0]!.text) : words(lead)), ...tail];
  }
  if (added.length === 1 && struck.length === 1) {
    const old = struck[0]!;
    const next = added[0]!;
    const format = blockFormat(old, next);
    if (format) return [...withQuote(format, next.text), ...tail];
    if (old.name === next.name) {
      const before = quote(old.text);
      const after = quote(next.text);
      if (before && after) return [...quoted(uiFormat`Replace ${FIRST} with ${SECOND}`, before, after), ...tail];
      return [{ text: uiFormat`Replace ${NOUN[old.name]()}` }, ...tail];
    }
    return [{ text: uiFormat`Replace ${NOUN[old.name]()} with ${NOUN[next.name]()}` }, ...tail];
  }
  return [{ text: clauses([phrase(ADDED, added), phrase(DELETED, struck)]) }, ...tail];
}

/** A quote, list or caption put round blocks or taken off them. */
function shapeSentence(parts: BlockPart[]): Sentence {
  const wraps = parts.filter(part => part.op === 'wrap');
  const unwraps = parts.filter(part => part.op === 'unwrap');
  const all = (list: BlockPart[], name: BlockName) => list.length > 0 && list.every(part => part.name === name);
  const said: string[] = [];
  // A caption area: the lines under the picture are new. Make caption: lines already there go under it.
  if (all(wraps, 'figure')) said.push(wraps.every(part => part.caption?.added || !part.caption?.words) ? uiText('Add caption area') : uiText('Make caption'));
  else if (wraps.length && wraps.every(part => part.name === 'quote' || part.name === 'list')) {
    if (wraps.some(part => part.name === 'quote')) said.push(uiText('Make quote'));
    if (wraps.some(part => part.name === 'list')) said.push(wraps.some(part => part.listKind === 'toggle') ? uiText('Make toggle list') : uiText('Make list'));
  } else if (wraps.length) said.push(phrase(ADDED, wraps));
  if (all(unwraps, 'figure')) said.push(unwraps.some(part => part.caption?.words) ? uiText('Detach caption') : uiText('Remove caption area'));
  else if (all(unwraps, 'quote')) said.push(uiText('Remove quote'));
  else if (all(unwraps, 'list')) said.push(uiText('Remove list'));
  else if (unwraps.length) said.push(phrase(DELETED, unwraps));
  return words(uiFormat`Format: ${clauses(said)}`);
}

// ---- the sentence ----------------------------------------------------------------------------------------------

export function describeParts(parts: SuggestionParts): Sentence {
  const settings = parts.blocks.filter(part => part.op === 'set');
  if (settings.length) {
    const said = settings.map(blockSettingSentence).reduce(andThen);
    const rest = { blocks: parts.blocks.filter(part => part.op !== 'set'), runs: parts.runs };
    return rest.blocks.length || rest.runs.length ? andThen(said, describeParts(rest)) : said;
  }
  if (parts.blocks.some(part => part.op === 'wrap' || part.op === 'unwrap')) {
    const shaped = parts.blocks.filter(part => part.op === 'wrap' || part.op === 'unwrap');
    // The empty caption lines added with a caption area are part of it.
    const rest = parts.blocks.filter(part => !shaped.includes(part) && !(part.op === 'ins' && !part.text && shaped.some(each => each.name === 'figure')));
    const others = describePlain({ blocks: rest, runs: parts.runs });
    return rest.length || parts.runs.length ? andThen(shapeSentence(shaped), others) : shapeSentence(shaped);
  }
  return describePlain(parts);
}

function describePlain(parts: SuggestionParts): Sentence {
  const { blocks, runs } = parts;
  if (!blocks.length && !runs.length) return words(UNRECOGNISED);
  // A footnote goes in or out whole: its number and its note.
  const note = blocks.find(part => part.footnote && part.op !== 'join');
  const number = runs.find(run => run.atoms.includes('footnote'));
  if (note || number) {
    const lead = (note ?? number)!.op === 'del' ? uiText('Delete footnote') : uiText('Add footnote');
    return note ? withQuote(lead, note.text) : words(lead);
  }
  if (!blocks.length) return runSentence(runs);
  if (!runs.length) return blockSentence(blocks);
  // Words struck over two paragraphs or more, with the breaks between them: the quote shows the breaks (¶).
  const struckIn = new Set(runs.filter(run => run.op === 'del').map(run => run.block));
  if (struckIn.size > 1 && blocks.every(part => part.op === 'join')) return runSentence(runs);
  return andThen(blockSentence(blocks), runSentence(runs));
}

/** The sentence a card shows for suggestion `id` in the tab. */
export function describeSuggestion(doc: DocState, id: string): Sentence {
  const moved = movedInTables(doc, id);
  if (moved) return words(moved);
  const said = describeParts(suggestionParts(doc, id));
  const inside = [...walk(doc.blocks)].flatMap(({ block }) =>
    block.suggest?.id === id && block.suggest.op === 'del'
      ? (block.inline ?? []).filter(item => item.suggest?.id === id && item.suggest.op === 'ins')
      : [],
  );
  if (inside.length) return andThen(said, withQuote(uiText('Reject keeps'), inside.map(itemText).join('')));
  const written = [...walk(doc.blocks)]
    .map(place => place.block)
    .filter(block => block.suggest?.id === id && block.suggest.op === 'del' && block.suggest.written);
  const kept = written.length ? written.map(textOf).filter(Boolean).join(BLOCK_EDGE) : '';
  const afterWritten = kept ? andThen(said, withQuote(uiText('Accepting would keep'), kept)) : written.length ? andThen(said, words(uiText('Accepting would keep changed content'))) : said;
  const captions = captionsKept(doc, id);
  return captions ? andThen(afterWritten, words(captions > 1 ? uiFormat`${captions} captions stay as text` : uiText('Caption stays as text'))) : afterWritten;
}

/**
 * A suggestion that only moves rows or a column of a table: each struck where it was and added, the same, where it
 * goes. "Move row", "Sort rows", "Move column"; null when it does anything else.
 */
function movedInTables(doc: DocState, id: string): string | null {
  const parts = suggestionParts(doc, id);
  if (parts.runs.length || !parts.blocks.length) return null;
  const sameTexts = (a: Block[], b: Block[]) => JSON.stringify(a.map(textOf).sort()) === JSON.stringify(b.map(textOf).sort());
  const held = (blocks: Block[], op: string) => blocks.filter(block => block.suggest?.id === id && block.suggest.op === op);
  for (const { block } of walk(doc.blocks)) {
    if (block.type !== 'table') continue;
    const rows = block.children ?? [];
    const [struck, added] = [held(rows, 'del'), held(rows, 'ins')];
    if (struck.length && struck.length === added.length && sameTexts(struck, added) && parts.blocks.every(part => part.name === 'row' || part.name === 'cell'))
      return struck.length > 1 ? uiText('Sort rows') : uiText('Move row');
    const cells = rows.map(row => [held(row.children ?? [], 'del'), held(row.children ?? [], 'ins')] as const);
    if (cells.some(([out]) => out.length) && cells.every(([out, into]) => out.length === 1 && into.length === 1 && sameTexts(out, into))) return uiText('Move column');
  }
  return null;
}

/** The caption lines that stay, as text, once the picture they are under goes with this suggestion. */
function captionsKept(doc: DocState, id: string): number {
  let count = 0;
  const visit = (blocks: Block[]) => {
    for (const block of blocks) {
      if (block.type === 'figure') {
        const [picture, ...captions] = block.children ?? [];
        const goes = block.suggest?.id === id ? block.suggest.op === 'del' : !!picture?.inline?.some(item => isAtom(item) && item.atom === 'media' && item.suggest?.id === id && item.suggest.op === 'del');
        if (goes) count += captions.filter(line => textOf(line).trim()).length;
      }
      if (block.children) visit(block.children);
    }
  };
  visit(doc.blocks);
  return count;
}

// ---- a block's settings ----------------------------------------------------------------------------------------

const TYPE_WORDS: Readonly<Record<string, () => string>> = { paragraph: () => uiText('Paragraph'), codeBlock: () => uiText('Code block') };
const LIST_WORDS: Readonly<Record<string, () => string>> = {
  bullet: () => uiText('Bulleted list'),
  ordered: () => uiText('Numbered list'),
  check: () => uiText('Checklist'),
  task: () => uiText('Checklist'),
  toggle: () => uiText('Toggle list'),
};

/** One thing a setting says: plain words ("Heading 2"), or a named value ("Code language: Python"). */
type SettingItem = { words: string } | { label: string; value: string };

const labelOf = (item: SettingItem) => ('label' in item ? item.label : null);
const itemWords = (item: SettingItem) => ('label' in item ? uiFormat`${item.label}: ${item.value}` : item.words);
const itemsWords = (items: readonly SettingItem[]) => clauses(items.map(itemWords));

/** What a block's settings read as, by what each one is; undefined when one of them can't be named. */
function settingItems(values: Record<string, unknown>, type: string): SettingItem[] | undefined {
  const items: SettingItem[] = [];
  const { type: becomes, heading, kind, start, numbering, checked, language } = values;
  if (becomes !== undefined && becomes !== type) {
    const name = TYPE_WORDS[String(becomes)]?.();
    if (!name) return undefined;
    items.push({ words: name });
  }
  if (heading !== undefined) items.push({ words: heading ? uiFormat`Heading ${String(heading)}` : uiText('Normal text') });
  if (kind !== undefined) {
    let list = LIST_WORDS[String(kind)]?.() ?? uiText('List');
    if (start !== undefined && start !== null && start !== 1) list = uiFormat`${list} from ${String(start)}`;
    if (numbering !== undefined && numbering !== null) list = uiFormat`${list} (${String(numbering)})`;
    items.push({ words: list });
  } else if (values.toggle === true && start !== undefined && start !== null && start !== 1) {
    items.push({ words: uiFormat`${uiText('Toggle list')} from ${String(start)}` });
  } else {
    if (start === null || numbering === null) return undefined;
    if (start !== undefined) items.push({ words: uiFormat`Number from ${String(start)}` });
    if (numbering !== undefined) items.push({ words: uiFormat`Numbering ${String(numbering)}` });
  }
  if (checked === null && kind === undefined) return undefined;
  if (checked !== undefined && checked !== null) items.push({ words: checked ? uiText('Checked') : uiText('Unchecked') });
  if (language !== undefined) items.push({ label: uiText('Code language'), value: language ? (findLanguage(String(language))?.label ?? String(language)) : uiSense('none', 'code language') });
  return items.length ? items : undefined;
}

/** The settings a cell may have proposed, each read as its name and value. */
const CELL_SETTINGS: Readonly<Record<string, () => string>> = {
  header: () => uiText('Header'),
  align: () => uiText('Align'),
  background: () => uiText('Background'),
  colwidth: () => uiText('Column width'),
};

/** A cell setting's value as a card reads it: on or off, none, a width in px, or the value itself. */
function cellValue(value: unknown): string {
  if (Array.isArray(value)) return value.length ? uiFormat`${commaList(value.map(String))} px` : uiText('none');
  if (value === true) return uiText('on');
  if (value === false) return uiText('off');
  return value === null || value === undefined || value === '' ? uiText('none') : valueWord(String(value));
}

/** A cell's settings proposed, one after another: each its name, what it was and what it becomes. */
function cellSettingWords(changes: Record<string, unknown>, was: Record<string, unknown>): string | null {
  const keys = Object.keys(changes);
  if (!keys.length || !keys.every(key => key in CELL_SETTINGS)) return null;
  return keys
    .map(key => {
      const before = key === 'header' ? was.header === true : was[key];
      const after = key === 'header' ? changes.header === true : changes[key];
      const [from, to] = [cellValue(before), cellValue(after)];
      const name = CELL_SETTINGS[key]!();
      return from === to ? uiFormat`${name}: ${to}` : uiFormat`${name}: ${from} \u2192 ${to}`;
    })
    .reduce((line, next) => uiFormat`${line}; ${next}`);
}

/** A block's setting proposed: what it becomes, after what it was where that reads differently. */
function blockSettingSentence(part: BlockPart): Sentence {
  const changes = readSettingChanges(part.change) ?? {};
  const was = part.was ?? {};
  if (part.name === 'list item' && 'toggle' in changes) return words(changes.toggle ? uiText('Format: Make toggle') : uiText('Format: Make bullet'));
  const cell = part.name === 'cell' ? cellSettingWords(changes, was) : null;
  if (cell) return words(uiFormat`Format: ${cell}`);
  const type = String(was.type ?? '');
  const next = settingItems(changes, type);
  if (!next) return words(uiFormat`Format: ${TITLE[part.name]()}`);
  const before = settingItems(Object.fromEntries(Object.keys(changes).map(key => [key, was[key] ?? null])), type);
  if (!before || itemsWords(before) === itemsWords(next)) return words(uiFormat`Format: ${itemsWords(next)}`);
  // Only a named value changed at the end ("Code language: Python → Go"): the new side says the value alone.
  const tail = next[next.length - 1]!;
  const head = (list: SettingItem[]) => itemsWords(list.slice(0, -1));
  const valueOnly = 'label' in tail && labelOf(before[before.length - 1]!) === tail.label && head(before) === head(next);
  const after = valueOnly ? tail.value : itemsWords(next);
  return words(uiFormat`Format: ${itemsWords(before)} \u2192 ${after}`);
}
