/**
 * Pasting: Markdown copied as plain text comes in as blocks (headings, lists, quotes, code, tables, links, emphasis),
 * other plain text as the lists, rows and groups of lines it shows, and nothing over 1 MB is pasted at all, with a word
 * saying why.
 */
import { type Block, parseMarkdown, type PastedInto } from '@openartifactsai/docs-core';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { closeHistory } from 'prosemirror-history';
import { Fragment, type NodeType, type ResolvedPos, Slice } from 'prosemirror-model';
import { Plugin, type Selection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { inTable } from '../editor/commands.ts';
import { schema } from '../editor/schema.ts';
import { blockToPage } from '../sync/page.ts';
import { withBoxes } from './boxes.ts';
import { linesApart, withoutSpacers } from './broken-lines.ts';
import { PasteReader } from './code.ts';
import { plainCodeOf } from './copied-code.ts';
import { readNumbers } from './numbers.ts';
import { groupsIn, listsIn, tableIn } from './plain-lines.ts';
import { isMarkdownNotCode, readsAsMarkdown } from './reads-as-markdown.ts';
import { plainPaste } from './words.ts';

const { paragraph, table } = schema.nodes;

/** The most one paste may carry. */
export const PASTE_MAX_BYTES = 1024 * 1024;

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

let serial = 0;
const ids = { take: () => `paste-${++serial}` };

/** What the start of a paste joins at `selection`. While `suggesting`, what is selected stays in front of the paste. */
export function pastedInto({ $from, $to }: Selection, suggesting: boolean): PastedInto {
  if ($from.depth >= 2 && $from.node(-1).type === schema.nodes.listItem) return $from.node(-2).attrs.kind === 'ordered' ? 'numbers' : 'bullets';
  if (!$from.parent.isTextblock) return 'line';
  const { parentOffset, parent } = $from;
  const joins = suggesting ? parentOffset === parent.content.size && (parentOffset > 0 || !$from.sameParent($to)) : parentOffset > 0;
  return joins ? 'after-words' : 'line';
}

/** Markdown as a slice of blocks, open at its ends so a lone line joins the line it lands in. A table stays whole. */
export function markdownSlice(text: string, into: PastedInto = 'line', inCell = false): Slice | null {
  let blocks: Block[];
  try {
    blocks = parseMarkdown(text, ids, {}, { lenient: true, keepDollars: true, pasted: into, inCell });
  } catch {
    return null;
  }
  if (!blocks.length) return null;
  try {
    const nodes = blocks.map(block => schema.nodeFromJSON(blockToPage(block)));
    return withBoxes(Slice.maxOpen(Fragment.from(nodes), false));
  } catch {
    return null;
  }
}

/** Whether the paste may part lines: not inside a link or code, whose words stay in one, nor in a footnote's note. */
function mayPart(selection: Selection): boolean {
  const { $from, $to, empty, ranges } = selection;
  const held = !empty && [$from, $to].some($pos => $pos.marks().some(({ type }) => type === schema.marks.link || type === schema.marks.code));
  return ranges.length === 1 && !held && $from.parent.attrs.footnote == null;
}

const inCode = ($pos: ResolvedPos): boolean => !!$pos.parent.type.spec.code;

function inside($pos: ResolvedPos, type: NodeType): boolean {
  for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type === type) return true;
  return false;
}

interface Landing {
  /** Where the paste starts and what it goes over. */
  $at: ResolvedPos;
  over: Selection;
  into: PastedInto;
  /** ⇧⌘V, and whether it left a look behind that the page it was copied from gave it. */
  plain: boolean;
  bared: boolean;
}

/** What plain text that isn't Markdown shows, or null when it is lines like any other. A plain paste reads no tables. */
function shownIn(text: string, { $at, over, into, plain, bared }: Landing): Slice | null {
  const lists = listsIn(text, into);
  if (lists) return Slice.maxOpen(Fragment.from(lists));
  const inCell = inside($at, table!);
  if ($at.parent.attrs.footnote != null) return null;
  const rows = plain ? null : tableIn(text, inCell);
  if (rows) {
    const $end = $at.pos === over.from ? over.$to : $at;
    const ends = !inCell && $end.parentOffset === $end.parent.content.size;
    return Slice.maxOpen(Fragment.from(ends ? [rows, paragraph!.create()] : rows));
  }
  const groups = inCell || bared || !over.empty || $at.depth > 1 ? null : groupsIn(text);
  return groups && Slice.maxOpen(Fragment.from(groups.map(line => paragraph!.create(null, line ? schema.text(line, $at.marks()) : null))));
}

/**
 * Whether a paste is over the limit: `null` when it fits, else whether its text alone would (so pasting just the text
 * is worth offering). A plain paste (⇧⌘V) carries only its text, so only the text counts. Pure.
 */
export function pasteTooLarge(html: string, text: string, plain: boolean): { textFits: boolean } | null {
  const textBytes = text ? bytesOf(text) : 0;
  const size = plain ? textBytes : Math.max(html ? bytesOf(html) : 0, textBytes);
  if (size <= PASTE_MAX_BYTES) return null;
  return { textFits: !plain && !!html && !!text.trim() && textBytes <= PASTE_MAX_BYTES };
}

export function pastePlugin(tooLarge: (textFits: boolean) => void, suggesting: () => boolean = () => false): Plugin {
  /** What the paste carries, for the readers that only see a part of it. */
  let html = '';
  let words = '';
  const readData = (data: DataTransfer | null) => {
    html = data?.getData('text/html') ?? '';
    words = data?.getData('text/plain') ?? '';
    return false;
  };
  const into = (view: EditorView) => pastedInto(view.state.selection, suggesting());
  return new Plugin({
    props: {
      handleDOMEvents: {
        paste(view, event) {
          view.dispatch(closeHistory(view.state.tr));
          return readData(event.clipboardData);
        },
        drop: (_view, event) => readData(event.dataTransfer),
      },
      clipboardParser: new PasteReader(schema),
      transformPastedHTML: (copied, view) => readNumbers(copied, into(view)),
      handlePaste(view: EditorView, event: ClipboardEvent) {
        const data = event.clipboardData;
        if (!data) return false;
        const over = pasteTooLarge(data.getData('text/html'), data.getData('text/plain'), plainPaste(view));
        if (!over) return false;
        tooLarge(over.textFits);
        return true;
      },
      clipboardTextParser(text, $context, plain, view) {
        if (inCode($context)) return null as unknown as Slice;
        const { selection } = view.state;
        const markdown = !(plain && html) && readsAsMarkdown(text);
        const read = shownIn(text, { $at: $context, over: selection, into: into(view), plain, bared: plain && !!html });
        // In a suggestion that replaces words, the signs stay as they are unless a list ends the paste.
        const signsStay = suggesting() && !selection.empty && read?.content.lastChild?.type !== schema.nodes.list;
        const drawn = markdown && !signsStay ? markdownSlice(text, into(view), inTable(view.state)) : null;
        return drawn ?? (read && markdown ? withBoxes(read) : (read ?? (null as unknown as Slice)));
      },
      transformPasted(slice, view, plain) {
        const code = html && !inCode(view.state.selection.$from) ? plainCodeOf(html, words) : null;
        const read = (code !== null && isMarkdownNotCode(code) && markdownSlice(code, into(view), inTable(view.state))) || slice;
        const { selection } = view.state;
        if (html.includes('data-pm-slice')) return read;
        const apart = suggesting() || !mayPart(selection) ? read : linesApart(read, selection.$from.sameParent(selection.$to) ? selection.$from.parent : null);
        return html && !plain ? withBoxes(withoutSpacers(apart)) : apart;
      },
    },
  });
}

/** The word for a paste that was too large. */
export function tooLargeWords(textFits: boolean): string {
  if (!textFits) return uiText('What you pasted is larger than a document can take in one go (over 1 MB), so nothing was pasted; paste it in parts.');
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  return uiFormat`What you copied is too large to paste (over 1 MB), so nothing was pasted. You can paste just its text (${mac ? '⇧⌘V' : 'Ctrl+Shift+V'}) or paste it in parts.`;
}
