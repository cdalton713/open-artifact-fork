/** The link box's state, and what opening, following, copying, setting and removing a link does. */
import { toast } from '@openartifactsai/ui';
import type { Node as PMNode } from 'prosemirror-model';
import { uiText } from '@openartifactsai/ui/language';
import type { EditorView } from 'prosemirror-view';
import { create } from 'zustand';
import { cellSelected, linkAt, removeLink, selectedMedia, setLink } from '../editor/commands.ts';
import { getDocs } from '../app/store.ts';
import { currentView } from '../editor/format.ts';
import { holdKeysFor } from '../editor/held-keys.ts';
import { artifactPage } from '../embeds/artifacts.ts';
import { schema } from '../editor/schema.ts';
import { linkDraftKey, linkDrafts } from '../editor/unsaved-drafts.ts';
import { boxText, planLinkCommit } from './link-commit.ts';
import { docLinkUrl, followDocLink, hashInDoc } from './navigate.ts';
import { pastedHref, stripInvisible, webLinkParts } from './link-url.ts';
import { linkNotCopied, writeText } from './copy-link.ts';
import { type TextRange, linkRange, setLinkRange } from './watch.ts';

export interface LinkPop {
  /** `card`: the link's address and what can be done with it; `edit`: its text and address as fields. */
  mode: 'card' | 'edit';
  /** The link's address now ('' for a new link). */
  href: string;
  /** The range's text when the box opened, or when a save last found it changed. */
  text: string;
  /** The text can't be changed here: the range crosses blocks or holds chips. */
  textFixed: boolean;
  /** Opened on no text: a new link that brings its own. */
  empty: boolean;
  /** How many saves were held back because the text under the box changed meanwhile (the box then shows it). */
  changed: number;
  /** Opened from the keyboard, so the card takes the focus. */
  byKey: boolean;
  /** Where an address typed here and not saved is kept ({@link linkDrafts}); null when it is not. */
  draftKey: string | null;
}

export const useLinkPop = create<{ pop: LinkPop | null }>(() => ({ pop: null }));

/** The link run around `pos` in its text block. */
export function linkAround(doc: PMNode, pos: number): (TextRange & { href: string }) | null {
  const $pos = doc.resolve(Math.min(Math.max(pos, 0), doc.content.size));
  if (!$pos.parent.inlineContent) return null;
  const type = schema.marks.link!;
  const start = $pos.start();
  let run: (TextRange & { href: string }) | null = null;
  let found: (TextRange & { href: string }) | null = null;
  let offset = 0;
  $pos.parent.forEach(child => {
    const from = start + offset;
    const to = from + child.nodeSize;
    const mark = type.isInSet(child.marks);
    if (mark && run && run.href === mark.attrs.href && run.to === from) run.to = to;
    else run = mark ? { from, to, href: mark.attrs.href as string } : null;
    if (run && run.from <= pos && run.to > pos) found = { ...run };
    offset += child.nodeSize;
  });
  return found;
}

function open(view: EditorView, range: TextRange, pop: Omit<LinkPop, 'text' | 'textFixed' | 'empty' | 'changed' | 'draftKey'>): void {
  setLinkRange(view, range);
  const shown = boxText(view.state.doc, range);
  const $from = view.state.doc.resolve(range.from);
  const place = { from: $from.parentOffset, to: $from.parentOffset + range.to - range.from, href: pop.href, text: shown.text };
  const draftKey = linkDraftKey({ doc: getDocs().project?.id, block: $from.parent.attrs.bid as string | null, ...place });
  show({ ...pop, ...shown, empty: range.from === range.to, changed: 0, draftKey });
}

function show(pop: LinkPop): void {
  useLinkPop.setState({ pop });
  // The address is what is typed first, unless the link has no words yet.
  if (pop.mode === 'edit') holdKeysFor('link', pop.text || pop.textFixed ? pastedHref : undefined);
}

/**
 * `refocus`: the person is done with the box (saved, removed the link, Cancel, Escape). A click elsewhere is not that: an address half typed waits for the box to open again.
 * A box that closes with the focus on one of its buttons (its link was opened, or is gone from the text) leaves it to the text.
 */
export function closeLink(options: { refocus?: boolean } = {}): void {
  const pop = useLinkPop.getState().pop;
  if (!pop) return;
  if (options.refocus && pop.mode === 'edit') linkDrafts.drop(pop.draftKey);
  const focused = document.activeElement?.closest('[data-link-box] button') != null;
  useLinkPop.setState({ pop: null });
  const view = currentView();
  if (!view) return;
  if (linkRange(view)) setLinkRange(view, null);
  if ((options.refocus || focused) && view.editable) view.focus();
}

export function editLink(): void {
  const pop = useLinkPop.getState().pop;
  if (pop) show({ ...pop, mode: 'edit' });
}

/** Mod-k: the box on the link at the cursor or the selection, or for a new link. */
export function startLinkEdit(): boolean {
  const view = currentView();
  if (!view) return false;
  const state = view.state;
  const pop = useLinkPop.getState().pop;
  if (pop) {
    if (pop.mode === 'card' && view.editable) editLink();
    return true;
  }
  if (!view.editable) {
    const link = linkAt(state);
    if (!link) return false;
    open(view, link, { mode: 'card', href: link.href, byKey: true });
    return true;
  }
  if (selectedMedia(state) || cellSelected(state)) return false;
  if (state.selection.$from.parent.type.spec.code) return false;
  const link = linkAt(state);
  if (link) {
    open(view, link, { mode: 'edit', href: link.href, byKey: true });
    return true;
  }
  const { from, to } = state.selection;
  if (!state.selection.$from.parent.inlineContent) return false;
  open(view, { from, to }, { mode: 'edit', href: '', byKey: true });
  return true;
}

/** Opens a link: one inside the doc goes there, an artifact and a web or mail address open in a new window. */
export function openHref(href: string): void {
  const clean = stripInvisible(href).trim();
  if (followDocLink(clean)) return;
  const artifact = artifactPage(clean);
  if (artifact) {
    window.open(artifact, '_blank', 'noopener,noreferrer');
    return;
  }
  if (clean.startsWith('/') && !clean.startsWith('//')) {
    window.open(new URL(clean, location.origin).href, '_blank', 'noopener,noreferrer');
    return;
  }
  const web = webLinkParts(clean);
  if (web) {
    window.open(web.open, '_blank', 'noopener,noreferrer');
    return;
  }
  if (/^(mailto|tel):/i.test(clean)) window.open(clean, '_blank', 'noopener,noreferrer');
}

/** The address to copy for a link: in-doc links as the page's full address. */
export function shareableHref(href: string): string | null {
  const clean = stripInvisible(href).trim();
  if (clean.startsWith('#')) return docLinkUrl(clean);
  const artifact = artifactPage(clean);
  if (artifact) return artifact;
  if (clean.startsWith('/') && !clean.startsWith('//')) return new URL(clean, location.origin).href;
  return webLinkParts(clean)?.open ?? (/^(mailto|tel):/i.test(clean) ? clean : null);
}

/** Copies a link, or other text that says `done` once copied. */
export async function copyText(text: string, done?: string): Promise<void> {
  try {
    await writeText(text);
    toast.add({ title: done ?? uiText('Link copied'), type: 'success' });
  } catch (error) {
    toast.add(done === undefined ? { title: linkNotCopied(error), type: 'error' } : { title: uiText("Couldn't copy to the clipboard") });
  }
}

/** Alt-Enter: opens the link at the cursor. */
export function openLinkAtCursor(): boolean {
  const view = currentView();
  const link = view ? linkAt(view.state) : null;
  if (!link) return false;
  openHref(link.href);
  return true;
}

/** A click on a link in the text: a modifier opens it, a plain click shows its card. */
export function handleLinkClick(view: EditorView, event: MouseEvent): boolean {
  const anchor = (event.target as Element | null)?.closest?.('a[href]');
  if (!anchor || !view.dom.contains(anchor)) return false;
  // Never let the page follow it itself.
  event.preventDefault();
  if (event.button !== 0) return true;
  let pos: number;
  try {
    pos = view.posAtDOM(anchor, 0);
  } catch {
    return true;
  }
  const link = linkAround(view.state.doc, pos);
  if (!link) return true;
  if (event.metaKey || event.ctrlKey) {
    openHref(link.href);
    return true;
  }
  const selected = view.editable ? !view.state.selection.empty : !(document.getSelection()?.isCollapsed ?? true);
  if (selected) return true;
  open(view, link, { mode: 'card', href: link.href, byKey: false });
  return true;
}

/**
 * A click on a link in a text that is only read opens it, as {@link openHref} does. One inside the doc is followed only
 * where the page shows the doc itself (`inDoc`), not a past version of it.
 */
export function handleReadLinkClick(view: EditorView, event: MouseEvent, inDoc: boolean): boolean {
  const href = (event.target as Element | null)?.closest?.('a[href]')?.getAttribute('href');
  // A table of contents follows its own links.
  if (!href || event.defaultPrevented) return false;
  // Never let the page follow it itself: that takes the doc away.
  event.preventDefault();
  const dragged = !(view.dom.ownerDocument.getSelection()?.isCollapsed ?? true);
  if (event.button === 0 && !dragged && (inDoc || hashInDoc(stripInvisible(href).trim()) === null)) openHref(href);
  return true;
}

/** Sets the box's link: its address, and its text when changed. */
export function commitLink(href: string, text: string): void {
  const view = currentView();
  const pop = useLinkPop.getState().pop;
  const range = view ? linkRange(view) : null;
  if (!view || !pop || !range || !view.editable) {
    closeLink();
    return;
  }
  const plan = planLinkCommit(view.state, pop, href, text);
  if (plan.kind === 'changed') {
    useLinkPop.setState({ pop: { ...pop, text: plan.text, textFixed: plan.textFixed, empty: plan.empty, changed: pop.changed + 1 } });
    return;
  }
  if (plan.kind === 'set') setLink(href, plan.text, plan.range)(view.state, view.dispatch);
  closeLink({ refocus: true });
}

export function unlink(): void {
  const view = currentView();
  const range = view ? linkRange(view) : null;
  if (view && range && view.editable) {
    const link = linkAround(view.state.doc, range.from);
    removeLink(link && link.to >= range.to ? { from: link.from, to: link.to } : range)(view.state, view.dispatch);
  }
  closeLink({ refocus: true });
}

/** Closes the card once its link is gone, or the cursor has left it. */
export function cardStillFits(view: EditorView): boolean {
  const pop = useLinkPop.getState().pop;
  const range = linkRange(view);
  if (!pop || !range) return false;
  if (pop.mode !== 'card') return true;
  const link = linkAround(view.state.doc, range.from);
  if (!link || link.href !== pop.href) return false;
  if (!view.editable) return true;
  const { from, to } = view.state.selection;
  return from >= link.from && to <= link.to;
}
