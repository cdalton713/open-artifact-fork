/**
 * Where the caret may go around a drawn block whose source is closed. Nothing in a closed source can be typed in, so a
 * caret that lands there moves on to the text beside it, and a key that would walk into it selects the block whole.
 */
import type { Node as PMNode, ResolvedPos } from 'prosemirror-model';
import { type EditorState, NodeSelection, Selection, TextSelection, type Transaction } from 'prosemirror-state';
import { TableMap } from 'prosemirror-tables';

/** Whether the code block that starts at `pos` has its source closed. */
export type SourceClosed = (pos: number) => boolean;

type Way = -1 | 1;

const inCode = ($pos: ResolvedPos): boolean => $pos.depth > 0 && $pos.parent.type.name === 'codeBlock';

/** The closed block that holds the whole selection in its source, by where it starts. */
export function closedAround(selection: Selection, closed: SourceClosed): number | null {
  const { $from, $to } = selection;
  if (!inCode($from) || !$from.sameParent($to)) return null;
  const pos = $from.before();
  return closed(pos) ? pos : null;
}

/** Which way a caret was going when it landed in the block from `pos` to `end`: back, only when it came from after it. */
export const wayInto = (cameFrom: number | null, end: number): Way => (cameFrom !== null && cameFrom >= end ? -1 : 1);

/** The nearest place for a caret beside the block at `pos`: on in `way`, or else the other way, past other closed blocks. */
export function besideClosed(doc: PMNode, pos: number, way: Way, closed: SourceClosed): Selection | null {
  const block = doc.nodeAt(pos);
  if (!block) return null;
  const shut: SourceClosed = at => at === pos || closed(at);
  const look = (dir: Way): Selection | null => {
    let from = dir > 0 ? pos + block.nodeSize : pos;
    for (;;) {
      const found = Selection.findFrom(doc.resolve(from), dir, true);
      if (!found) return null;
      const inside = closedAround(found, shut);
      if (inside === null) return found;
      const next = dir > 0 ? inside + doc.nodeAt(inside)!.nodeSize : inside;
      if (dir > 0 ? next <= from : next >= from) return null;
      from = next;
    }
  };
  return look(way) ?? look(way > 0 ? -1 : 1);
}

/** Where the closed block right before or after the block of `$caret` starts. */
function closedBeside($caret: ResolvedPos, way: Way, closed: SourceClosed): number | null {
  const $gap = $caret.doc.resolve(way < 0 ? $caret.before() : $caret.after());
  const next = way < 0 ? $gap.nodeBefore : $gap.nodeAfter;
  const pos = way < 0 && next ? $gap.pos - next.nodeSize : $gap.pos;
  return next?.type.name === 'codeBlock' && closed(pos) ? pos : null;
}

/**
 * Backspace at the start of the block after a closed one, or Delete at the end of the block before it: the closed block
 * is selected whole. The block the caret was in goes when it is empty.
 */
export function deleteOntoClosed(state: EditorState, way: Way, closed: SourceClosed): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $from: $caret } = selection;
  const { parent: line, depth } = $caret;
  const atEdge = way < 0 ? $caret.parentOffset === 0 : $caret.parentOffset === line.content.size;
  if (!depth || !line.isTextblock || !atEdge) return null;
  const pos = closedBeside($caret, way, closed);
  if (pos === null) return null;
  const { tr } = state;
  const around = $caret.node(depth - 1);
  const goes = !line.content.size && around.canReplace($caret.index(depth - 1), $caret.indexAfter(depth - 1));
  if (goes) tr.delete($caret.before(), $caret.after());
  return tr.setSelection(NodeSelection.create(tr.doc, tr.mapping.map(pos))).scrollIntoView();
}

const cellAround = ($pos: ResolvedPos): { pos: number; end: number; depth: number } | null => {
  for (let depth = $pos.depth; depth > 0; depth--) {
    const role = $pos.node(depth).type.spec.tableRole as string | undefined;
    if (role === 'cell' || role === 'header_cell') return { pos: $pos.before(depth), end: $pos.after(depth), depth };
  }
  return null;
};

/** The place in the cell above or below the one the selection is in. */
function inNextCell(doc: PMNode, $pos: ResolvedPos, cell: { pos: number; depth: number }, way: Way): Selection | null {
  const table = $pos.node(cell.depth - 2);
  const start = $pos.start(cell.depth - 2);
  const next = TableMap.get(table).nextCell(cell.pos - start, 'vert', way);
  if (next === null) return null;
  const from = start + next;
  return way > 0 ? Selection.findFrom(doc.resolve(from + 1), 1) : Selection.findFrom(doc.resolve(from + doc.nodeAt(from)!.nodeSize - 1), -1);
}

export interface ArrowPress {
  axis: 'horizontal' | 'vertical';
  /** On in the text (right in a left-to-right line, or down), or back. */
  way: Way;
  /** Whether the caret stands at that edge of its line of text. */
  atEdge: boolean;
}

/**
 * What an arrow key does beside closed blocks: the selection to make instead of the usual one, `stay` when the key has
 * nowhere to go from a closed block selected whole, or null to let the key do as it always does.
 */
export function arrowOntoClosed(state: EditorState, { axis, way, atEdge }: ArrowPress, closed: SourceClosed): Selection | 'stay' | null {
  const { selection, doc } = state;
  const whole = selection instanceof NodeSelection;
  if (whole ? selection.node.isInline : !(selection instanceof TextSelection)) return null;
  if (!whole && (!selection.empty || !selection.$head.parent.inlineContent || !atEdge)) return null;
  const $edge = way > 0 ? selection.$to : selection.$from;
  const $start = !$edge.parent.inlineContent ? $edge : $edge.depth ? doc.resolve(way > 0 ? $edge.after() : $edge.before()) : null;
  if (!$start) return null;
  let next = Selection.findFrom($start, way);
  if (axis === 'vertical') {
    const cell = cellAround($edge);
    if (cell && !(next && next.from > cell.pos && next.to < cell.end)) {
      if (!whole) return null;
      next = inNextCell(doc, $edge, cell, way);
      return next && wholeIfClosed(doc, next, closed);
    }
    const into = next && cellAround(next.$head);
    if (into && !($edge.pos > into.pos && $edge.pos < into.end)) return null;
  }
  if (!next) return whole && closed(selection.from) ? 'stay' : null;
  return closedAround(next, closed) === null ? null : wholeIfClosed(doc, next, closed);
}

/** `selection`, or the closed block it lies in, selected whole. */
export function wholeIfClosed(doc: PMNode, selection: Selection, closed: SourceClosed): Selection {
  const pos = closedAround(selection, closed);
  return pos === null ? selection : NodeSelection.create(doc, pos);
}
