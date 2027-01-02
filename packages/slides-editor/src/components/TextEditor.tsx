/**
 * In-place text editing. While a text element (or a table cell) is being
 * typed into, the stage draws it through this editor instead of the normal
 * renderer: the same tag, classes and style, made contentEditable, with its
 * content owned by the browser rather than React. Typing is read back into
 * runs and saved as one coalesced undo step per editing session.
 */

import { uiText } from '../i18n/locale.ts';
import { useContext, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from 'react';
import {
  cellPictures,
  labelContent,
  shapeText,
  isTextual,
  lineTexts,
  nodeAt,
  normalizeRuns,
  pathKey,
  type Rgba,
  runsEqual,
  setCellRuns,
  stepTableCell,
  textSubject,
  updateNodeAt,
  withItems,
  type LineSpan,
  type ListNode,
  type NodePath,
  type SlideNode,
  fitOf,
  tableCellStyles,
  type StyleMap,
  type TableCell,
  type TableNode,
  type TextBoxNode,
  type TextNode,
} from '@openartifactsai/slides-core';
import { toReactStyle, withItemMargin } from '../render/css.ts';
import { alignTabs, tabsAttribute } from '../render/tab-stops.ts';
import { drawableLabel } from '../services/missing-font.ts';
import { flushTyping, inputSettled, registerInput } from '../services/typing.ts';
import { typingEnds, typingStarts } from '../services/typing-end.ts';
import { useTextFit } from '../render/fit.ts';
import { useColumnFit } from '../render/table-columns.ts';
import { CellBody, RightToLeft, useRenderOptions } from '../render/SlideView.tsx';
import { caretStartsItem, indentItems, setListItems, startsNestedItem, itemsToHtml, refreshListItems, readBlocks, readItems, readRuns, runsToHtml, TAB_HTML, typedItem, type TypedItem } from '../lib/richtext.ts';
import { keptLines, touchedLines } from '../lib/caret-lines.ts';
import { cellBoxStyle, cellReadsRtl, columnsStyle } from '../lib/text-lines.ts';
import { cellEdgeChange } from '../lib/cell-edge.ts';
import { pressBesideWords } from '../lib/cell-press.ts';
import { isComposingKey, shortcutLetter, toast } from '@openartifactsai/ui';
import { linkAround, linkMissed, linkRange } from '../lib/editor-link.ts';
import { changeWords, holdsWholeText, isBackward, linkUnderline, sizeWords, toggleLinkUnderline, toggleWordsBold, toggleWordsHighlight, touchesPlainLink, unformatted, wordAppearance, wordsAreBold, wordsAreHighlighted } from '../lib/edit-words.ts';
import { paintedMarks } from '../lib/copied-style.ts';
import { isLinkKey, layerMoveKey, undoRedoKey } from '../lib/shortcut-keys.ts';
import { cleanPaste, pasteNote } from '../lib/paste-clean.ts';
import { selectedWords } from '../lib/copy-words.ts';
import { pasteIntoText } from '../lib/paste-in-text.ts';
import { copiedWords, copyWords, pasteCellsAt, takePlainAsked } from '../services/clipboard.ts';
import { breaksLine, isBoldKey, isStrikeKey, isUnderlineKey, listKey, textAlignKey, textSizeKey } from '../lib/text-keys.ts';
import { indentCaretLine } from '../lib/line-indent.ts';
import { placeOf, positionAt, selectSpan, spanIn, type TextSpan } from '../lib/caret-offset.ts';
import { lastLineOf, wordRangeAt } from '../lib/caret-press.ts';
import { breakLine } from '../lib/formula-ends.ts';
import { keepsLines } from '../lib/hand-list.ts';
import { isPlaceholder } from '../lib/placeholder-text.ts';
import { watchToolbarFocus } from '../lib/popup-focus.ts';
import { shiftMeant } from '../lib/soft-shift.ts';
import { holdEndSpaces, setsOwnBreaks } from '../lib/typed-breaks.ts';
import { boxToHtml, drawnByLine, hasLineMarks, linesToHtml, markLines, readLines, readMarkedBox, refreshLines, refreshMarkedItems, settleLines, withCarriedMarks } from '../lib/typed-lines.ts';
import { listStartAt, startList, travelListStart } from '../lib/typed-list.ts';
import type { StepDirection } from '../lib/typed-steps.ts';
import { watchTyping } from '../lib/typing-watch.ts';
import { uprightSize } from '../lib/vertical-room.ts';
import { watchWordDrag } from '../lib/word-drag.ts';
import { isCoarsePointer } from '../services/pointer.ts';
import { alignSelectionText, clearSelectionFormat, replaceTypedCell, startTypedList, stepSelectionTextSize, toggleSelectionList, toggleSelectionMark, travelTypedList } from '../services/text-commands.ts';
import { shownFontSize } from './properties/resolve.ts';
import { announce, isApplePlatform } from '@openartifactsai/editor-kit';
import { useUi } from '../state/ui.ts';
import { useView } from '../state/view.ts';
import { cellHistory, changeSlide, currentSlide, leaveReentry, noteEditorMounted, reentryKey, settleFreshTextBox } from '../services/commands.ts';
import { isContextMenuKey } from '../lib/context-click.ts';

/* -------------------------------------------------------------------------- */
/* The active editor                                                           */
/* -------------------------------------------------------------------------- */

/** The element being typed into, for the format bar. */
let active: HTMLElement | null = null;
/** The selection inside it, kept while a format popover has the focus. */
let savedRange: Range | null = null;
/** Whether that selection was made from its end to its start. */
let savedBackward = false;
/** Where the next editor puts the caret (client coordinates of the double click). */
let pendingCaret: { x: number; y: number } | null = null;

/** Sets where the next editing session puts the caret. */
export function setPendingCaret(point: { x: number; y: number } | null): void {
  pendingCaret = point;
}

/** The element being typed into, if any. */
export function activeEditor(): HTMLElement | null {
  return active && active.isConnected ? active : null;
}

/** Focuses the editor again with the selection it had when it lost the focus. */
export function focusEditor(): void {
  const el = activeEditor();
  if (!el) return;
  el.focus({ preventScroll: true });
  if (savedRange) {
    const { startContainer: from, startOffset, endContainer: to, endOffset } = savedRange;
    if (savedBackward) window.getSelection()?.setBaseAndExtent(to, endOffset, from, startOffset);
    else window.getSelection()?.setBaseAndExtent(from, startOffset, to, endOffset);
  }
}

/** Focuses the editor again with the caret after its last character. */
export function focusEditorAtEnd(): void {
  const el = activeEditor();
  const selection = window.getSelection();
  if (!el || !selection) return;
  el.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(lastLineOf(el));
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** The ends of the editor's selection (the one kept while a popup had the focus) as places in its text, or null. */
export function editorCaretOffset(): TextSpan | null {
  const el = activeEditor();
  const range = el && editorRange(el);
  const start = range && placeOf(el, range.startContainer, range.startOffset);
  const end = range && placeOf(el, range.endContainer, range.endOffset);
  if (start === null || end === null) return null;
  return selectedBackward(el!) ? { anchor: end, focus: start } : { anchor: start, focus: end };
}

/** Focuses the editor with the selection at `span` of its text. */
export function focusEditorAt(span: TextSpan): void {
  const el = activeEditor();
  if (!el) return;
  el.focus({ preventScroll: true });
  selectSpan(el, span);
}

/** The table cell whose menu the keyboard just asked for, and when. */
let menuFromKeyboard: { slideId: string; path: NodePath; cell: readonly [number, number]; at: number } | null = null;

/**
 * True when the menu opening on this cell was asked for from the keyboard
 * (the menu key or Shift+F10 while typing in it). Read once per menu.
 */
export function cellMenuFromKeyboard(slideId: string, path: NodePath, cell: readonly [number, number]): boolean {
  const asked = menuFromKeyboard;
  menuFromKeyboard = null;
  if (!asked || performance.now() - asked.at > 1000) return false;
  return asked.slideId === slideId && pathKey(asked.path) === pathKey(path) && asked.cell[0] === cell[0] && asked.cell[1] === cell[1];
}

/** True when the selection inside the editor is collapsed (nothing selected). */
export function editorSelectionCollapsed(): boolean {
  const range = savedRange ?? (window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null);
  return !range || range.collapsed;
}

/** Runs a formatting command on the editor's selection. */
export function formatEditor(command: 'bold' | 'italic' | 'underline' | 'strikeThrough' | 'superscript' | 'subscript' | 'foreColor' | 'createLink' | 'unlink' | 'removeFormat', value?: string): void {
  const el = activeEditor();
  if (!el) return;
  if (command === 'underline' && underlineLinks(el)) return;
  if (command === 'removeFormat' && clearWholeCell(el)) return;
  if (command === 'removeFormat' && changeWords(el, editorRange(el), unformatted)) return;
  if (command === 'bold' && boldSelection(el)) return;
  focusEditor();
  document.execCommand('styleWithCSS', false, command === 'foreColor' ? 'true' : 'false');
  document.execCommand(command, false, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Underlines, or stops underlining, words that hold a link; a caret stays where it was in its link. */
function underlineLinks(el: HTMLElement): boolean {
  const range = editorRange(el);
  const caret = range?.collapsed ? editorCaretOffset() : null;
  if (!toggleLinkUnderline(el, range)) return false;
  if (caret !== null) focusEditorAt(caret);
  return true;
}

/** Bold on or off for the selected words, or for the text itself once they are all selected; false for a caret. */
function boldSelection(el: HTMLElement): boolean {
  const range = editorRange(el);
  if (!editedText() || !holdsWholeText(el, range)) return toggleWordsBold(el, range);
  flushTyping();
  toggleSelectionMark('b');
  showSavedMarks();
  return true;
}

/** Clears the format of a table cell with all its words selected, its own weight and slant included. */
function clearWholeCell(el: HTMLElement): boolean {
  if (!useView.getState().textEdit?.cell || !holdsWholeText(el, editorRange(el))) return false;
  flushTyping();
  clearSelectionFormat();
  showSavedMarks();
  return true;
}

/** Highlights the selected words, or takes their highlight off when all of them have one; `ground` is what the text stands on. */
export function highlightSelectedWords(ground: Rgba | null): void {
  const el = activeEditor();
  if (el) toggleWordsHighlight(el, editorRange(el), ground, selectedBackward(el));
}

/** Whether the words selected in the editor are all highlighted; null when none are selected. */
export function editorWordsHighlighted(): boolean | null {
  const el = activeEditor();
  return el && wordsAreHighlighted(el, editorRange(el));
}

/** The text being typed into as it is saved; null in a table cell. */
function editedText(): LinedNode | null {
  const edit = useView.getState().textEdit;
  const slide = currentSlide();
  const node = edit && slide ? nodeAt(slide, edit.path) : undefined;
  const text = node && textSubject(node);
  return text && isTextual(text) ? text : null;
}

/** Draws the edited text anew; the selection, live or kept, stays on its words. */
function redraw(el: HTMLElement, draw: () => void): void {
  const live = document.activeElement === el ? window.getSelection() : null;
  const range = editorRange(el);
  const span = live ? spanIn(el, live) : range && spanIn(el, { anchorNode: range.startContainer, anchorOffset: range.startOffset, focusNode: range.endContainer, focusOffset: range.endOffset });
  draw();
  savedRange = null;
  if (!span) return;
  if (live) selectSpan(el, span);
  else {
    const start = positionAt<Node>(el, span.anchor);
    const end = positionAt<Node>(el, span.focus);
    if (!start || !end) return;
    savedRange = document.createRange();
    savedRange.setStart(start.node, start.offset);
    savedRange.setEnd(end.node, end.offset);
  }
}

/** Shows the marks a command on the whole text, or on the whole cell, left on its words. */
export function showSavedMarks(): void {
  const el = activeEditor();
  const edit = useView.getState().textEdit;
  const slide = currentSlide();
  if (!el || !edit || !slide) return;
  const text = editedText();
  if (text) {
    // The paragraphs of a text box have styles of their own, which reading the words back does not compare.
    if (text.kind === 'textbox' || readNode(text, el)) redraw(el, () => drawText(el, textHtml(text), text, text));
    return;
  }
  const table = nodeAt(slide, edit.path);
  const cell = table?.kind === 'table' && edit.cell ? table.rows[edit.cell[0]]?.cells[edit.cell[1]] : undefined;
  if (table && cell && readNode(table, el, edit.cell)) redraw(el, () => drawText(el, cellHtml(cell), table, cell));
}

/** The list of `node` that `list`, an element of `el`, shows. */
function shownList(el: HTMLElement, node: SlideNode, list: HTMLElement): ListNode | undefined {
  if (node.kind === 'list') return node;
  if (node.kind !== 'textbox') return undefined;
  const lists = Array.from(el.querySelectorAll(':scope > ul,:scope > ol'));
  const blocks = node.blocks.filter((block): block is ListNode => block.kind === 'list');
  return lists.length === blocks.length ? blocks[lists.indexOf(list)] : undefined;
}

/** Puts right what the browser leaves to us: the items of lists, the tabs, and the room of a text with no words. */
function dress(el: HTMLElement, node: SlideNode): void {
  if (node.kind !== 'table') el.toggleAttribute('data-open-artifacts-empty', !el.textContent);
  const byLine = drawnByLine(el);
  for (const list of node.kind === 'list' ? [el] : el.querySelectorAll<HTMLElement>(':scope > ul,:scope > ol')) {
    const shown = shownList(el, node, list);
    if (!shown) continue;
    if (byLine) refreshMarkedItems(list, shown, list === el || !list.previousElementSibling);
    else refreshListItems(list, shown);
  }
  alignTabs(el);
}

/** Writes the words of `node` into `el`; `text` has the marks of their lines. */
function drawText(el: HTMLElement, html: string, node: SlideNode, text: LinedNode | TableNode | TableCell | undefined): void {
  // A placeholder break in a fresh editing host can abort the first
  // composition when the browser removes it, repeating the first syllable.
  const initial = holdEndSpaces(html);
  el.innerHTML = initial === '<br>' ? '' : initial;
  if (text && !('rows' in text) && hasLineMarks(text)) markLines(el, text);
  dress(el, node);
}

const plainWords = (words: string): string => words.replace(/\u200b/g, '').replace(/\u00a0/g, ' ');

/** The lines of the text being typed into that hold the caret or the selection; null when a command is for all of them. */
export function editorSelectionLines(): LineSpan | null {
  const el = activeEditor();
  const text = el && editedText();
  const range = el && editorRange(el);
  if (!text || !range) return null;
  const { words, touched } = touchedLines(el, [range.startContainer, range.startOffset], [range.endContainer, range.endOffset]);
  if (!touched) return null;
  const drawn = words.map(plainWords);
  const kept = lineTexts(text);
  // Blank lines at the ends are drawn but not kept.
  const same = drawn.join('\n').replace(/^\n+|\n+$/g, '') === kept.join('\n').replace(/^\n+|\n+$/g, '');
  return same || text.lineLooks ? keptLines(drawn, kept, touched) : null;
}

export function sizeSelectedWords(size: number): boolean {
  const el = activeEditor();
  return Boolean(el && sizeWords(el, editorRange(el), { size }, selectedBackward(el)));
}

/** The link both ends of the editor's selection (or its caret) sit in, if any. */
function selectionLink(el: HTMLElement, range: Range | null): HTMLAnchorElement | null {
  if (!range) return null;
  const link = linkAround<Node>(range.startContainer, range.endContainer, el);
  return link instanceof HTMLAnchorElement ? link : null;
}

/** True when the editor's selection or caret is inside a link. */
export function editorSelectionInLink(): boolean {
  const el = activeEditor();
  const range = savedRange ?? (window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null);
  return Boolean(el && selectionLink(el, range));
}

/** The selection inside the editor: the live one while it has the focus, else the one kept when it lost it. */
function editorRange(el: HTMLElement): Range | null {
  const selection = window.getSelection();
  if (document.activeElement === el && selection?.rangeCount) {
    const range = selection.getRangeAt(0);
    if (el.contains(range.commonAncestorContainer)) return range;
  }
  return savedRange;
}

/** Whether that selection was made from its end to its start. */
function selectedBackward(el: HTMLElement): boolean {
  return editorRange(el) === savedRange ? savedBackward : isBackward(window.getSelection());
}

/** The address of the link the editor's selection sits in, if any. */
export function editorSelectionHref(): string | null {
  const el = activeEditor();
  return el ? (selectionLink(el, editorRange(el))?.getAttribute('href') ?? null) : null;
}

/** A copy of the editor's selection (live or kept), to measure it after the focus has left the text. */
export function editorSelectionRange(): Range | null {
  const el = activeEditor();
  return el ? (editorRange(el)?.cloneRange() ?? null) : null;
}

/** Links the editor's selection to `href` (see {@link relinkSelection}). */
export function linkEditorSelection(href: string): void {
  const el = activeEditor();
  if (!el) return;
  focusEditor();
  relinkSelection(el, href);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

/**
 * Links the current selection in `el` to `href`, through the browser so that
 * undo while typing takes it back. A selection inside a link changes that
 * whole link's address rather than nesting a new link in it; when the address
 * read back is not `href`, the links are removed and made again.
 */
export function relinkSelection(el: HTMLElement, href: string): void {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return;
  const around = selectionLink(el, selection.getRangeAt(0));
  if (around) {
    selection.removeAllRanges();
    selection.addRange(linkRange(around, el));
  }
  const words = selection.getRangeAt(0);
  if (touchesPlainLink(el, words) && changeWords(el, words, (marks) => ({ ...marks, href }))) return;
  document.execCommand('styleWithCSS', false, 'false');
  document.execCommand('createLink', false, href);
  const readBack = () => (selection.rangeCount ? (selectionLink(el, selection.getRangeAt(0))?.getAttribute('href') ?? null) : null);
  if (linkMissed(readBack(), href)) {
    document.execCommand('unlink');
    document.execCommand('createLink', false, href);
  }
}

/** True when the editor's selection has a mark. */
export function editorHasMark(command: 'bold' | 'italic' | 'underline' | 'strikeThrough'): boolean {
  const el = activeEditor();
  if (!el) return false;
  const line = command === 'underline' ? linkUnderline(el, editorRange(el)) : null;
  if (line !== null) return line;
  const bold = command === 'bold' ? wordsAreBold(el, editorRange(el)) : null;
  if (bold !== null) return bold;
  try {
    return document.queryCommandState(command);
  } catch {
    return false;
  }
}

/** Marks the card of the link the caret is in (`TextLinkCard`). */
export const LINK_CARD = 'data-open-artifacts-link-card';

/** Moves the focus to the link card, when one is showing. */
function focusLinkCard(): boolean {
  const first = document.querySelector<HTMLElement>(`[${LINK_CARD}] button`);
  first?.focus();
  return Boolean(first);
}

/** True when a focus change stays within the editing session (format bar, its popovers, the link card). */
function staysInSession(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(`[data-open-artifacts-format-bar],[${LINK_CARD}]`));
}

/* -------------------------------------------------------------------------- */
/* Committing                                                                  */
/* -------------------------------------------------------------------------- */

type LinedNode = TextNode | ListNode | TextBoxNode;

function textHtml(node: LinedNode): string {
  if (node.kind === 'textbox') return boxToHtml(node);
  return node.kind === 'list' ? itemsToHtml(node) : hasLineMarks(node) ? linesToHtml(node.runs) : runsToHtml(node.runs);
}

const cellHtml = (cell: TableCell): string => (hasLineMarks(cell) ? linesToHtml(cell.runs) : runsToHtml(cell.runs));

/** Reads the edited element back into a node. Returns null when nothing changed. */
function readNode(node: SlideNode, el: HTMLElement, cell?: readonly [number, number]): SlideNode | null {
  switch (node.kind) {
    case 'shape': {
      if (node.shape === 'line') return null;
      const changed = readNode(shapeText(node), el);
      if (!changed || (changed.kind !== 'text' && changed.kind !== 'list')) return null;
      return labelContent(node, changed);
    }
    case 'text': {
      const typed = drawnByLine(el) ? readLines(el, node) : { ...node, runs: readRuns(el, Boolean(node.tabs)) };
      return runsEqual(typed.runs, node.runs) ? null : typed;
    }
    case 'list': {
      const next = withItems(node, readItems(el, Boolean(node.tabs)));
      const same = next.items.length === node.items.length && next.items.every((item, i) => {
        const before = node.items[i]!;
        return runsEqual(item.runs, before.runs) && (item.level ?? 0) === (before.level ?? 0) && item.tag === before.tag;
      });
      if (same) return null;
      return drawnByLine(el) ? withCarriedMarks(node, next, Array.from(el.querySelectorAll('li'))) : next;
    }
    case 'textbox': {
      const typed = drawnByLine(el) ? readMarkedBox(el, node) : { ...node, blocks: readBlocks(el, node.blocks, Boolean(node.tabs)) };
      return JSON.stringify(typed.blocks) === JSON.stringify(node.blocks) ? null : typed;
    }
    case 'table': {
      if (!cell) return null;
      // The cell's own editor is the cell, or the layer of its words.
      const mark = `[data-open-artifacts-cell="${cell[0]}:${cell[1]}"]`;
      const target = el.closest(mark) ? el : el.querySelector<HTMLElement>(mark);
      const current = node.rows[cell[0]]?.cells[cell[1]];
      if (!target || !current) return null;
      if (drawnByLine(target)) {
        const typed = readLines(target, current);
        if (runsEqual(typed.runs, current.runs)) return null;
        return { ...node, rows: node.rows.map((row, r) => (r === cell[0] ? { ...row, cells: row.cells.map((c, k) => (k === cell[1] ? typed : c)) } : row)) };
      }
      const runs = readRuns(target);
      return runsEqual(runs, current.runs) ? null : setCellRuns(node, cell[0], cell[1], normalizeRuns(runs));
    }
    default:
      return null;
  }
}

/** Saves the editor's content into the slide (one coalesced step per session). */
function commit(slideId: string, path: NodePath, el: HTMLElement, cell: readonly [number, number] | undefined, session: string): void {
  changeSlide(
    slideId,
    uiText('Edit text'),
    (slide) => {
      let changed = false;
      const next = updateNodeAt(slide, path, (node) => {
        const typed = readNode(node, el, cell);
        const updated = node.kind === 'shape' && !node.label ? drawableLabel(typed, slide, path) : typed;
        if (!updated) return node;
        changed = true;
        return updated;
      });
      return changed ? next : null;
    },
    { coalesce: session },
  );
}

/* -------------------------------------------------------------------------- */
/* The editor                                                                  */
/* -------------------------------------------------------------------------- */

/** Props of {@link TextEditor}. */
export interface TextEditorProps {
  insideShape?: boolean;
  node: TextNode | ListNode | TextBoxNode | TableNode;
  path: NodePath;
  slideId: string;
  cell?: readonly [number, number];
}

/** Places the caret: on the word at the pending point (a finger only puts the caret there), else selects placeholder text, else at the end. */
function placeCaret(el: HTMLElement, placeholder: boolean): void {
  const selection = window.getSelection();
  if (!selection) return;
  let range = pendingCaret && wordRangeAt(el, pendingCaret.x, pendingCaret.y);
  if (range && isCoarsePointer()) range.collapse(true);
  pendingCaret = null;
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(placeholder ? el : lastLineOf(el));
    if (!placeholder) range.collapse(false);
  }
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Wires one contentEditable element: content, focus, input, keys and blur. */
function useEditable(
  ref: RefObject<HTMLElement | null>,
  props: TextEditorProps,
  html: () => string,
  options: { lineBreakOnEnter: boolean; placeholder: boolean },
): void {
  const { slideId, path, cell } = props;
  const session = useRef(`text:${slideId}:${pathKey(path)}:${cell?.join(':') ?? ''}:${Date.now()}`);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ node: props.node, html });
  latest.current = { node: props.node, html };
  const refresh = useRef<() => void>(() => undefined);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    /** What is typed: the element, or the cell of it. */
    const words = () => {
      const { node } = latest.current;
      return node.kind === 'table' ? node.rows[cell?.[0] ?? 0]?.cells[cell?.[1] ?? 0] : node;
    };
    const start = typingStarts(slideId);
    const write = (): void => drawText(el, latest.current.html(), latest.current.node, words());
    write();
    active = el;
    savedRange = null;
    el.focus({ preventScroll: true });
    placeCaret(el, options.placeholder);
    const restored = useView.getState().textEdit?.caret;
    if (restored) focusEditorAt(restored);
    noteEditorMounted(slideId, path, cell);
    let pending = false;
    type IndentChange = { list: HTMLElement; before: TypedItem[]; after: TypedItem[]; text: string };
    const indents: IndentChange[] = [];
    const redos: IndentChange[] = [];
    let composing = false;
    const startComposition = (): void => {
      composing = true;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
    const flush = (): void => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      if (!pending || composing) return;
      pending = false;
      commit(slideId, path, el, cell, session.current);
    };
    refresh.current = () => {
      const text = words();
      if (composing || !text) return;
      if ((hasLineMarks(text) || drawnByLine(el)) && !refreshLines(el, text)) {
        redraw(el, write);
      } else dress(el, latest.current.node);
    };
    /** Makes the line a list when the last character typed asks for it. True when the text is drawn anew for that. */
    const startsList = (event: InputEvent): boolean => {
      const typedStart = cell ? null : listStartAt(el, event);
      const caret = typedStart && editorCaretOffset();
      if (!typedStart || !caret) return false;
      if (props.node.kind === 'text') {
        flush();
        return startTypedList(typedStart.tag, typedStart.typed.toString().length, caret.focus);
      }
      const current = readNode(latest.current.node, el) ?? latest.current.node;
      if ((current.kind === 'textbox' || current.kind === 'list') && !keepsLines(lineTexts(current), false)) startList(el, typedStart);
      return false;
    };
    // Whether this cell has typing of its own to undo (the browser keeps it).
    let typed = false;
    /** The next paragraph the browser starts is a line of the one before. */
    let joined = false;
    const onInput = (event?: Event): void => {
      typed = true;
      pending = true;
      if (composing) return;
      if (event instanceof InputEvent && startsList(event)) return;
      const text = words();
      if (text && drawnByLine(el)) settleLines(el, text, { inputType: event instanceof InputEvent ? event.inputType : '', joined });
      dress(el, latest.current.node);
      leaveReentry();
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(flush, 400);
    };
    const finishComposition = (): void => {
      composing = false;
      if (pending) onInput();
      inputSettled();
    };
    /** The list the caret is in, if any. */
    const caretList = (): HTMLElement | null => {
      if (props.node.kind === 'list') return el;
      const list = window.getSelection()?.anchorNode?.parentElement?.closest<HTMLElement>('ul,ol');
      return list && el.contains(list) ? list : null;
    };
    const indent = (back: boolean): void => {
      const list = caretList();
      if (!list) {
        const text = el.textContent;
        indentCaretLine(el, back);
        announce(el.textContent === text ? uiText('This line has no indent. Escape ends the edit.') : back ? uiText('Indent removed') : uiText('Line indented'));
        onInput();
        return;
      }
      const before = Array.from(list.children, typedItem);
      const node = shownList(el, latest.current.node, list);
      const styled = Boolean(node?.levels || node?.markerColors || node?.markerFonts || node?.levelTags);
      if (!indentItems(list, back ? -1 : 1, styled)) {
        announce(back ? uiText('Already at the first level') : uiText('This item cannot be indented further.'));
        return;
      }
      if (steps) {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
      indents.push({ list, before, after: Array.from(list.children, typedItem), text: list.textContent ?? '' });
      redos.length = 0;
      onInput();
    };
    /** Undoes or redoes with the steps kept here (WebKit). In a cell with none left, the deck's go on. */
    const travel = (direction: StepDirection): void => {
      if (!steps?.step(direction) && cell) cellHistory(slideId, path, cell, direction);
    };
    /** Backspace or Delete with nothing more to delete that way in this cell; held down, it does nothing more. False when the browser is to handle it. */
    const edgeKey = (key: 'Backspace' | 'Delete', repeated: boolean): boolean => {
      if (!cell) return false;
      const caret = editorCaretOffset();
      if (!caret || caret.anchor !== caret.focus) return false;
      flush();
      const slide = currentSlide();
      const table = slide && nodeAt(slide, path);
      const saved = table?.kind === 'table' ? table.rows[cell[0]]?.cells[cell[1]] : undefined;
      const change = saved && cellEdgeChange(saved, key, { start: caret.focus === 0, end: caret.focus === placeOf(el, el, el.childNodes.length) });
      if (!change) return false;
      if (repeated) return true;
      if (change.drops === 'line') document.execCommand('forwardDelete');
      else replaceTypedCell(change.drops === 'list' ? uiText('List') : uiText('Delete'), change.cell, caret.focus);
      return true;
    };
    const onKey = (event: KeyboardEvent): void => {
      if (!isComposingKey(event) && event.altKey && (event.metaKey || event.ctrlKey) && !event.shiftKey) {
        const range = editorRange(el);
        const letter = shortcutLetter(event);
        if (range && !range.collapsed && (letter === 'c' || letter === 'v')) {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          const view = useView.getState();
          if (letter === 'c') {
            view.setStyleClipboard(wordAppearance(props.node, range));
            toast.add({ title: uiText('Style copied') });
          } else if (view.styleClipboard?.family === 'text') {
            const copied = view.styleClipboard;
            changeWords(el, range, (marks) => paintedMarks(copied, marks), selectedBackward(el));
          }
          return;
        }
      }
      if (!isComposingKey(event) && isBoldKey(event, isApplePlatform()) && editorRange(el)?.collapsed === false) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) formatEditor('bold');
        return;
      }
      if (!isComposingKey(event) && isUnderlineKey(event, isApplePlatform()) && linkUnderline(el, editorRange(el)) !== null) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) underlineLinks(el);
        return;
      }
      if (!isComposingKey(event) && (props.node.kind === 'list' || props.node.kind === 'textbox')) {
        const action = undoRedoKey(event);
        const from = action === 'redo' ? redos : indents;
        const change = action && from.at(-1);
        if (change && el.contains(change.list) && change.text === change.list.textContent) {
          const expected = action === 'redo' ? change.before : change.after;
          if (JSON.stringify(Array.from(change.list.children, typedItem)) === JSON.stringify(expected)) {
            event.preventDefault();
            event.stopPropagation();
            from.pop();
            (action === 'redo' ? indents : redos).push(change);
            setListItems(change.list, action === 'redo' ? change.after : change.before);
            onInput();
            return;
          }
        }
      }
      // Back in a cell after a command from its menu, before typing: the held key's repeats and history are the deck's.
      const back = reentryKey(slideId, path, cell, event);
      if (back) {
        event.preventDefault();
        event.stopPropagation();
        if (cell && back !== 'drop') cellHistory(slideId, path, cell, back);
        return;
      }
      // In a table cell with nothing unsaved, undo and redo are the deck's; typing goes on in the cell with the same words.
      const history = cell && props.node.kind === 'table' && !pending && !isComposingKey(event) ? undoRedoKey(event) : null;
      if (cell && history && (history === 'undo' || !typed)) {
        event.preventDefault();
        event.stopPropagation();
        cellHistory(slideId, path, cell, history);
        return;
      }
      const direction = isComposingKey(event) ? null : undoRedoKey(event);
      const wentOverList = direction && ((!typed && travelTypedList(direction)) || (!steps && travelListStart(el, direction)));
      if (wentOverList || (direction && steps)) {
        event.preventDefault();
        event.stopPropagation();
        if (!wentOverList) travel(direction);
        return;
      }
      // The menu key in a table cell opens the cell's menu there; typing comes back to the cell after it.
      if (cell && props.node.kind === 'table' && isContextMenuKey(event) && !isComposingKey(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        flush();
        menuFromKeyboard = { slideId, path, cell, at: performance.now() };
        const box = el.getBoundingClientRect();
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: box.left + Math.min(box.width / 2, 24), clientY: box.bottom - 4 }));
        return;
      }
      if (!isComposingKey(event) && isStrikeKey(event, isApplePlatform())) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) formatEditor('strikeThrough');
        return;
      }
      if (!isComposingKey(event)) {
        const apple = isApplePlatform();
        const inTable = props.node.kind === 'table';
        const move = inTable ? null : layerMoveKey(event, apple);
        if (move === 'forward' || move === 'backward') {
          event.preventDefault();
          event.stopPropagation();
          indent(move === 'backward');
          return;
        }
        const side = textAlignKey(event, apple);
        const align = inTable && side === 'justify' ? null : side;
        const list = props.node.kind === 'text' || props.node.kind === 'list' ? listKey(event, apple) : null;
        const size = textSizeKey(event, apple);
        if (align || list || size) {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          if (size && sizeWords(el, editorRange(el), { step: size }, selectedBackward(el))) return;
          flush();
          if (align) {
            alignSelectionText(align, editorSelectionLines());
            return;
          }
          const caret = editorCaretOffset();
          if (list) toggleSelectionList(list);
          else if (size) {
            stepSelectionTextSize(size, shownFontSize);
            showSavedMarks();
          }
          setTimeout(() => {
            if (!activeEditor()) return;
            if (caret === null) focusEditor();
            else focusEditorAt(caret);
          }, 0);
          return;
        }
      }
      if (cell && (event.key === 'Backspace' || event.key === 'Delete') && !event.altKey && !event.metaKey && !event.ctrlKey && !isComposingKey(event) && edgeKey(event.key, event.repeat)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // In a text with tab stops Tab writes a tab, except at the start of a list item, where it moves the item.
      if (event.key === 'Tab' && !event.shiftKey && !isComposingKey(event) && !event.altKey && !event.ctrlKey && !event.metaKey && 'tabs' in props.node && props.node.tabs && !caretStartsItem(el)) {
        event.preventDefault();
        document.execCommand('insertHTML', false, TAB_HTML);
        return;
      }
      // Tab goes to the card of the link the caret is in; elsewhere outside lists and tables, Tab and Shift+Tab indent the caret's line.
      if (event.key === 'Tab' && !isComposingKey(event) && !event.altKey && !event.ctrlKey && !event.metaKey && props.node.kind !== 'list' && props.node.kind !== 'table') {
        if (!caretList()) {
          event.preventDefault();
          const back = shiftMeant(event, el);
          if (back || !focusLinkCard()) indent(back);
          return;
        }
      }
      if (event.key === 'Escape') {
        // Escape while composing dismisses the input method's candidates, nothing more.
        if (isComposingKey(event)) return;
        event.preventDefault();
        event.stopPropagation();
        flush();
        useView.getState().endTextEdit();
        return;
      }
      // ⌘K with text selected opens the format bar's link field; a caret in a link is handled by TextLinkCard.
      if (isLinkKey(event, isApplePlatform())) {
        event.preventDefault();
        const range = editorRange(el);
        if (!isComposingKey(event) && !event.repeat && range && !range.collapsed) useUi.getState().requestLink();
        return;
      }
      if (cell && props.node.kind === 'table' && (event.key === 'Tab' || event.key === 'Enter') && !breaksLine(event, shiftMeant(event, el))) {
        if (isComposingKey(event) || event.altKey) return;
        event.preventDefault();
        event.stopPropagation();
        flush();
        const next = event.metaKey || event.ctrlKey ? null : stepTableCell(props.node, cell, event.key, shiftMeant(event, el));
        if (next) useView.getState().startTextEdit({ slideId, path, cell: next });
        else useView.getState().endTextEdit();
        return;
      }
      if (event.key === 'Enter' && (options.lineBreakOnEnter || shiftMeant(event, el) || breaksLine(event, false)) && !isComposingKey(event)) {
        event.preventDefault();
        if (drawnByLine(el) && !caretList()) {
          joined = true;
          document.execCommand('insertParagraph');
          joined = false;
        } else breakLine();
        return;
      }
      if ((event.key === 'Tab' || event.key === 'Backspace') && !event.altKey && !event.metaKey && !event.ctrlKey &&
          !isComposingKey(event) && (props.node.kind === 'list' || props.node.kind === 'textbox')) {
        const list = caretList();
        if (!list || (event.key === 'Backspace' && !startsNestedItem(list))) return;
        event.preventDefault();
        event.stopPropagation();
        indent(event.key === 'Backspace' || shiftMeant(event, el));
        return;
      }
    };
    const onPaste = (event: ClipboardEvent): void => {
      event.preventDefault();
      event.stopPropagation();
      const data = event.clipboardData;
      const before = { text: data?.getData('text/plain') ?? '', html: data?.getData('text/html') ?? '', files: Array.from(data?.files ?? []) };
      const plain = takePlainAsked();
      if (cell && !plain && pasteCellsAt(slideId, path, cell, data)) return;
      const cleaned = cleanPaste(before, plain);
      const note = pasteNote(before, cleaned, true);
      if (note) toast.add({ title: note });
      if (cleaned === 'nothing' || cleaned.text === '') return;
      pasteIntoText(el, { ...cleaned, plain, copied: copiedWords(before.html) }, (href) => relinkSelection(el, href));
    };
    const onCopy = (event: ClipboardEvent): void => {
      const range = editorRange(el);
      const words = range && !range.collapsed ? selectedWords(el, range) : undefined;
      if (!words || !copyWords(event, words)) return;
      event.stopPropagation();
      if (event.type === 'cut') document.execCommand('delete');
    };
    const onBlur = (event: FocusEvent): void => {
      const selection = window.getSelection();
      if (selection?.rangeCount && el.contains(selection.getRangeAt(0).startContainer)) {
        savedRange = selection.getRangeAt(0).cloneRange();
        savedBackward = isBackward(selection);
      }
      if (staysInSession(event.relatedTarget)) return;
      flush();
    };
    const forgetSelection = (): void => {
      savedRange = null;
    };
    const watching = new AbortController();
    watchToolbarFocus({
      ready: () => active === el && el.isConnected && !composing,
      focus: focusEditor,
      end: () => {
        flush();
        useView.getState().endTextEdit();
      },
    }, watching.signal);
    const { steps, stop } = watchTyping(el, { apple: isApplePlatform(), onHistory: (direction) => travel(direction), onLink: () => announce(uiText('Link added')) });
    const releaseInput = registerInput({ id: slideId, composing: () => composing, flush, caret: editorCaretOffset });
    el.addEventListener('compositionstart', startComposition);
    el.addEventListener('compositionend', finishComposition);
    el.addEventListener('input', onInput);
    el.addEventListener('keydown', onKey);
    el.addEventListener('paste', onPaste);
    el.addEventListener('copy', onCopy);
    el.addEventListener('cut', onCopy);
    el.addEventListener('blur', onBlur);
    for (const type of ['keydown', 'pointerdown']) el.addEventListener(type, forgetSelection, { capture: true, signal: watching.signal });
    watchWordDrag(el, { apple: isApplePlatform(), link: (href) => relinkSelection(el, href), signal: watching.signal });
    document.execCommand('defaultParagraphSeparator', false, 'p');
    return () => {
      el.removeEventListener('compositionstart', startComposition);
      el.removeEventListener('compositionend', finishComposition);
      el.removeEventListener('input', onInput);
      el.removeEventListener('keydown', onKey);
      el.removeEventListener('paste', onPaste);
      el.removeEventListener('copy', onCopy);
      el.removeEventListener('cut', onCopy);
      el.removeEventListener('blur', onBlur);
      watching.abort();
      stop();
      refresh.current = () => undefined;
      // The element may already be detached; its content is still readable.
      flush();
      releaseInput();
      settleFreshTextBox(slideId, path, typed);
      typingEnds(start, { slideId, path, step: session.current, typed, cell: cell !== undefined, saved: (node) => readNode(node, el, cell) === null });
      if (active === el) active = null;
      savedRange = null;
    };
    // The editor mounts once per session; later model changes must not reset the typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => refresh.current(), [props.node]);
}

const editableProps = {
  contentEditable: true,
  suppressContentEditableWarning: true,
  spellCheck: true,
  'data-open-artifacts-editing': '',
} as const;

function TextNodeEditor(props: TextEditorProps & { node: TextNode }): ReactNode {
  const { node, path } = props;
  const ref = useRef<HTMLElement>(null);
  const options = useRenderOptions();
  // The content goes in first: fitting an editor that is still empty finds that it fits, and drops the fit.
  useEditable(ref, props, () => textHtml(node), { lineBreakOnEnter: true, placeholder: isPlaceholder(node) });
  useTextFit(ref, fitOf(node), [node]);
  const Tag = node.tag;
  const style = toReactStyle(node.style, { resolveUrl: options.resolveSrc });
  if (node.fit === 'grow') style.flexShrink = 0;
  Object.assign(style, columnsStyle(node.columns));
  if (!props.insideShape) Object.assign(style, uprightSize(node.style, path.length === 1));
  if (setsOwnBreaks(node)) style.textWrap = 'wrap';
  return <Tag ref={ref as RefObject<HTMLHeadingElement>} lang={node.lang} dir={node.dir} className="open-artifacts-text" data-open-artifacts-path={props.insideShape ? undefined : pathKey(path)} data-open-artifacts-kind={props.insideShape ? undefined : 'text'} {...tabsAttribute(node.tabs)} style={style} {...editableProps} />;
}

function ListEditor(props: TextEditorProps & { node: ListNode }): ReactNode {
  const { node, path } = props;
  const ref = useRef<HTMLElement>(null);
  const options = useRenderOptions();
  useEditable(ref, props, () => textHtml(node), { lineBreakOnEnter: false, placeholder: isPlaceholder(node) });
  useTextFit(ref, fitOf(node), [node]);
  const Tag = node.tag;
  const style = withItemMargin(toReactStyle(node.style, { resolveUrl: options.resolveSrc }), node.itemMargin);
  if (node.fit === 'grow') style.flexShrink = 0;
  Object.assign(style, columnsStyle(node.columns));
  if (setsOwnBreaks(node)) style.textWrap = 'wrap';
  return <Tag ref={ref as RefObject<never>} lang={node.lang} className="open-artifacts-list" data-open-artifacts-path={props.insideShape ? undefined : pathKey(path)} data-open-artifacts-kind={props.insideShape ? undefined : 'list'} {...tabsAttribute(node.tabs)} style={style} start={node.start} reversed={node.reversed} {...editableProps} />;
}

function TextBoxEditor(props: TextEditorProps & { node: TextBoxNode }): ReactNode {
  const { node, path } = props;
  const ref = useRef<HTMLDivElement>(null);
  const options = useRenderOptions();
  useEditable(ref, props, () => textHtml(node), { lineBreakOnEnter: false, placeholder: isPlaceholder(node) });
  useTextFit(ref, fitOf(node), [node]);
  const style = toReactStyle(node.style, { resolveUrl: options.resolveSrc }) as CSSProperties & Record<string, string | number>;
  if (node.indent !== undefined) style['--open-artifacts-indent'] = `${node.indent}px`;
  if (node.fit === 'grow') style.flexShrink = 0;
  Object.assign(style, columnsStyle(node.columns), uprightSize(node.style, path.length === 1));
  if (setsOwnBreaks(node)) style.textWrap = 'wrap';
  return <div ref={ref} lang={node.lang} dir={node.dir} className="open-artifacts-textbox" data-open-artifacts-path={pathKey(path)} data-open-artifacts-kind="textbox" {...tabsAttribute(node.tabs)} style={style} {...editableProps} />;
}

function mergedSpan({ colspan = 1, rowspan = 1 }: TableCell): { colSpan?: number; rowSpan?: number } {
  return { ...(colspan > 1 ? { colSpan: colspan } : {}), ...(rowspan > 1 ? { rowSpan: rowspan } : {}) };
}

const typedCellStyle: CSSProperties = { outline: '2px solid var(--color-chrome-accent)', outlineOffset: -2, cursor: 'text' };

/** One table cell being typed into. Beside pictures only its words are editable, and a press anywhere else in the cell goes to them. */
function CellEditor(props: TextEditorProps & { resolved: StyleMap; node: TableNode; cell: readonly [number, number] }): ReactNode {
  const { node, cell, resolved } = props;
  const rtl = useContext(RightToLeft);
  const ref = useRef<HTMLElement>(null);
  const data = node.rows[cell[0]]!.cells[cell[1]]!;
  useEditable(ref, props, () => cellHtml(data), { lineBreakOnEnter: true, placeholder: false });
  const Cell = data.tag;
  const reads = cellReadsRtl(data, resolved, rtl);
  const frame = { ...mergedSpan(data), dir: reads === rtl ? undefined : 'rtl', 'data-open-artifacts-cell': `${cell[0]}:${cell[1]}`, style: { ...cellBoxStyle(resolved, reads), ...typedCellStyle } };
  if (!cellPictures(data).length) return <Cell ref={ref as RefObject<HTMLTableCellElement>} {...frame} {...editableProps} />;
  return (
    <Cell
      {...frame}
      onPointerDown={(event) => event.button === 0 && event.stopPropagation()}
      onMouseDown={(event) => pressBesideWords(event.nativeEvent, ref.current)}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <CellBody cell={data} style={resolved} words={<div ref={ref as RefObject<HTMLDivElement>} style={{ minWidth: 2, minHeight: '1lh', outline: 'none' }} {...editableProps} />} />
    </Cell>
  );
}

function TableEditor(props: TextEditorProps & { node: TableNode }): ReactNode {
  const { node, path, cell } = props;
  const rtl = useContext(RightToLeft);
  const styles = tableCellStyles(node);
  const ref = useRef<HTMLDivElement>(null);
  const options = useRenderOptions();
  useColumnFit(ref, node, cell?.join(':'));
  useTextFit(ref, node.fit, [node]);
  const style = toReactStyle(node.style, { resolveUrl: options.resolveSrc });
  if (node.fit === 'grow') style.flexShrink = 0;
  return (
    <div ref={ref} className="open-artifacts-tablebox" data-open-artifacts-path={pathKey(path)} data-open-artifacts-kind="table" style={style}>
      <table className="open-artifacts-table" data-cells={node.ownCells ? '' : undefined}>
        {node.colWidths?.length ? <colgroup>{node.colWidths.map((width, i) => <col key={i} style={{ width }} />)}</colgroup> : null}
        <tbody>
          {node.rows.map((row, r) => (
            <tr key={r} style={{ ...toReactStyle(row.style), ...(row.height ? { height: row.height } : {}) }}>
              {row.cells.map((c, k) => {
                if (c.covered) return null;
                if (cell && cell[0] === r && cell[1] === k) {
                  // Keyed per edited cell, so switching cells remounts (React never reuses browser-owned content).
                  return <CellEditor key={`edit-${r}-${k}`} {...props} node={node} cell={[r, k]} resolved={styles(r, k)} />;
                }
                const Cell = c.tag;
                const reads = cellReadsRtl(c, styles(r, k), rtl);
                return (
                  <Cell key={`view-${r}-${k}`} {...mergedSpan(c)} dir={reads === rtl ? undefined : 'rtl'} data-open-artifacts-cell={`${r}:${k}`} style={cellBoxStyle(styles(r, k), reads)}>
                    <CellBody cell={c} style={styles(r, k)} />
                  </Cell>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Draws the node being edited. */
export function TextEditor(props: TextEditorProps): ReactNode {
  switch (props.node.kind) {
    case 'text':
      // A new tag is a new element, which has to be written and listened to again.
      return <TextNodeEditor key={props.node.tag} {...props} node={props.node} />;
    case 'list':
      return <ListEditor key={props.node.tag} {...props} node={props.node} />;
    case 'textbox':
      return <TextBoxEditor {...props} node={props.node} />;
    case 'table':
      return <TableEditor {...props} node={props.node} />;
  }
}
