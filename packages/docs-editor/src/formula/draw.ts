/** A formula drawn in its line: by the renderer the code blocks use, with the comments on it, or its source when it can't be. */
import type { EditorState } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { commentsInFormula } from '../code/formula-marks.ts';
import { formulasReady, renderNow } from '../code/live.ts';
import { anchorClass, commentsKey } from '../comments/plugin.ts';
import { type Formula, type Span, closedFormulas, wholeCommands } from './formulas.ts';

export const DRAWN = 'doc-formula';

/** A comment on some or all of a formula, at places in its LaTeX. */
export interface FormulaComment extends Span {
  id: string;
  look: string;
}

/** The comments shown on a formula, one for each thread. */
export function commentsOn(state: EditorState, { from, to }: Formula): FormulaComment[] {
  const comments = commentsKey.getState(state);
  if (!comments?.shown) return [];
  const found = new Map<string, FormulaComment>();
  for (const range of comments.ranges) {
    if (range.kind !== 'words' || range.from >= to || range.to <= from) continue;
    const start = Math.max(range.from, from) - from;
    const end = Math.min(range.to, to) - from;
    const known = found.get(range.id);
    found.set(range.id, { id: range.id, look: anchorClass(range, comments.active), from: Math.min(start, known?.from ?? start), to: Math.max(end, known?.to ?? end) });
  }
  return [...found.values()];
}

/** Marks an element as commented on; the first thread on it is the one it opens. */
function tie(element: Element, { id, look }: FormulaComment): void {
  if (element.hasAttribute('data-comment')) return;
  element.setAttribute('data-comment', id);
  element.classList.add(...look.split(' '));
}

function drawComments(element: HTMLElement, tex: string, comments: readonly FormulaComment[]): void {
  for (const comment of comments) {
    const all = comment.from === 0 && comment.to === tex.length;
    const letters = all ? [] : [...commentsInFormula(element, tex, [{ id: comment.id, ...wholeCommands(tex, comment) }], true).keys()];
    for (const letter of letters.length ? letters : [element]) tie(letter, comment);
  }
}

/** Draws a formula. `data-formula` says when its source stands in for it: `wait`, the renderer is on its way; `error`. */
export function drawFormula(page: Document, tex: string, comments: readonly FormulaComment[]): HTMLElement {
  const element = page.createElement('span');
  element.className = DRAWN;
  element.dir = 'ltr';
  const result = formulasReady() ? renderNow('latex', tex, true) : null;
  if (result?.ok) element.innerHTML = result.html;
  else {
    element.dataset.formula = result ? 'error' : 'wait';
    if (result) element.title = result.message;
    element.textContent = tex;
  }
  drawComments(element, tex, comments);
  return element;
}

/** The drawing beside a place in the text: of the formula that starts there (`side` 1), or ends there (-1). */
export function drawingAt(view: EditorView, pos: number, side: -1 | 1): HTMLElement | null {
  const formula = closedFormulas(view.state).find(each => (side > 0 ? each.from : each.to) === pos);
  if (!formula) return null;
  return [...view.dom.querySelectorAll<HTMLElement>(`.${DRAWN}`)].find(each => view.posAtDOM(each, 0) === formula.from) ?? null;
}

/** Where a place in the text is on screen: beside a formula, the box of its drawing, since its source takes no room. */
export function placeOnScreen(view: EditorView, pos: number, side: -1 | 1 = 1): { left: number; right: number; top: number; bottom: number } {
  return drawingAt(view, pos, side)?.getBoundingClientRect() ?? view.coordsAtPos(pos, side);
}
