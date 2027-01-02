/** Opening and closing the comments list beside the page. */
import { announce } from '@openartifactsai/editor-kit';
import { uiText } from '@openartifactsai/ui/language';
import { afterList, listOpening } from '../app/panels.ts';
import { getDocs, setDocs, useDocs } from '../app/store.ts';
import { focusTextIfLost } from '../editor/focus-keys.ts';
import { currentView } from '../editor/format.ts';
import { useVersionHistory } from '../history/store.ts';
import { isListKey } from './list-keys.ts';
import { docComments } from './store.ts';

/** Closes the comments list: the comments show again as they did before it opened. */
export function closeCommentList(): void {
  const docs = getDocs();
  if (docs.comments === 'all') setDocs({ comments: afterList(docs) });
}

/** Opens the comments list, or closes it. */
export function toggleCommentList(): void {
  if (getDocs().comments === 'all') closeCommentList();
  else setDocs({ comments: 'all' });
}

useDocs.subscribe((state, before) => {
  const opening = listOpening(state, before);
  if (opening) setDocs(opening);
});

/** By the key, the list opens with the keyboard in it, and closes giving the keyboard back to the text. */
function pressListKey(): void {
  if (!docComments.store.getState().available || useVersionHistory.getState().preview) return;
  const wasOpen = getDocs().comments === 'all';
  toggleCommentList();
  if (wasOpen) {
    announce(uiText('List of comments closed'));
    const view = currentView();
    if (view) focusTextIfLost(view);
    return;
  }
  requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-comments-list]')?.focus({ preventScroll: true }));
}

/** Answers the list's key wherever the keyboard is, ahead of boxes that keep their keys to themselves. */
export function watchListKey(): void {
  window.addEventListener(
    'keydown',
    event => {
      if (event.defaultPrevented || !isListKey(event)) return;
      event.preventDefault();
      if (!event.repeat) pressListKey();
    },
    true,
  );
}
