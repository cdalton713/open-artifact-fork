/**
 * The formulas in the text: stretches of words marked as LaTeX. One that can be drawn is drawn, and its source is kept
 * out of sight, unless it is the one the person opened. Which one is open is kept in the editor's state, with the place
 * of one just started that has no LaTeX yet.
 */
import { drawsAsFormula } from '@openartifactsai/docs-core';
import { isHistoryTransaction } from 'prosemirror-history';
import { Mark, type Node as PMNode } from 'prosemirror-model';
import { type EditorState, PluginKey, TextSelection, type Transaction } from 'prosemirror-state';
import { isSyncedTransaction } from '../editor/binding.ts';
import { isFormulaMark, isSuggestionMark, schema } from '../editor/schema.ts';
import { writingSuggestion } from '../suggest/mode.ts';

export interface Span {
  from: number;
  to: number;
}

export interface Formula extends Span {
  tex: string;
}

/** A stretch of LaTeX: drawn, or left as its source where a suggestion changes only part of it, or it can't be drawn. */
interface Stretch extends Formula {
  drawn: boolean;
}

interface Piece extends Formula {
  suggested: readonly Mark[];
}

/** One suggestion strikes a formula and puts another in its place: each is drawn. */
function replaces(a: Piece, b: Piece): boolean {
  const [was, now] = [a.suggested, b.suggested];
  if (was.length !== 1 || now.length !== 1 || was[0]!.attrs.suggestId !== now[0]!.attrs.suggestId) return false;
  const kinds = new Set([was[0]!.type, now[0]!.type]);
  return kinds.has(schema.marks.suggestIns!) && kinds.has(schema.marks.suggestDel!);
}

function piecesIn(block: PMNode): Piece[] {
  const pieces: Piece[] = [];
  block.forEach((node, offset) => {
    if (!node.isText || !node.marks.some(isFormulaMark)) return;
    const suggested = node.marks.filter(isSuggestionMark);
    const last = pieces.at(-1);
    if (last?.to === offset && Mark.sameSet(last.suggested, suggested)) {
      last.tex += node.text ?? '';
      last.to += node.nodeSize;
    } else pieces.push({ from: offset, to: offset + node.nodeSize, tex: node.text ?? '', suggested });
  });
  return pieces;
}

const stretches = new WeakMap<PMNode, readonly Stretch[]>();

/** The stretches of LaTeX in a text block, at places in the block. */
function stretchesIn(block: PMNode): readonly Stretch[] {
  const known = stretches.get(block);
  if (known) return known;
  const found: Stretch[] = [];
  let group: Piece[] = [];
  const close = () => {
    const [first, second] = group;
    if (!first) return;
    if (group.length === 1 || (group.length === 2 && replaces(first, second!))) for (const { from, to, tex } of group) found.push({ from, to, tex, drawn: drawsAsFormula(tex) });
    else found.push({ from: first.from, to: group.at(-1)!.to, tex: group.map(piece => piece.tex).join(''), drawn: false });
    group = [];
  };
  for (const piece of piecesIn(block)) {
    if (group.length && group.at(-1)!.to !== piece.from) close();
    group.push(piece);
  }
  close();
  stretches.set(block, found);
  return found;
}

const NONE: readonly never[] = [];
const holding = new WeakMap<PMNode, boolean>();

/** Whether there is a drawn formula in a node, kept per node: an edit makes new nodes only where it changed. */
function holdsFormula(node: PMNode): boolean {
  if (node.isLeaf || node.type.spec.code) return false;
  let known = holding.get(node);
  if (known === undefined) {
    known = node.isTextblock ? stretchesIn(node).some(each => each.drawn) : node.children.some(holdsFormula);
    holding.set(node, known);
  }
  return known;
}

const absolute = ({ from, to, tex }: Stretch, start: number): Formula => ({ from: start + from, to: start + to, tex });

/** The formulas drawn in a text block, at places in the block. */
export const formulasInBlock = (block: PMNode): readonly Formula[] => (holdsFormula(block) ? stretchesIn(block).filter(each => each.drawn) : NONE);

const inDoc = new WeakMap<PMNode, readonly Formula[]>();

/** Every formula that can be drawn, open or not. */
export function drawnFormulas(doc: PMNode): readonly Formula[] {
  let known = inDoc.get(doc);
  if (known) return known;
  const found: Formula[] = [];
  doc.descendants((node, pos) => {
    if (!holdsFormula(node)) return false;
    if (node.isTextblock) for (const each of formulasInBlock(node)) found.push(absolute(each as Stretch, pos + 1));
    return !node.isTextblock;
  });
  known = found.length ? found : NONE;
  inDoc.set(doc, known);
  return known;
}

// ---- the open one ------------------------------------------------------------------------------------------------

/** What an edit says of the open formula: this one is, or none. */
interface FormulaMeta {
  open: Span | null;
}

export const formulaKey = new PluginKey<Span | null>('docFormulas');

export const setOpen = (tr: Transaction, open: Span | null): Transaction => tr.setMeta(formulaKey, { open } satisfies FormulaMeta);

/** The stretch of LaTeX that is open: the one the caret is in, of those the open span reaches. */
function stretchAt(doc: PMNode, span: Span, head: number): Formula | null {
  const $from = doc.resolve(span.from);
  if (!$from.parent.inlineContent) return null;
  const reached = stretchesIn($from.parent)
    .map(each => absolute(each, $from.start()))
    .filter(each => each.from < span.to && span.from < each.to);
  return reached.find(each => each.from <= head && head <= each.to) ?? reached[0] ?? null;
}

export const isOpenAnywhere = (state: EditorState): boolean => !!formulaKey.getState(state);

/** The open formula, which shows its source; null when none is, or it has no LaTeX yet. */
export function openFormula(state: EditorState): Formula | null {
  const span = formulaKey.getState(state);
  return span ? stretchAt(state.doc, span, state.selection.head) : null;
}

/** Where a formula was started that has no LaTeX yet, when the caret is there. */
export function startedFormula(state: EditorState): number | null {
  const span = formulaKey.getState(state);
  return span && span.from === span.to && state.selection.empty && state.selection.head === span.from ? span.from : null;
}

/** The formulas drawn now: every one but the open one. None where the page doesn't draw them (versions compared). */
export function closedFormulas(state: EditorState): readonly Formula[] {
  if (!formulaKey.get(state)) return NONE;
  const all = drawnFormulas(state.doc);
  const open = openFormula(state);
  return open ? all.filter(each => each.to < open.from || each.from > open.to) : all;
}

/** The words from one place to another begin with a drawn formula. */
export const beginsWithFormula = (state: EditorState, from: number, to: number): boolean => closedFormulas(state).some(each => each.from === from && each.to <= to);

/** Someone else's edit, or the page's own upkeep: not what the person at this page did. */
export function isOthers(tr: Transaction): boolean {
  const first: Transaction = tr.getMeta('appendedTransaction') ?? tr;
  return (isSyncedTransaction(tr) || isSyncedTransaction(first)) && !writingSuggestion();
}

/** Whether an edit that emptied `span` left what touches it on both sides. */
function wentAlone({ mapping }: Transaction, span: Span): boolean {
  const left = mapping.mapResult(span.from, -1);
  const right = mapping.mapResult(span.to, 1);
  return !left.deletedBefore && !right.deletedAfter;
}

/** Where the open span is after an edit: the person's words at its ends are part of it, another person's aren't. */
function mapOpen(tr: Transaction, open: Span): Span | null {
  const others = isOthers(tr);
  const out = others ? -1 : 1;
  const from = tr.mapping.map(open.from, -out);
  const to = tr.mapping.map(open.to, out);
  if (open.from === open.to) {
    if (!others) return from < to ? { from, to } : null;
    const at = tr.mapping.map(open.from, -1);
    return { from: at, to: at };
  }
  if (from < to) return { from, to };
  // All of its LaTeX went. Taken out by hand it can be written anew; taken out with the words beside it, it is gone.
  if (others || isHistoryTransaction(tr)) return null;
  return wentAlone(tr, open) ? { from, to: from } : null;
}

/** The open span after a transaction. It closes once the person's selection is no longer in it. */
export function nextOpen(tr: Transaction, open: Span | null, state: EditorState): Span | null {
  const meta = tr.getMeta(formulaKey) as FormulaMeta | undefined;
  if (meta) return meta.open;
  if (!open) return null;
  const span = tr.docChanged ? mapOpen(tr, open) : open;
  if (!span || isSyncedTransaction(tr) || !(tr.docChanged || tr.selectionSet)) return span;
  const { from, to, head, empty } = state.selection;
  if (span.from === span.to) return empty && head === span.from ? span : null;
  const now = stretchAt(state.doc, span, head);
  return now && now.from <= from && to <= now.to ? span : null;
}

// ---- marks -------------------------------------------------------------------------------------------------------

export const withoutFormula = (marks: readonly Mark[]): readonly Mark[] => marks.filter(mark => !isFormulaMark(mark));

/** The formatting of what is typed in a formula: that of the words there, as LaTeX. */
export function marksInFormula(state: EditorState, open: Formula | null): readonly Mark[] {
  const marks = open
    ? (state.doc.nodeAt(open.from)?.marks ?? NONE)
    : schema.marks.code!.create({ language: 'latex' }).addToSet(state.storedMarks ?? state.selection.$head.marks());
  return marks.filter(mark => !isSuggestionMark(mark));
}

/** The formatting the next words take at the caret where it isn't what the text there gives; null when it is. */
export function marksAtCaret(state: EditorState): readonly Mark[] | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $head, head } = selection;
  const now = state.storedMarks ?? $head.marks();
  const isLatex = now.some(isFormulaMark);
  const open = openFormula(state);
  if (startedFormula(state) !== null || (open && open.from <= head && head <= open.to)) return isLatex ? null : marksInFormula(state, open);
  if (!isLatex) return null;
  const beside = [$head.nodeBefore, $head.nodeAfter].some(node => node?.marks.some(isFormulaMark));
  const atEnd = closedFormulas(state).some(each => each.from === head || each.to === head);
  return beside && !atEnd ? null : withoutFormula(now);
}

/** The formatting a formula has all through, for its drawing, in the order the text nests it. */
export function marksHeldBy(doc: PMNode, { from, to }: Span): readonly Mark[] {
  const marks = doc.nodeAt(from)?.marks ?? NONE;
  const latex = marks.findIndex(isFormulaMark);
  let within = marks.slice(latex + 1);
  doc.nodesBetween(from, to, node => {
    if (node.isText) within = within.filter(mark => mark.isInSet(node.marks));
  });
  return [...marks.slice(0, latex + 1), ...within];
}

/** Whether a struck formula is one the person proposes to take out: keys pass over it. */
export const isStruck = (doc: PMNode, { from }: Span): boolean => !!doc.nodeAt(from)?.marks.some(mark => mark.type === schema.marks.suggestDel);

/**
 * How far a deletion by word or line goes when a formula is in its way: up to the formula, or over the whole of it when
 * only spaces are between it and the caret.
 */
export function clipAtFormulas(state: EditorState, { from, to }: Span, way: -1 | 1): Span {
  const met = closedFormulas(state).filter(each => each.from < to && each.to > from);
  const nearest = way < 0 ? met.at(-1) : met[0];
  if (!nearest) return { from, to };
  const between = way < 0 ? state.doc.textBetween(nearest.to, to, undefined, '\ufffc') : state.doc.textBetween(from, nearest.from, undefined, '\ufffc');
  if (!between.trim()) return way < 0 ? { from: nearest.from, to } : { from, to: nearest.to };
  return way < 0 ? { from: nearest.to, to } : { from, to: nearest.from };
}

/** `span`, with a command it begins or ends in the middle of taken whole. */
export function wholeCommands(tex: string, { from, to }: Span): Span {
  const within = (at: number) => (/^[A-Za-z]/.test(tex.slice(at)) ? (/\\[A-Za-z]*$/.exec(tex.slice(0, at))?.index ?? null) : null);
  return { from: within(from) ?? from, to: within(to) === null ? to : to + /^[A-Za-z]*/.exec(tex.slice(to))![0].length };
}
