/**
 * Which `$…$` of the text may turn into a formula, and the edit that turns one: not in the title, in code or right
 * beside another formula, nor where its words are suggested in part or by someone else. Pure.
 */
import { NOT_TEXT, formulaTyped, formulasIn } from '@openartifactsai/docs-core';
import type { Node as PMNode } from 'prosemirror-model';
import { type EditorState, TextSelection, type Transaction } from 'prosemirror-state';
import { isFormulaMark, isSuggestionMark, schema } from '../editor/schema.ts';
import { suggestingNow } from '../suggest/mode.ts';
import type { Span } from './formulas.ts';

/** The most formulas one paste makes. */
const MOST_PASTED = 200;

const latex = () => schema.marks.code!.create({ language: 'latex' });

const struck = (node: PMNode): boolean => node.marks.some(mark => mark.type === schema.marks.suggestDel);

/** A text block's line as it reads, with where in the doc each character is; code and chips are no text. */
function readLine(block: PMNode, start: number, skipStruck: boolean): { line: string; at: number[] } {
  let line = '';
  const at: number[] = [];
  block.forEach((node, offset) => {
    if (skipStruck && struck(node)) return;
    const text = node.isText && !node.marks.some(mark => mark.type === schema.marks.code) ? (node.text ?? '') : NOT_TEXT.repeat(node.nodeSize);
    for (let index = 0; index < text.length; index++) at.push(start + offset + index);
    line += text;
  });
  return { line, at };
}

/** The doc's title: a heading 1 it begins with. */
function inTitle(state: EditorState, pos: number): boolean {
  const $pos = state.doc.resolve(pos);
  return $pos.depth === 1 && $pos.index(0) === 0 && $pos.parent.type === schema.nodes.paragraph && $pos.parent.attrs.heading === 1;
}

/** The nearest node beside a stretch, past what is struck while the person suggests. */
function nodeBeside(state: EditorState, { from, to }: Span, way: -1 | 1): PMNode | null {
  let $at = state.doc.resolve(way < 0 ? from : to);
  for (;;) {
    const node = way < 0 ? $at.nodeBefore : $at.nodeAfter;
    if (!node || !suggestingNow() || !struck(node)) return node;
    $at = state.doc.resolve($at.pos + way * node.nodeSize);
  }
}

/** Whether a formula can be at a place: in text that is no title or code, and not right beside another formula. */
export function takesFormula(state: EditorState, span: Span): boolean {
  const { parent } = state.doc.resolve(span.from);
  if (!parent.inlineContent || parent.type.spec.code || inTitle(state, span.from)) return false;
  return ![nodeBeside(state, span, -1), nodeBeside(state, span, 1)].some(node => node?.marks.some(isFormulaMark));
}

/** Which suggestions are the person's own; null when they write, not suggest. */
export type Mine = (id: string) => boolean;

/** Whose words a stretch is: `plain`, no suggestion about it; while suggesting, all the person's `own`, or some or all of them `saved`. */
type Standing = 'plain' | 'own' | 'saved';

function standingOf(state: EditorState, { from, to }: Span, mine: Mine | null): Standing | null {
  const $from = state.doc.resolve(from);
  let ownBlock = false;
  for (let depth = $from.depth; depth > 0; depth--) {
    const { suggestId, suggestOp } = $from.node(depth).attrs;
    if (!suggestId) continue;
    if (!mine?.(String(suggestId)) || suggestOp !== 'ins') return null;
    ownBlock = true;
  }
  const kinds = new Set<Standing | null>();
  state.doc.nodesBetween(from, to, node => {
    if (!node.isText) return;
    const suggested = node.marks.filter(isSuggestionMark);
    if (!suggested.length) kinds.add(ownBlock ? 'own' : 'saved');
    else kinds.add(mine && suggested.length === 1 && suggested[0]!.type === schema.marks.suggestIns && mine(String(suggested[0]!.attrs.suggestId)) ? 'own' : null);
  });
  if (!kinds.size || kinds.has(null) || (kinds.has('saved') && ownBlock)) return null;
  return !mine ? 'plain' : kinds.has('saved') ? 'saved' : 'own';
}

function additionsIn(state: EditorState, { from, to }: Span): Turn['added'] {
  const added: Turn['added'] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText || !node.marks.some(isSuggestionMark)) return;
    const piece = { from: Math.max(from, pos), to: Math.min(to, pos + node.nodeSize) };
    added.push({ ...piece, text: state.doc.textBetween(piece.from, piece.to) });
  });
  return added;
}

/** Whether the words of a stretch all have one look. */
function oneLook(state: EditorState, { from, to }: Span): boolean {
  const looks = new Set<string>();
  state.doc.nodesBetween(from, to, node => {
    if (node.isText) looks.add(JSON.stringify(node.marks.filter(mark => !isSuggestionMark(mark)).map(mark => mark.toJSON())));
  });
  return looks.size === 1;
}

const inBackquotes = (line: string, from: number): boolean => (line.slice(0, from).match(/`/g)?.length ?? 0) % 2 === 1;

export interface Turn extends Span {
  tex: string;
  standing: Standing;
  /** The person's own additions among words that are the doc's. */
  added: Array<Span & { text: string }>;
}

/** The stretch of the doc a `$…$` of a line covers, when it may turn into a formula there. */
function turnOf(state: EditorState, { line, at }: ReturnType<typeof readLine>, found: { from: number; to: number; tex: string }, mine: Mine | null): Turn | null {
  const from = at[found.from]!;
  const to = at[found.to - 1]! + 1;
  const span = { from, to };
  if (to - from !== found.to - found.from || inBackquotes(line, found.from)) return null;
  if (!takesFormula(state, span) || !oneLook(state, span)) return null;
  const standing = standingOf(state, span, mine);
  return standing && { ...span, tex: found.tex, standing, added: standing === 'saved' ? additionsIn(state, span) : [] };
}

/** Takes the dollar signs off, and gives what is between them the look of a formula and no other. */
export function turn(tr: Transaction, { from, to }: Span): Transaction {
  return tr
    .delete(to - 1, to)
    .delete(from, from + 1)
    .removeMark(from, to - 2)
    .addMark(from, to - 2, latex());
}

/** The `$…$` right before the caret that `next`, typed now (null: a line break), would turn into a formula. */
export function turnAtCaret(state: EditorState, next: string | null, mine: Mine | null): Turn | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $head, head } = selection;
  if (!$head.parent.inlineContent || $head.parent.type.spec.code || $head.parent.textBetween(Math.max(0, $head.parentOffset - 1), $head.parentOffset) !== '$') return null;
  const read = readLine($head.parent, $head.start(), mine !== null);
  const end = read.at.filter(pos => pos < head).length;
  const found = formulaTyped(read.line.slice(0, end), next ?? read.line.slice(end));
  return found && turnOf(state, read, found, mine);
}

/** The formulas written out in a stretch of the doc, from the last to the first. */
export function turnsIn(state: EditorState, { from, to }: Span, mine: Mine | null): Turn[] {
  const turns: Turn[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return !node.type.spec.code;
    if (node.type.spec.code || !node.textContent.includes('$')) return false;
    const read = readLine(node, pos + 1, mine !== null);
    let last = -1;
    for (const found of formulasIn(read.line)) {
      const each = turns.length < MOST_PASTED ? turnOf(state, read, found, mine) : null;
      if (!each || each.from < from || each.to > to || each.from === last) continue;
      turns.push(each);
      last = each.to;
    }
    return false;
  });
  return turns.reverse();
}
