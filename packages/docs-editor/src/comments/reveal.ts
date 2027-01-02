/** Shows a thread where it is on the page. */
import type { CommentThread } from '@openartifactsai/runtime';
import { showTab } from '../app/start.ts';
import { getDocs, setDocs } from '../app/store.ts';
import { drawnThreadBox } from '../code/code-view.ts';
import { currentView, useEditor } from '../editor/format.ts';
import { rangesOf } from './plugin.ts';
import { docComments, setActive, useCommentUi } from './store.ts';

function scrollElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-doc-scroll]');
}

/** Scrolls the open tab to a thread's words (a third of the way down the page). */
export function scrollToThread(id: string): boolean {
  const view = currentView();
  const scroller = scrollElement();
  if (!view || !scroller) return false;
  const range = rangesOf(view.state, id)[0];
  if (!range) return false;
  let top: number;
  try {
    top = drawnThreadBox(view, id, range.from)?.top ?? view.coordsAtPos(Math.min(range.from + (range.kind === 'words' ? 0 : 1), view.state.doc.content.size)).top;
  } catch {
    return false;
  }
  const box = scroller.getBoundingClientRect();
  const target = top - box.top + scroller.scrollTop - scroller.clientHeight / 3;
  scroller.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
  return true;
}

/** Waits until the shown editor is `tab`'s and its marks are found (or a few seconds pass). */
function editorReady(tab: string): Promise<boolean> {
  const ready = () => useEditor.getState().tab === tab && !!useEditor.getState().view && useCommentUi.getState().placed.tab === tab;
  if (ready()) return Promise.resolve(true);
  return new Promise(resolveReady => {
    const stops: Array<() => void> = [];
    const done = (value: boolean) => {
      for (const stop of stops) stop();
      resolveReady(value);
    };
    const check = () => ready() && done(true);
    stops.push(useEditor.subscribe(check), useCommentUi.subscribe(check));
    const timer = setTimeout(() => done(false), 5000);
    stops.push(() => clearTimeout(timer));
  });
}

/** Opens a thread where it is: its tab shown, its words scrolled to, its card open. */
export async function revealThread(thread: CommentThread): Promise<void> {
  const tab = docComments.anchorOf(thread).tab;
  if (getDocs().comments === 'hidden') setDocs({ comments: 'margin' });
  if (tab && getDocs().project?.files.some(file => file.id === tab)) {
    if (!showTab(tab)) return;
    await editorReady(tab);
  }
  setActive(thread.id);
  // The card opened: the marks are drawn for it before the scroll measures them.
  requestAnimationFrame(() => requestAnimationFrame(() => scrollToThread(thread.id)));
}
