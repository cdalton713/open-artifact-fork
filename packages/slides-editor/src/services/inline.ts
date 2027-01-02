/**
 * The inline view's connection: the deck loads read only and follows changes
 * on disk; the slide on screen is reported to the Shell, and a slide link the
 * framing page navigates to is followed. In a card the view steps through the
 * builds, takes the steps of a show around it, and asks for the height the
 * slide needs. Nothing else starts: no presence, comments, history or saving.
 */

import { uiText } from '../i18n/locale.ts';
import { asksAgain, frameHeight } from '@openartifactsai/editor-kit/frame-height';
import type { ShellConnection } from '@openartifactsai/runtime';
import { SLIDE_HEIGHT, SLIDE_WIDTH, slideTitle, type Slide } from '@openartifactsai/slides-core';
import { deckOrder, useDeck } from '../state/deck.ts';
import { useInlineView } from '../state/inline.ts';
import { useView } from '../state/view.ts';
import { createWalkedView, placeAfter, stepsAround, type DeckPlace, type SteppedSlide } from '../lib/inline-steps.ts';
import { inlineSlides, stepsInCard } from '../lib/inline-view.ts';
import { linkedSlide, readSlideLink } from '../lib/slide-link.ts';
import { buildSteps, playableSlides } from './present.ts';
import { fullscreenAvailable } from './show.ts';
import { slideFromHash, slideHash, startSlidePartReport } from './location.ts';
import { maybeSession, startSession } from './session.ts';
import { followCards } from './linked-artifacts.ts';
import { loadDeck } from './sync.ts';

/** The slides the inline view pages through, in order. */
export function viewedSlides(): string[] {
  const state = useDeck.getState();
  return inlineSlides(deckOrder(state), (id) => Boolean(state.slides[id]?.slide.hidden));
}

/** The title of a slide, for the pager's announcement. */
export function viewedTitle(id: string): string | undefined {
  const slide = useDeck.getState().slides[id]?.slide;
  return slide ? slideTitle(slide) : undefined;
}

/** The view is in a card. */
export const inCard = typeof location !== 'undefined' && stepsInCard(location);

const stepCounts = new WeakMap<Slide, number>();

function stepsOf(slide: Slide): number {
  let steps = stepCounts.get(slide);
  if (steps === undefined) stepCounts.set(slide, (steps = buildSteps(slide).length));
  return steps;
}

/** The viewed slides with their steps; outside a card a slide is one step. */
function steppedSlides(): SteppedSlide[] {
  const { slides } = useDeck.getState();
  return viewedSlides().map((id) => ({ id, steps: inCard && slides[id] ? stepsOf(slides[id].slide) : 0 }));
}

/** Where the view is; a slide at rest has played all its steps. */
function viewedPlace(slides: readonly SteppedSlide[]): DeckPlace | null {
  const { current, done } = useInlineView.getState();
  const slide = slides.find(({ id }) => id === current);
  return slide ? { id: slide.id, done: done ?? slide.steps } : null;
}

/** Whether the view can turn back and on from here. */
export function viewedTurns(): { back: boolean; on: boolean } {
  const slides = steppedSlides();
  const at = viewedPlace(slides);
  const { behind, ahead } = at ? stepsAround(slides, at) : { behind: 0, ahead: 0 };
  return { back: behind > 0, on: ahead > 0 };
}

/** Turns the view: a step in a card, a slide elsewhere. False at the end of the deck. */
export function turnView(direction: 1 | -1): boolean {
  const slides = steppedSlides();
  const at = viewedPlace(slides);
  const place = at && placeAfter(slides, at, direction);
  if (!at || !place || (place.id === at.id && place.done === at.done)) return false;
  if (inCard) useInlineView.getState().step(place, direction);
  else useInlineView.getState().show(place.id);
  return true;
}

/** The deck can be presented from its card. */
export function presentable(): boolean {
  return inCard && fullscreenAvailable() && playableSlides().length > 0;
}

/** Presents the deck full screen from the slide in the view, and comes back to the slide it ended on; from the last one, to the first. */
export function presentView(): void {
  const playable = playableSlides();
  const { current } = useInlineView.getState();
  const start = current && playable.includes(current) ? current : playable[0];
  if (!start || useView.getState().presenting) return;
  let left = start;
  const stop = useView.subscribe(({ presenting, showing }) => {
    if (presenting) {
      left = showing ?? left;
      return;
    }
    stop();
    // The show says its last place as it closes; the view's own comes after that.
    queueMicrotask(() => {
      const slides = viewedSlides();
      useInlineView.getState().show(left === slides.at(-1) ? slides[0]! : left);
    });
  });
  useView.getState().present({ start, speaker: false, mode: 'screen' });
}

/** Lets a show in the page around the view take its steps. */
function startWalk(shell: ShellConnection, first: () => string | undefined, partMissing: () => boolean): void {
  const walked = createWalkedView({
    slides: steppedSlides,
    at: () => viewedPlace(steppedSlides()),
    first,
    held: () => useView.getState().presenting !== null || partMissing(),
    go: useInlineView.getState().step,
    emit: (data) => shell.embedEmit?.(data),
  });
  useInlineView.subscribe(walked.check);
  useDeck.subscribe(walked.check);
  useView.subscribe(walked.check);
  shell.onEmbedInput?.((input) => {
    if (walked.heard(input) && !useInlineView.getState().walked) useInlineView.setState({ walked: true });
  });
}

/**
 * Where the pager is: under the slides it turns. It lies over the slide where that would only make the slide smaller:
 * in a show around the view, and for one slide's own steps. Null with nothing to turn or present.
 */
export function pagerPlace(walked: boolean): 'under' | 'over' | null {
  const slides = steppedSlides();
  if (slides.length > 1) return walked ? 'over' : 'under';
  return slides.some(({ steps }) => steps > 0) || (slides.length > 0 && presentable()) ? 'over' : null;
}

/** The room the pager takes under the slide, in rem: it grows with the reader's text size. */
const PAGER_ROOM = 3;

/** Asks the page around the card for the height at which the slide fills its width. */
function startAskingHeight(shell: ShellConnection): void {
  let asked: { width: number; foot: number } | undefined;
  const ask = (): void => {
    if (document.fullscreenElement !== null || viewedSlides().length === 0) return;
    const width = window.innerWidth;
    const foot = pagerPlace(false) === 'under' ? PAGER_ROOM * parseFloat(getComputedStyle(document.documentElement).fontSize) : 0;
    if (width <= 1 || (asked?.foot === foot && !asksAgain(asked.width, width))) return;
    asked = { width, foot };
    shell.embedSize?.(frameHeight({ width, shape: SLIDE_HEIGHT / SLIDE_WIDTH, screenHeight: window.screen.availHeight, foot }));
  };
  ask();
  window.addEventListener('resize', ask);
  document.addEventListener('fullscreenchange', ask);
  useDeck.subscribe(ask);
}

/** Connects and loads the deck read only, then shows its first slide. */
export async function startInlineView(): Promise<void> {
  await startSession();
  await loadDeck({ readOnly: true });
  const deck = useDeck.getState();
  if (deck.status !== 'ready') return;
  document.title = deck.title || uiText('Slides');
  followCards();
  let asked = location.hash;
  const askedSlide = (): string | undefined => {
    const slides = viewedSlides();
    const id = slideFromHash(asked);
    return id && slides.includes(id) ? id : slides[0];
  };
  const follow = (hash: string): void => {
    asked = hash;
    const id = slideFromHash(hash);
    if (id && viewedSlides().includes(id)) useInlineView.getState().show(id);
  };
  useInlineView.getState().show(askedSlide() ?? null);
  window.addEventListener('hashchange', () => follow(location.hash));

  const shell = maybeSession()?.shell;
  if (!shell) return;
  startSlidePartReport(shell, follow);
  // Changes on disk arrive through the deck's sync: the Shell need not reload the page.
  shell.onFilesChanged(() => true);
  shell.onCommand((command) => {
    if (command.cmd === 'goto_slide') follow(command.hash);
  });
  const report = (id: string | null): void => {
    if (id) shell.currentSlide(slideHash(id));
  };
  report(useInlineView.getState().current);
  useInlineView.subscribe((state, previous) => {
    if (state.current !== previous.current) report(state.current);
  });
  if (!inCard) return;
  startWalk(shell, askedSlide, () => {
    const link = readSlideLink(asked);
    return link !== null && linkedSlide(link, deckOrder(useDeck.getState())) === null;
  });
  startAskingHeight(shell);
}
