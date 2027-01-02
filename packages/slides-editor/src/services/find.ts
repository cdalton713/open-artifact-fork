/** Presentation search. All mutations go through the same multi-slide history as other edits. */
import { uiFormat, uiText } from '../i18n/locale.ts';
import { create } from 'zustand';
import { comparePaths, pathKey, replaceOnSlide, searchOffsets, searchSlide, type SlideMatch } from '@openartifactsai/slides-core';
import { clearFindHighlights, createFind, paintFindRanges } from '@openartifactsai/editor-kit';
import { toast } from '@openartifactsai/ui';
import { noteRange } from '../lib/notes-dom.ts';
import { SHOW_MATCH_EVENT } from '../lib/reveal.ts';
import { deckOrder, useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { canChange, changeSlides } from './commands.ts';
import { keptForFont } from '../lib/font-words.ts';
import { missingAt } from '../lib/missing-fonts.ts';
import { missingNow } from './installed-fonts.ts';

const defaults = { matchCase: false, thisSlide: false, notes: true, replacing: false, replacement: '' };
export const useSearchOptions = create(() => defaults);
export type FindMatch = SlideMatch;

export function findMatches(query: string): FindMatch[] {
  if (!query) return [];
  const options = useSearchOptions.getState();
  const state = useDeck.getState();
  const current = useView.getState().current;
  const ids = options.thisSlide ? (current ? [current] : []) : deckOrder(state);
  return ids.flatMap((id) => {
    const slide = state.slides[id]?.slide;
    return slide ? searchSlide(slide, query, options) : [];
  });
}

function reveal(match: SlideMatch): void {
  const view = useView.getState();
  if (view.current !== match.slideId) view.showSlide(match.slideId);
  if (view.mode === 'edit' || view.canvasEdit) useView.getState().select(match.path.length ? [match.path] : []);
  if (!match.path.length) view.toggle('showNotes', true);
  window.dispatchEvent(new Event(SHOW_MATCH_EVENT));
}

/** The words of the current match as last highlighted. */
let currentRange: Range | null = null;

/** Where the current match is drawn on the stage, or null before it is. */
export function shownMatch(): { range: Range; inNotes: boolean } | null {
  const match = currentMatch();
  return match && currentRange ? { range: currentRange, inNotes: !match.path.length } : null;
}

/** Matches in the speaker notes under the stage, as ranges of the words drawn there. */
function notesRanges(doc: Document, matches: readonly SlideMatch[]): Range[] {
  const field = doc.querySelector<HTMLElement>('[data-open-artifacts-notes] [data-speaker-notes]');
  return field ? matches.map((match) => noteRange(field, match.start, match.end)) : [];
}

function currentMatch(): SlideMatch | undefined {
  const { matches, index } = useFind.getState();
  return matches[index];
}

function initialIndex(matches: readonly SlideMatch[]): number {
  const current = useView.getState().current;
  if (!current) return 0;
  const order = deckOrder(useDeck.getState());
  const from = order.indexOf(current);
  return Math.max(0, matches.findIndex((m) => order.indexOf(m.slideId) >= from));
}

export const useFind = createFind<SlideMatch>({
  search: findMatches,
  start: initialIndex,
  literalSpaces: true,
  reveal,
  onClose() {
    useView.getState().toggle('findOpen', false);
    useSearchOptions.setState(defaults);
    clearHighlights();
  },
});

export function setSearchOptions(patch: Partial<typeof defaults>): void {
  useSearchOptions.setState(patch);
  const state = useFind.getState();
  state.setQuery(state.query);
}

/** Follow undo, edits in another tab and scope changes without taking focus from the slide. */
export function refreshSearch(): void {
  const { query } = useFind.getState();
  if (!query) return;
  const matches = findMatches(query);
  const current = currentMatch();
  const same = current ? matches.findIndex((m) => m.slideId === current.slideId && pathKey(m.path) === pathKey(current.path) && m.group === current.group && m.start === current.start) : -1;
  const index = !matches.length ? -1 : same >= 0 ? same : initialIndex(matches);
  useFind.setState({ matches, index });
}

export function replaceFound(all: boolean): void {
  const { query, index, matches } = useFind.getState();
  const current = matches[index];
  const options = useSearchOptions.getState();
  if (!current || !canChange() || !options.replacing) return;
  const ids = all ? [...new Set(matches.map((m) => m.slideId))] : [current.slideId];
  const missing = missingNow();
  let byFont = 0;
  let tooLong = 0;
  let locked = 0;
  let changed = 0;
  changeSlides(ids, all ? uiText('Replace all') : uiText('Replace'), (slide) => {
    const result = replaceOnSlide(slide, query, options.replacement, options, all ? undefined : current, (on, path) => missingAt(on, path, missing) !== null);
    byFont += result.left;
    tooLong += result.tooLong;
    locked += result.locked;
    changed += result.changed;
    return result.slide;
  });
  if (byFont) toast.add({ title: keptForFont(byFont, tooLong + locked) });
  else {
    if (tooLong) toast.add({ title: uiText('Skipped text that would exceed the limit.') });
    if (locked) toast.add({ title: uiText('Skipped locked elements.') });
  }
  if (all && changed) toast.add({ title: changed === 1 ? uiText('Replaced 1 match.') : uiFormat`Replaced ${changed} matches.` });
  const fresh = findMatches(query);
  // Skip the inserted words, even if the replacement itself contains the query.
  const from = current.start + (changed ? options.replacement.length : query.length);
  const order = deckOrder(useDeck.getState());
  const next = fresh.findIndex((m) => {
    if (m.slideId !== current.slideId) return order.indexOf(m.slideId) > order.indexOf(current.slideId);
    if (Boolean(current.path.length) !== Boolean(m.path.length)) return !m.path.length;
    const diff = comparePaths(m.path, current.path) || m.group - current.group;
    return diff ? diff > 0 : m.start >= from;
  });
  const at = fresh.length ? Math.max(0, next) : -1;
  useFind.setState({ matches: fresh, index: at });
  if (fresh[at]) reveal(fresh[at]);
}

export function clearHighlights(): void {
  currentRange = null;
  clearFindHighlights(document);
}

/** Turn a run of text split by styling tags into DOM ranges without crossing a cell or line. */
export function highlightMatches(root: HTMLElement, query: string, current?: SlideMatch): void {
  const doc = root.ownerDocument;
  const locate = searchOffsets(query, useSearchOptions.getState());
  const active = current?.path.length ? pathKey(current.path) : null;
  const normal: Range[] = [];
  const strong: Range[] = [];
  let key = '';
  let occurrence = 0;
  let block: Element | null = null;
  let pieces: { node: Text; start: number }[] = [];
  let line = '';
  const flush = (): void => {
    let index = 0;
    const at = (offset: number) => {
      while (index + 1 < pieces.length && pieces[index + 1]!.start <= offset) index++;
      return pieces[index]!;
    };
    for (const start of locate(line)) {
      const head = at(start);
      const tail = at(start + query.length - 1);
      const range = doc.createRange();
      range.setStart(head.node, start - head.start);
      range.setEnd(tail.node, start + query.length - tail.start);
      if (active === key && current?.occurrence === occurrence) strong.push(range);
      else normal.push(range);
      occurrence++;
    }
    pieces = [];
    line = '';
  };
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeName === 'BR') flush();
    if (node.nodeType !== Node.TEXT_NODE || !node.nodeValue) continue;
    const parent = node.parentElement;
    const owner = parent?.closest<HTMLElement>('[data-open-artifacts-path]');
    if (!parent || !owner || parent.closest('svg, style, script, [aria-hidden="true"]')) continue;
    const nextKey = owner.dataset.openArtifactsPath ?? '';
    const group = parent.closest('p, h1, h2, h3, h4, h5, h6, pre, li, td, th, blockquote') ?? owner;
    if (group !== block || key !== nextKey) flush();
    if (key !== nextKey) occurrence = 0;
    key = nextKey;
    block = group;
    pieces.push({ node: node as Text, start: line.length });
    line += node.nodeValue;
  }
  flush();
  const inNotes = useFind.getState().matches.filter((match) => match.slideId === useView.getState().current && !match.path.length);
  normal.push(...notesRanges(doc, inNotes.filter((match) => match !== current)));
  strong.push(...notesRanges(doc, inNotes.filter((match) => match === current)));
  currentRange = strong[0] ?? null;
  paintFindRanges(doc, normal, strong);
}
