/**
 * The ends of the line a formula stands on, for the keys that go there. The browser goes by the text's own boxes, and
 * from beside a drawing, whose source has none, it runs on to another line.
 */
import type { EditorView } from 'prosemirror-view';
import type { Way } from './caret.ts';
import { drawingAt, placeOnScreen } from './draw.ts';
import { closedFormulas } from './formulas.ts';

interface Box {
  top: number;
  bottom: number;
}

/** The first and last places of the text around `pos` that no line break divides. */
function betweenBreaks(view: EditorView, pos: number): { from: number; to: number } {
  const $pos = view.state.doc.resolve(pos);
  let from = $pos.start();
  let to = $pos.end();
  $pos.parent.forEach((node, offset) => {
    if (node.type.name !== 'hardBreak') return;
    const at = $pos.start() + offset;
    if (at < pos) from = at + 1;
    else to = Math.min(to, at);
  });
  return { from, to };
}

/** Whether a drawn formula begins or ends at a place. */
export const besideFormula = (view: EditorView, pos: number): boolean => closedFormulas(view.state).some(each => each.from === pos || each.to === pos);

/** The end of the line in one way, from a place beside a drawn formula. */
export function lineEdge(view: EditorView, pos: number, way: Way): number {
  const { from, to } = betweenBreaks(view, pos);
  const end = way > 0 ? to : from;
  const { nodeBefore, nodeAfter } = view.state.doc.resolve(pos);
  // Words touching the place say which line it is on better than a drawing taller than they are.
  const beside = !drawingAt(view, pos, -1) ? nodeBefore : !drawingAt(view, pos, 1) ? nodeAfter : null;
  const line: Box = beside?.isText ? view.coordsAtPos(pos, beside === nodeBefore ? -1 : 1) : placeOnScreen(view, pos, drawingAt(view, pos, 1) ? 1 : -1);
  const slack = (line.bottom - line.top) / 4;
  const onLine = (at: number) => {
    const box = placeOnScreen(view, at, way > 0 ? -1 : 1);
    return box.bottom <= box.top || (way > 0 ? box.top < line.bottom - slack : box.bottom > line.top + slack);
  };
  const formulas = closedFormulas(view.state).filter(each => each.from >= from && each.to <= to);
  const places = [pos];
  for (let at = pos; at !== end; ) {
    const formula = formulas.find(each => (way > 0 ? each.from : each.to) === at);
    at = formula ? (way > 0 ? formula.to : formula.from) : at + way;
    places.push(at);
  }
  if (onLine(end)) return end;
  // The last place still on the line: places go down the page one way only.
  let [on, past] = [0, places.length - 1];
  while (past - on > 1) {
    const middle = (on + past) >> 1;
    if (onLine(places[middle]!)) on = middle;
    else past = middle;
  }
  const last = places[on]!;
  // A line that wraps ends before the space it wraps at.
  return way > 0 && last > pos && /\s/.test(view.state.doc.textBetween(last - 1, last, '', '\ufffc')) ? last - 1 : last;
}
