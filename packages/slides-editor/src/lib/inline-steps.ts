/**
 * Stepping through a deck framed in another artifact: a slide at a time, each with its builds, as in a show. A show in
 * the page around it can take the steps too (editor-kit `show-steps`).
 */

import { rangeAnswer, showTurnsOf } from '@openartifactsai/editor-kit/show-steps';

/** A slide of the deck, and how many steps its builds take. */
export interface SteppedSlide {
  id: string;
  steps: number;
}

/** Where the view is: a slide, and how many of its steps have played. */
export interface DeckPlace {
  id: string;
  done: number;
}

/** A slide has one place more than it has steps: the one before the first. */
const placesOn = ({ steps }: SteppedSlide): number => steps + 1;

/** The place's number in the deck, counted from the first slide before its builds; 0 for a slide that is not there. */
function placeNumber(slides: readonly SteppedSlide[], { id, done }: DeckPlace): number {
  let before = 0;
  for (const slide of slides) {
    if (slide.id === id) return before + Math.min(Math.max(done, 0), slide.steps);
    before += placesOn(slide);
  }
  return 0;
}

function placeAt(slides: readonly SteppedSlide[], number: number): DeckPlace | null {
  let left = number;
  for (const slide of slides) {
    if (left < placesOn(slide)) return { id: slide.id, done: left };
    left -= placesOn(slide);
  }
  return null;
}

const lastPlace = (slides: readonly SteppedSlide[]): number => slides.reduce((sum, slide) => sum + placesOn(slide), -1);

/** The place `by` steps on (back when negative), no further than the deck's ends; null in a deck without slides. */
export function placeAfter(slides: readonly SteppedSlide[], from: DeckPlace, by: number): DeckPlace | null {
  return placeAt(slides, Math.max(0, Math.min(lastPlace(slides), placeNumber(slides, from) + by)));
}

/** The end of the deck: its last slide with every build played. */
export const endOfDeck = (slides: readonly SteppedSlide[]): DeckPlace | null => placeAt(slides, lastPlace(slides));

/** The steps behind the place, counted from the start of slide `first`, and the steps ahead of it to the end. */
export function stepsAround(slides: readonly SteppedSlide[], at: DeckPlace, first?: string): { behind: number; ahead: number } {
  if (slides.length === 0) return { behind: 0, ahead: 0 };
  const number = placeNumber(slides, at);
  const start = first === undefined ? 0 : placeNumber(slides, { id: first, done: 0 });
  return { behind: Math.max(0, number - start), ahead: lastPlace(slides) - number };
}

export interface WalkedViewOptions {
  slides(): readonly SteppedSlide[];
  at(): DeckPlace | null;
  /** The slide the address names, or the first: the show starts there. */
  first(): string | undefined;
  /** Nothing can be stepped now: the deck is presented by itself, or the slide asked for is missing. */
  held(): boolean;
  /** Moves the view there, on or back. */
  go(place: DeckPlace, direction: 1 | -1): void;
  emit(data: unknown): void;
}

/** The deck's end of a show that walks it. */
export interface WalkedView {
  /** The page around the deck gave it an input. True when it is a show's. */
  heard(input: unknown): boolean;
  /** The place or the steps around it may have changed. */
  check(): void;
}

export function createWalkedView({ slides, at, first, held, go, emit }: WalkedViewOptions): WalkedView {
  let taken: number | null = null;
  let entering: { fromEnd: boolean } | null = null;
  let said = '';

  const enter = (): void => {
    if (!entering || held()) return;
    const start = first();
    const place = entering.fromEnd ? endOfDeck(slides()) : start === undefined ? null : { id: start, done: 0 };
    if (!place) return;
    const direction = entering.fromEnd ? -1 : 1;
    entering = null;
    go(place, direction);
  };
  const answer = (always: boolean): void => {
    if (taken === null) return;
    const place = held() ? null : at();
    const { behind, ahead } = place ? stepsAround(slides(), place, first()) : { behind: 0, ahead: 0 };
    const range = rangeAnswer(taken, behind, ahead);
    const text = JSON.stringify(range);
    if (!always && text === said) return;
    said = text;
    emit(range);
  };

  return {
    heard(input) {
      const show = showTurnsOf(input);
      if (!show) return false;
      const by = taken === null ? 0 : show.turns - taken;
      if (taken === null) entering = { fromEnd: show.fromEnd };
      taken = show.turns;
      enter();
      const from = at();
      const to = by !== 0 && from && !held() ? placeAfter(slides(), from, by) : null;
      if (to) go(to, by > 0 ? 1 : -1);
      answer(true);
      return true;
    },
    check() {
      if (taken === null) return;
      enter();
      answer(false);
    },
  };
}
