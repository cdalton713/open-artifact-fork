/** Takes the doc to the heading the page that shows it asks for (see host.ts). */
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { unfoldTo } from '../editor/fold.ts';
import { useEditor } from '../editor/format.ts';
import { textOf } from '../selbar/navigate.ts';
import { headingsIn } from '../topbar/word-count.ts';
import { askedHeading, useHost } from './host.ts';
import { getDocs } from './store.ts';

/** The cursor at the start of the heading at `pos`. The keyboard stays where it is: the page asked, not the person. */
function cursorAt(view: EditorView, pos: number): void {
  const inside = Math.min(pos + 1, view.state.doc.content.size);
  if (view.state.selection.empty && view.state.selection.head === inside) return;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, inside)).setMeta('addToHistory', false));
}

/** Opens the section the heading is folded in, puts the cursor at its start and brings it to the top of the pane. */
function showHeading(view: EditorView, id: string): void {
  const pos = () => headingsIn(view.state.doc).find(heading => heading.id === id)?.pos ?? null;
  const folded = pos();
  if (folded === null) return;
  unfoldTo(view, folded);
  const at = pos();
  if (at === null) return;
  cursorAt(view, at);
  // What the doc tells of the cursor is read from its editor, also while Viewing shows the text.
  const editor = useEditor.getState().view;
  if (editor && editor !== view && !editor.isDestroyed) {
    const there = headingsIn(editor.state.doc).find(heading => heading.id === id);
    if (there) cursorAt(editor, there.pos);
  }
  const block = view.nodeDOM(at);
  const pane = view.dom.closest<HTMLElement>('[data-doc-scroll]');
  if (!(block instanceof HTMLElement)) return;
  if (pane) pane.scrollTop += block.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  else block.scrollIntoView({ block: 'start' });
}

/**
 * Goes to the heading an input names, in `tab` (the tab shown when it names none), once that tab's text shows. A
 * newer asking in the meantime wins; a heading the tab does not have goes nowhere, and the doc tells it as
 * `missingHeading`.
 */
export async function goToAskedHeading(asked: string | number, tab: string | null): Promise<void> {
  const target = tab ?? getDocs().activeTab;
  if (!target) return;
  const still = () => {
    const now = useHost.getState();
    return now.heading === asked && now.tab === tab && getDocs().activeTab === target;
  };
  const view = await textOf(target, true);
  if (!view || !still()) return;
  requestAnimationFrame(() => {
    if (view.isDestroyed || !still()) return;
    const heading = askedHeading(headingsIn(view.state.doc), asked);
    if (heading) showHeading(view, heading.id);
  });
}
