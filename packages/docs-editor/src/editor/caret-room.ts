/**
 * Inside another artifact's page that asked for the writing tools, the toolbar at the foot lies over the last lines of
 * a pane that is only as tall as that page made it: the line being written keeps clear of it.
 */
import type { EditorView } from 'prosemirror-view';
import { inCard } from '../app/embedded.ts';
import { useHost } from '../app/host.ts';

/** Room kept between the line being written and the toolbar. */
export const CARET_GAP = 12;

/** How far the text scrolls up for a caret whose foot is at `caretBottom` to clear a toolbar that starts at `footTop`; 0 when it is clear. */
export function scrollToClear(caretBottom: number, footTop: number, gap = CARET_GAP): number {
  return Math.max(0, Math.ceil(caretBottom - (footTop - gap)));
}

/**
 * The editor's `handleScrollToSelection`: scrolls the caret clear of the toolbar at the foot and says so, or leaves
 * the scrolling to the editor (anywhere but a writing embed, and whenever the caret is clear already).
 */
export function keepCaretClear(view: EditorView): boolean {
  if (!inCard || !useHost.getState().writing) return false;
  const foot = document.querySelector('[data-doc-foot]');
  const scroller = view.dom.closest<HTMLElement>('[data-doc-scroll]');
  if (!foot || !scroller) return false;
  let caretBottom: number;
  try {
    caretBottom = view.coordsAtPos(view.state.selection.head).bottom;
  } catch {
    return false;
  }
  const by = scrollToClear(caretBottom, foot.getBoundingClientRect().top);
  if (!by) return false;
  scroller.scrollTop += by;
  return true;
}
