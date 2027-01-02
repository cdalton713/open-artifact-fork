/**
 * What the two speaker views (the notes popup, and the page beside a show
 * in its own window) share: the show as they see and steer it, the slide
 * moving as the audience sees it, the show's buttons and its grid.
 */

import { useCallback, useLayoutEffect, useRef, type FocusEvent, type ReactNode, type Ref, type RefObject } from 'react';
import { LayoutGrid, Pause, Play } from 'lucide-react';
import { SLIDE_HEIGHT, SLIDE_WIDTH, slideTitle, type Slide } from '@openartifactsai/slides-core';
import { IconButton, cn } from '@openartifactsai/ui';
import type { DeckSteps } from '@openartifactsai/editor-kit/show-steps';
import { pagerText } from '../../lib/inline-view.ts';
import { blankScreenWords, type BlankScreen } from '../../lib/show-keys.ts';
import type { ClockState } from '../../lib/present-controls.ts';
import type { Firing } from '../../services/click-triggers.ts';
import type { ShowPosition } from './Presenter.tsx';
import { ShowGrid, type ShowGridKeys } from './ShowGrid.tsx';
import { ShowSlide } from './ShowSlide.tsx';

/** The show as a speaker view sees and steers it. */
export interface SpeakerShow {
  slides: readonly Slide[];
  /** Each slide's number in the deck. */
  numbers: readonly number[];
  /** 0-based place of the slide on screen. */
  index: number;
  slide: Slide;
  position: ShowPosition;
  /** Build steps of the slide on screen, and the clicks among them. */
  steps: number;
  /** Steps of the deck that fills the slide, when the show walks it. */
  deckSteps: DeckSteps;
  firings: readonly Firing[];
  /** What covers the slide. */
  blank: BlankScreen | null;
  /** 0-based place of the slide that comes next: the first again in a show that repeats, null at the end. */
  nextIndex: number | null;
  canPrevious: boolean;
  canNext: boolean;
  /** Animations that repeat stand still. */
  still: boolean;
  /** Stops and resumes what plays by itself; null when nothing does. */
  pause: { label: string; paused: boolean; toggle: () => void } | null;
  /** The grid in the speaker view, out of the audience's sight; null in a show of one slide. */
  grid: { label: string; open: boolean; toggle: () => void; pick: (index: number) => void; keys: Ref<ShowGridKeys> } | null;
  clock: ClockState;
  onClock: (clock: ClockState) => void;
  onNext: () => void;
  onPrevious: () => void;
  /** An element that plays builds was clicked on the preview. */
  onTrigger: (id: string) => void;
  onNotesEdited: () => void;
}

/** Where the show is, for the speaker view's name and its live region. */
export function placeWords({ index, slides, slide }: SpeakerShow): string {
  return pagerText(index, slides.length, slideTitle(slide)).announcement;
}

/** The step that comes next and how many there are, on the slide and in the deck that fills it; undefined after the last. */
export function stepAhead({ position, steps, deckSteps }: SpeakerShow): { step: number; of: number } | undefined {
  const step = position.done + deckSteps.behind + 1;
  const of = steps + deckSteps.behind + deckSteps.left;
  return step <= of ? { step, of } : undefined;
}

/** What the live region says: the slide, or what covers it. */
export function spokenPlace(show: SpeakerShow): string {
  return show.blank ? blankScreenWords(show.blank) : placeWords(show);
}

/** The slide on screen, with its builds and triggers playing as they do for the audience. */
export function LivePreview({ show, width }: { show: SpeakerShow; width: number }): ReactNode {
  const { slide, position, blank } = show;
  const scale = width / SLIDE_WIDTH;
  return (
    <div className="relative overflow-hidden rounded-md bg-white ring-1 ring-line" style={{ width, height: SLIDE_HEIGHT * scale }}>
      <div inert={blank !== null} className="pointer-events-none absolute inset-0 [&_[data-presenter-trigger]]:pointer-events-auto">
        <ShowSlide
          key={slide.id}
          slide={slide}
          done={position.done}
          firings={show.firings}
          animate={position.animate}
          scale={scale}
          motion
          seen={position.seen}
          paused={show.still}
          onTrigger={show.onTrigger}
          preview
        />
      </div>
      {blank ? <div data-speaker-blank={blank} className={cn('absolute inset-0', blank === 'white' ? 'bg-white' : 'bg-black')} /> : null}
    </div>
  );
}

/** Pause and Grid, beside Previous and Next. A press leaves the focus where it was, as in notes being written. */
export function ShowButtons({ show: { pause, grid }, className }: { show: SpeakerShow; className?: string }): ReactNode {
  const press = { noTooltip: true, className, onMouseDown: (event: { preventDefault(): void }) => event.preventDefault() };
  return (
    <>
      {pause ? <IconButton {...press} label={pause.label} icon={pause.paused ? <Play className="size-4" /> : <Pause className="size-4" />} onClick={pause.toggle} /> : null}
      {grid ? <IconButton {...press} label={grid.label} active={grid.open} icon={<LayoutGrid className="size-4" />} onClick={grid.toggle} /> : null}
    </>
  );
}

/** The grid of a speaker view. It fills a flex column, on a dark ground. */
export function SpeakerGrid({ show: { grid, slides, numbers, index } }: { show: SpeakerShow }): ReactNode {
  return grid ? <ShowGrid slides={slides} numbers={numbers} at={index} onPick={grid.pick} keys={grid.keys} /> : null;
}

/**
 * Gives the focus back when the grid that took it closes: to the notes it
 * came from, else to the view, whose name says the slide (`named`, so that
 * the live region does not say it again).
 */
export function useFocusAfterGrid(root: RefObject<HTMLElement | null>, open: boolean): { onFocus: (event: FocusEvent) => void; named: RefObject<string | null> } {
  const inNotes = useRef<HTMLElement | null>(null);
  const named = useRef<string | null>(null);
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    if (wasOpen.current === open) return;
    wasOpen.current = open;
    const view = root.current;
    if (open || !view || view.ownerDocument.activeElement !== view.ownerDocument.body) return;
    const notes = inNotes.current?.isConnected ? inNotes.current : null;
    (notes ?? view).focus({ preventScroll: true });
    if (!notes) named.current = view.getAttribute('aria-label');
  }, [root, open]);
  const onFocus = useCallback(({ target }: FocusEvent) => {
    if (target.closest('[data-presenter-grid]')) return;
    inNotes.current = target.closest('[data-notes-rest]') ? (target as HTMLElement) : null;
  }, []);
  return { onFocus, named };
}
