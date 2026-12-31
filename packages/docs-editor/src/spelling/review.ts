/**
 * The typos as the comments list shows them: a check of the whole tab, by the rules here and by the agent when there is
 * one, and what was decided about each. The decisions are kept with the browser tab's session.
 */
import { announce } from '@openartifactsai/editor-kit';
import { uiText } from '@openartifactsai/ui/language';
import type { EditorState } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { create } from 'zustand';
import { serverGone } from '../app/online.ts';
import { maybeSession } from '../app/session.ts';
import { getDocs, setDocs, useDocs } from '../app/store.ts';
import { type CommentFilter, setCommentUi, useCommentUi } from '../comments/store.ts';
import { currentView, useEditor } from '../editor/format.ts';
import { isCutOff } from '../offline/connection.ts';
import { NEEDS_CONNECTION } from '../offline/words.ts';
import { NOTHING_TO_FIX, requestFailure, UNFINISHED } from '../writing/requests.ts';
import { askableLines, askForFixes, placeFixes } from './ask.ts';
import { type KeptFix, parseKept, placeKept, rowsOf, writeKept } from './kept.ts';
import { addFound, fixesMade, keptFixesOf, makeFixes, mayFix, passFixes, restoreFixes, spellingIssuesOf, spellingPluginKey, undoFixes } from './plugin.ts';
import { type SpellingIssue, textBlocks } from './rules.ts';
import { clearIgnored, closeFixCard, setSpellingEnabled, useSpelling } from './store.ts';

interface Review {
  /** The tab's typos were asked for, so the list has them. */
  shown: boolean;
  /** The decided fixes are put away behind their count. */
  folded: boolean;
  checking: boolean;
  /** What the last check or undo came to, when that is a sentence. */
  said: string | null;
}

const CLOSED: Review = { shown: false, folded: true, checking: false, said: null };

export const useReview = create<Review>(() => CLOSED);

export interface Typos {
  open: SpellingIssue[];
  decided: KeptFix[];
}

export function typosIn(state: EditorState): Typos {
  const held = spellingPluginKey.getState(state);
  return { open: held?.issues ?? [], decided: held ? rowsOf(held.kept, state.doc) : [] };
}

/** The pages of the comments list that have the typos. */
export const showsTypos = (filter: CommentFilter): boolean => filter === 'open' || filter === 'all';

let call: AbortController | null = null;

const STILL_WORKING = uiText('Still working on the last one. Try again in a moment.');

/** Opens the comments list at the typos the rules find. */
export function showTypos(): void {
  closeFixCard();
  if (!useSpelling.getState().enabled) setSpellingEnabled(true);
  useReview.setState({ shown: true, folded: true, said: null });
  if (!showsTypos(useCommentUi.getState().filter)) setCommentUi({ filter: 'open' });
  setDocs({ comments: 'all' });
  saveReview();
}

function say(said: string): void {
  useReview.setState({ said });
  announce(said);
}

/** Checks the whole tab, and lists what there is to fix. */
export async function checkSpelling(): Promise<void> {
  const view = currentView();
  const sample = maybeSession()?.sample;
  if (!view || !mayFix(view)) return;
  if (call) return say(STILL_WORKING);
  showTypos();
  const lines = askableLines(view.state.doc);
  if (sample && lines.length) {
    if (isCutOff()) return say(NEEDS_CONNECTION);
    const controller = new AbortController();
    call = controller;
    useReview.setState({ checking: true });
    try {
      const found = await askForFixes(sample, lines.map(line => line.text), controller.signal);
      if (controller.signal.aborted || view.isDestroyed) return;
      useReview.setState({ said: null });
      addFound(view, placeFixes(lines, textBlocks(view.state.doc), found, [...spellingIssuesOf(view), ...typosIn(view.state).decided]));
    } catch (failure) {
      if (!controller.signal.aborted) say(serverGone() ? NEEDS_CONNECTION : requestFailure(failure));
      return;
    } finally {
      if (call === controller) {
        call = null;
        useReview.setState({ checking: false });
      }
    }
  }
  if (spellingIssuesOf(view).length) announce(uiText('Agent finished'));
  else say(NOTHING_TO_FIX);
  saveReview();
}

export function stopChecking(): void {
  if (!call) return;
  call.abort();
  call = null;
  useReview.setState({ checking: false });
  say(UNFINISHED);
}

function decided(): void {
  useReview.setState({ folded: false, said: null });
  saveReview();
}

export function acceptTypos(view: EditorView, issues: readonly SpellingIssue[]): void {
  const count = makeFixes(view, issues);
  if (!count) return;
  announce(fixesMade(count));
  decided();
}

export function rejectTypos(view: EditorView, issues: readonly SpellingIssue[]): void {
  if (!passFixes(view, issues)) return;
  announce(uiText('Ignored in this Doc'));
  decided();
}

export function undoTypos(view: EditorView, fixes: readonly KeptFix[]): void {
  if (!undoFixes(view, fixes.map(fix => fix.id))) return say(uiText('Couldn\u2019t undo. Try again in a moment.'));
  announce(uiText('Quick fixes undone'));
  useReview.setState({ said: null });
  saveReview();
}

const storageKey = (tab: string): string | null => {
  const doc = getDocs().project?.id;
  const viewer = maybeSession()?.viewer.id;
  return doc && viewer ? `oa-docs.spelling.review.${doc}|${viewer}|${tab}` : null;
};

function save({ tab, state }: { tab: string | null; state: EditorState | null }): void {
  const key = tab && storageKey(tab);
  const held = state && spellingPluginKey.getState(state);
  if (!key || !held) return;
  const { shown } = useReview.getState();
  const fixes = writeKept(held.kept, state.doc);
  try {
    if (shown || fixes.length) sessionStorage.setItem(key, JSON.stringify({ shown, fixes }));
    else sessionStorage.removeItem(key);
  } catch {
    // Storage blocked or full: the decisions last while the page is open.
  }
}

const saveReview = (): void => save(useEditor.getState());

function load(tab: string, view: EditorView): void {
  const key = storageKey(tab);
  // Without storage, what the editor's own state still holds of an earlier look stays.
  restoreFixes(view, keptFixesOf(view));
  if (!key) return;
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (!stored || typeof stored !== 'object') return;
    useReview.setState({ shown: 'shown' in stored && stored.shown === true });
    restoreFixes(view, placeKept(parseKept('fixes' in stored ? stored.fixes : null), view.state.doc));
  } catch {
    // Nothing usable was kept.
  }
}

/** Keeps each tab's review as it is left, puts decided fixes away when the list closes, and takes both up again. */
export function followReview(): void {
  useEditor.subscribe((now, before) => {
    if (now.tab === before.tab) return;
    save(before);
    call?.abort();
    call = null;
    useReview.setState(CLOSED);
    clearIgnored();
    if (now.tab && now.view) load(now.tab, now.view);
  });
  useDocs.subscribe((now, before) => {
    if (now.comments !== 'all' && before.comments === 'all') useReview.setState({ folded: true, said: null });
  });
  window.addEventListener('pagehide', saveReview);
}
