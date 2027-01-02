/**
 * Commands the text keys run on the selected text boxes: strikethrough,
 * lists, a size step and alignment. Each is one undo step.
 */

import { uiText } from '../i18n/locale.ts';
import { useDeck, type HistoryStep } from '../state/deck.ts';
import { tableScopeAt } from '../state/table.ts';
import { useView, type TextEdit } from '../state/view.ts';
import { alignLines, alignTableColumns, cellStyle, changeTableCell, clearTableFormat, firstCell, editTextSubject, isTextual, nodeAt, nodeText, patchStyle, pathKey, changeList, strikeTableWords, tableIsStruck, textSubject, updateNodeAt, type CssProperty, type LineSpan, type NodePath, type SlideNode, type StyleMap, type StylePatch, type TableCell, type TableNode, type TableScope } from '@openartifactsai/slides-core';
import type { TextSpan } from '../lib/caret-offset.ts';
import { keepsLines, lineAsList, type ListTag } from '../lib/hand-list.ts';
import { highlightWhole, isHighlightedAll, type TextPlace } from '../lib/highlight-whole.ts';
import { allMarked, markText, type TextMark } from '../lib/text-controls.ts';
import { stepFontSize, type KeyedAlign } from '../lib/text-keys.ts';
import { cellReadsRtl, cellSide, type CellSide } from '../lib/text-lines.ts';
import { textTargets } from '../lib/text-targets.ts';
import { sizeTableType, withTypeInside } from '../lib/whole-type.ts';
import { changeSlide, currentSlide, redo, selectedPaths, undo, updateNodes } from './commands.ts';

/** The texts and tables selected, or the texts in the containers selected, with their paths. */
function selectedText(): Array<{ path: NodePath; node: SlideNode }> {
  const slide = currentSlide();
  if (!slide) return [];
  return textTargets(slide, selectedPaths()).paths.map((path) => ({ path, node: textSubject(nodeAt(slide, path)!) }));
}

/** Updates those texts in one step. */
function updateText(entries: readonly { path: NodePath }[], label: string, fn: (node: SlideNode, path: NodePath) => SlideNode): boolean {
  return updateNodes(entries.map(({ path }) => path), label, fn);
}

const MARK_STEPS: Readonly<Record<TextMark, string>> = {
  b: uiText('Bold'),
  i: uiText('Italic'),
  u: uiText('Underline'),
  sup: uiText('Superscript'),
  sub: uiText('Subscript'),
};

/** Puts a mark on all of the selected text, or takes it off when all of that has it; in a table, on the part picked. */
export function toggleSelectionMark(mark: TextMark): boolean {
  const entries = selectedText();
  if (!entries.length) return false;
  const on = !allMarked(entries.map(({ node, path }) => ({ node, scope: tableScopeAt(path) })), mark);
  return updateText(entries, MARK_STEPS[mark], (node, path) => markText({ node, scope: tableScopeAt(path) }, mark, on));
}

/** Whether all the words of the selected texts, or of the cells picked in a table, are highlighted. */
export function selectionIsHighlighted(): boolean {
  return isHighlightedAll(selectedText().map(({ path, node }) => ({ node, scope: tableScopeAt(path) })));
}

/** Highlights the selected texts or picked cells, or takes their highlight off when all of it has one. `placeOf` says how a text is drawn. */
export function toggleSelectionHighlight(placeOf: (path: NodePath) => TextPlace): boolean {
  const on = !selectionIsHighlighted();
  return updateText(selectedText(), uiText('Highlight'), (node, path) =>
    editTextSubject(node, (subject) => highlightWhole({ node: subject, scope: tableScopeAt(path) }, on, placeOf(path))));
}

const PLAIN: StylePatch = { 'font-weight': undefined, 'font-style': undefined, 'text-decoration': undefined, 'text-transform': undefined, background: undefined };

/** Takes the formatting off the selected texts, but not the fill off a shape; off the words in the picked cells of a table. */
export function clearSelectionFormat(): boolean {
  return updateText(selectedText(), uiText('Clear formatting'), (node, path) =>
    node.kind === 'table'
      ? clearTableFormat(node, tableScopeAt(path))
      : editTextSubject(node, (text) => ({ ...text, style: patchStyle(text.style, PLAIN) }) as SlideNode));
}

/** Whether a text starts on the right: by its own direction, else the slide's. */
export function readsRightToLeft(node: SlideNode): boolean {
  return ((node.kind === 'text' && node.dir) || currentSlide()?.dir) === 'rtl';
}

/** Whether a text command has text boxes to act on. */
export function hasSelectedText(): boolean {
  return selectedText().length > 0;
}

function withStyle(style: StyleMap, property: CssProperty, value: string | undefined): StyleMap {
  const next = { ...style };
  if (value === undefined) delete next[property];
  else next[property] = value;
  return next;
}

/** ⇧⌘X on whole text boxes, or on the part of a table picked: struck through, or back to plain when all of them are. */
export function toggleSelectionStrike(): boolean {
  const entries = selectedText();
  if (entries.length === 0) return false;
  const struck = entries.every(({ node, path }) => {
    const scope = tableScopeAt(path);
    return node.kind === 'table' && scope ? tableIsStruck(node, scope) : /line-through/.test(node.style['text-decoration'] ?? '');
  });
  return updateText(entries, uiText('Strikethrough'), (node, path) => {
    const scope = tableScopeAt(path);
    if (node.kind === 'table' && scope) return strikeTableWords(node, scope, !struck);
    return editTextSubject(node, (n) => ({ ...n, style: withStyle(n.style, 'text-decoration', struck ? undefined : 'line-through') } as SlideNode));
  });
}

/** ⇧⌘7 / ⇧⌘8: the selected text as a numbered or bulleted list, or plain text when it already is one. */
export function toggleSelectionList(kind: 'ol' | 'ul'): boolean {
  const entries = selectedText().filter(({ node }) => node.kind === 'text' || node.kind === 'list');
  if (entries.length === 0) return false;
  const already = entries.every(({ node }) => node.kind === 'list' && node.tag === kind);
  return updateText(entries, uiText('List'), (node) => changeList(node, already ? null : kind, currentSlide()?.dir));
}

/** ⇧⌘. / ⇧⌘,: each selected text box, or cell picked in a table, one size bigger or smaller than it shows now. */
export function stepSelectionTextSize(direction: 1 | -1, shownSize: (path: NodePath) => number | null): boolean {
  const sizes = new Map<string, { shown: number; next: number }>();
  const entries = selectedText();
  for (const { path, node } of entries) {
    const shown = shownSize(path);
    if (shown === null) continue;
    const next = stepFontSize(shown, direction);
    if (next !== shown || node.kind === 'table') sizes.set(pathKey(path), { shown, next });
  }
  if (sizes.size === 0) return false;
  return updateText(entries, direction > 0 ? uiText('Bigger text') : uiText('Smaller text'), (node, path) => {
    const size = sizes.get(pathKey(path));
    if (!size) return node;
    if (node.kind === 'table') return sizeTableType(node, tableScopeAt(path), (own) => stepFontSize(own, direction), size.shown);
    return editTextSubject(node, (n) => withTypeInside(n, { ...n, style: withStyle(n.style, 'font-size', `${size.next}px`) } as SlideNode, size.shown));
  });
}

/** The side the words of the first picked cell stand on. */
export function shownCellSide(table: TableNode, scope: TableScope): CellSide | null {
  const [row, column] = firstCell(scope);
  const cell = table.rows[row]?.cells[column];
  if (!cell) return null;
  const style = cellStyle(table, row, column);
  return cellSide(style['text-align'], cellReadsRtl(cell, style, currentSlide()?.dir === 'rtl'));
}

/** Puts the selected text on a side: all of it, or the `lines` of it while it is typed into. Cells picked in a table do not justify. */
export function alignSelectionText(align: KeyedAlign, lines: LineSpan | null = null): boolean {
  const entries = selectedText();
  if (entries.length === 0) return false;
  return updateText(entries, uiText('Align'), (node, path) => {
    if (node.kind === 'table') {
      const scope = tableScopeAt(path);
      if (scope) return align === 'justify' || align === shownCellSide(node, scope) ? node : alignTableColumns(node, scope, align);
    }
    return editTextSubject(node, (n) => {
      if (isTextual(n)) return alignLines(n, align, lines ?? undefined, { rtl: readsRightToLeft(n), spelled: node.kind === 'shape' });
      return { ...n, style: withStyle(n.style, 'text-align', align === 'left' ? undefined : align) } as SlideNode;
    });
  });
}

/** The last list made of a typed line, while undo and redo can still go over it. */
let typedList: { step: HistoryStep; edit: TextEdit; text: TextSpan; list: TextSpan } | null = null;

const caretAt = (place: number): TextSpan => ({ anchor: place, focus: place });

/** Starts the text being edited over, with the caret at `caret`. */
function editAgain(edit: TextEdit, caret: TextSpan): void {
  useView.getState().startTextEdit({ ...edit, caret, refresh: (edit.refresh ?? 0) + 1 });
}

/** Writes `cell` over the table cell being typed into, all of whose words are saved, and types on in it at `caret`. */
export function replaceTypedCell(label: string, cell: TableCell, caret: number): void {
  const edit = useView.getState().textEdit;
  const at = edit?.cell;
  if (!edit || !at) return;
  const made = changeSlide(edit.slideId, label, (slide) => updateNodeAt(slide, edit.path, (node) => (node.kind === 'table' ? changeTableCell(node, at, () => cell) : node)));
  if (made) editAgain(edit, caretAt(caret));
}

/**
 * Makes the line the caret is in a list, as an undo step of its own: `typed`
 * characters at its start asked for that, and go. `caret` is the caret's
 * place in the text, all of which is saved.
 */
export function startTypedList(tag: ListTag, typed: number, caret: number): boolean {
  const edit = useView.getState().textEdit;
  const slide = currentSlide();
  const node = edit && slide && nodeAt(slide, edit.path);
  const text = node && textSubject(node);
  if (!edit || text?.kind !== 'text') return false;
  const lines = nodeText(text).split('\n');
  const at = nodeText(text).slice(0, caret).split('\n').length - 1;
  const start = lines.slice(0, at).join('\n').length + (at ? 1 : 0);
  if (caret - start !== typed || keepsLines(lines, text.tag !== 'p')) return false;
  const made = changeSlide(edit.slideId, uiText('List'), (current) =>
    updateNodeAt(current, edit.path, (old) => {
      const words = textSubject(old);
      const next = words.kind === 'text' ? lineAsList(words, at, tag, old.kind === 'shape') : null;
      // An item with no words yet stays in its shape while it is typed in.
      if (old.kind === 'shape') return next?.kind === 'list' ? { ...old, label: next } : old;
      return next ?? old;
    }));
  if (!made) return false;
  const list = caretAt(caret - typed);
  typedList = { step: useDeck.getState().undo.at(-1)!, edit, text: caretAt(caret), list };
  editAgain(edit, list);
  return true;
}

/** Undoes or redoes a list made of a typed line, and types on where that was. False when it is not the next step. */
export function travelTypedList(kind: 'undo' | 'redo'): boolean {
  const made = typedList;
  const edit = useView.getState().textEdit;
  if (!made || edit?.slideId !== made.edit.slideId || pathKey(edit.path) !== pathKey(made.edit.path) || useDeck.getState()[kind].at(-1) !== made.step) return false;
  if (kind === 'undo') undo();
  else redo();
  editAgain(edit, kind === 'undo' ? made.text : made.list);
  return true;
}
