/** Following a link inside the doc: to a tab, a heading or another block, and the address that names one. */
import { artifactLink } from '@openartifactsai/docs-core';
import { startPartReport } from '@openartifactsai/editor-kit/part-report';
import { LEGACY_SHELL_PARAMS } from '@openartifactsai/runtime';
import { toast } from '@openartifactsai/ui';
import { TextSelection } from 'prosemirror-state';
import { uiText } from '@openartifactsai/ui/language';
import type { EditorView } from 'prosemirror-view';
import { docClient } from '../app/doc-client.ts';
import { inCard } from '../app/embedded.ts';
import { maybeSession } from '../app/session.ts';
import { showTab } from '../app/start.ts';
import { returnToKeptScroll } from '../app/tab-scroll.ts';
import { getDocs, useDocs } from '../app/store.ts';
import { useEditor } from '../editor/format.ts';
import { pagesOrigin } from '../embeds/artifacts.ts';
import { type DocPlace, findPlace, parseDocHref, placeFragment, placeThere } from './fragments.ts';
import { revealSuggestion } from '../suggest/decide.ts';
import { firstPosOf } from '../suggest/positions.ts';
import { useViewedText } from '../suggest/viewed.ts';
import { washPlace } from './place-wash.ts';

const WAIT_MS = 10_000;

/** The text of a tab once the page shows it: its editor or, for what Viewing shows too, that. */
export function textOf(tab: string, inViewing: boolean): Promise<EditorView | null> {
  const now = () => {
    const { text } = useViewedText.getState();
    if (inViewing && text?.tab === tab) return text.view;
    const editor = useEditor.getState();
    return editor.tab === tab ? editor.view : null;
  };
  const shown = now();
  if (shown) return Promise.resolve(shown);
  return new Promise(resolve => {
    const done = (view: EditorView | null) => {
      clearTimeout(timer);
      for (const stop of stops) stop();
      resolve(view);
    };
    const look = () => {
      const view = now();
      if (view) done(view);
    };
    const timer = setTimeout(done, WAIT_MS, null);
    const stops = [useEditor.subscribe(look), useViewedText.subscribe(look)];
  });
}

function openCard(view: EditorView, id: string): void {
  if (firstPosOf(view.state.doc, id) === null) {
    toast.add({ title: uiText('This suggestion is no longer pending') });
    return;
  }
  requestAnimationFrame(() => {
    if (!view.isDestroyed && view === useEditor.getState().view) revealSuggestion(id, true);
  });
}

/** Brings a place into view: its block, then a wash over the words it names. */
function showPlace(view: EditorView, tab: string, place: DocPlace, pos: number): void {
  scrollToBlock(view, pos);
  washPlace(view, docClient().openTabOf(tab)?.binding.shadow ?? null, place);
}

/**
 * Scrolls a block into view and puts the cursor at its start. Inside another artifact only the doc's own pane scrolls,
 * and the cursor stays out of a doc that doesn't have the keyboard.
 */
export function scrollToBlock(view: EditorView, pos: number): void {
  const dom = view.nodeDOM(pos);
  const element = dom instanceof HTMLElement ? dom : null;
  if (view.editable && (!inCard || document.hasFocus())) {
    const $inside = view.state.doc.resolve(Math.min(pos + 1, view.state.doc.content.size));
    view.dispatch(view.state.tr.setSelection(TextSelection.near($inside)));
    view.focus();
  }
  const pane = inCard ? view.dom.closest('[data-doc-scroll]') : null;
  if (element && pane) pane.scrollTop += element.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  else element?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function tabExists(id: string): boolean {
  return !!getDocs().project?.files.some(file => file.id === id);
}

/** Whether an in-doc link names something the open tab (or the doc's tabs) has. */
export function placeExists(href: string, view: EditorView | null): boolean {
  const place = parseDocHref(href);
  if (!place) return false;
  if (place.tab) return tabExists(place.tab);
  return !!view && findPlace(view.state.doc, place) !== null;
}

async function goTo(place: DocPlace): Promise<void> {
  const active = getDocs().activeTab;
  const tab = place.tab ?? active;
  if (!tab) return;
  if (place.tab && !tabExists(place.tab)) {
    toast.add({ title: uiText("That tab or section can't be opened from here") });
    return;
  }
  const target = placeFragment(place);
  if (tab !== active) {
    if (!showTab(tab)) return;
    if (!target) returnToKeptScroll(tab);
  }
  const hash = '#' + tab + (target ? '.' + target : '');
  history.replaceState(history.state, '', hash);
  maybeSession()?.shell?.currentDocPlace(hash);
  if (!target) return;
  const view = await textOf(tab, !place.suggestion);
  if (!view) return;
  if (place.suggestion) return openCard(view, place.suggestion);
  const pos = findPlace(view.state.doc, place);
  if (pos === null) {
    toast.add({ title: uiText('That section no longer exists in this document') });
    return;
  }
  requestAnimationFrame(() => {
    if (!view.isDestroyed && getDocs().activeTab === tab) showPlace(view, tab, place, pos);
  });
}

/**
 * The `#…` a link inside the doc stands for; null for any other link. An `open-artifacts:` address of the doc counts
 * without a place too (''), the address of its page only with a tab the doc has; one to a comment does not.
 */
export function hashInDoc(href: string): string | null {
  if (parseDocHref(href)) return href;
  const link = artifactLink(href, pagesOrigin());
  if (!link || link.id !== maybeSession()?.shell?.artifactId || link.hash.startsWith('#comment-')) return null;
  if (/^open-artifacts?:/.test(href)) return link.hash;
  const tab = parseDocHref(link.hash)?.tab;
  return tab && tabExists(tab) ? link.hash : null;
}

/** Follows a link inside the doc: to its place, or nowhere when it names only the doc, which is open already. False for any other link. */
export function followDocLink(href: string): boolean {
  const hash = hashInDoc(href);
  if (hash === null) return false;
  const place = parseDocHref(hash);
  if (place) void goTo(place);
  return true;
}

/** Public shell or invitation address, without frame transport parameters. */
export function docLinkBase(): URL {
  const here = new URL(location.href);
  const base = here.searchParams.get('doc_link_base');
  if (base && window.parent !== window) {
    try {
      const url = new URL(base);
      if (/^https?:$/.test(url.protocol)) return url;
    } catch { /* Older hosts supply only the frame address. */ }
  }
  here.searchParams.delete('open_artifacts_shell');
  here.searchParams.delete('open_artifacts_id');
  here.searchParams.delete(LEGACY_SHELL_PARAMS.shell);
  here.searchParams.delete(LEGACY_SHELL_PARAMS.id);
  here.searchParams.delete('doc_link_base');
  return here;
}

/** The full address of an in-doc link, to share: the page's, naming the tab, with the place as its fragment. */
export function docLinkUrl(href: string): string {
  const url = docLinkBase();
  const place = parseDocHref(href);
  const tab = place?.tab ?? getDocs().activeTab;
  url.searchParams.delete('tab');
  const fragment = place ? placeFragment(place) : '';
  url.hash = tab ? tab + (fragment ? '.' + fragment : '') : fragment;
  return url.href;
}

/** On opening the page, goes to the heading or block its address names (`…?tab=<id>#<block id>~<slug>`). */
export function followAddressOnce(): void {
  const hash = location.hash;
  if (hash.length < 2) return;
  const place = parseDocHref(hash);
  if (!place || (!place.block && !place.slug && !place.suggestion)) return;
  const stop = useEditor.subscribe(state => {
    if (!state.view || !state.tab) return;
    stop();
    if (place.tab && state.tab !== place.tab) return;
    const view = state.view;
    if (place.suggestion) return void openCard(view, place.suggestion);
    const pos = findPlace(view.state.doc, place);
    const tab = state.tab;
    if (pos !== null) requestAnimationFrame(() => { if (!view.isDestroyed) showPlace(view, tab, place, pos); });
  });
}

/** In another artifact, tells it when the place its address names is not in the doc, and goes there once it is. */
export function reportPlace(): void {
  if (!inCard) return;
  startPartReport({
    shell: maybeSession()?.shell,
    present: hash => {
      const { project } = getDocs();
      if (!project) return null;
      const editor = useEditor.getState();
      const { text } = useViewedText.getState();
      return placeThere(hash, project.files.map(file => file.id), text ?? (editor.view && editor.tab ? { tab: editor.tab, doc: editor.view.state.doc } : null));
    },
    subscribe: changed => {
      const stops = [useDocs.subscribe(changed), useEditor.subscribe(changed), useViewedText.subscribe(changed)];
      return () => stops.forEach(stop => stop());
    },
    arrive: followDocLink,
  });
}
