/**
 * Presenting: the playable slides full screen, one at a time.
 *
 * - Forward: → ↓ PgDn Space Enter, a click or a swipe left. Back: ← ↑
 *   PgUp Backspace or a swipe right. Home / End go to the first / last
 *   slide; a number then Enter jumps to that slide; G shows every slide in a
 *   grid to pick from; F toggles full screen; Escape closes the grid, then
 *   exits.
 * - Builds play one step per press (an `auto` step follows the one before
 *   it by itself); going back to a slide shows it with all builds done.
 *   Builds that wait for a click on an element play when it is clicked, here
 *   or in a speaker view (services/click-triggers.ts).
 * - Transitions: fade, push and magic move (see transitions.ts).
 * - Clips start with the slide or on a click, at most four at once.
 * - Live artifacts of the next slide open ahead of it (lib/live-show.ts).
 *   In a deck that is a whole slide, the steps go through that deck first.
 * - Three ways to play (`PresentMode`): full screen; filling this window
 *   (no full-screen request); or in a window of its own, while this page
 *   shows the speaker view (SpeakerPage.tsx). Closing that window ends the
 *   show; ending the show closes it.
 * - The control bar hides 1.8 s after the last pointer move, and stays at
 *   least 6 s after a start without full screen or a return from it. A
 *   mouse press that only focuses the window shows it instead of advancing.
 * - With speaker notes, a popup shows notes, the next step and a timer. A
 *   full-screen show docks the notes under the slide when it is blocked;
 *   any other plays without them and says why.
 * - Opened from a `.only` link, one slide shows on its own on its own
 *   background: every build done, arrows page whole slides, no control bar,
 *   no full screen; Escape returns to the editor at that slide.
 */

import { uiFormat, uiText } from '../../i18n/locale.ts';
import { localSlide, openAddress, reportSlide } from '../../services/location.ts';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import { ArrowUpRight, ChevronLeft, ChevronRight, LayoutGrid, Maximize, Minimize, Pause, Play, StickyNote, X } from 'lucide-react';
import { SLIDE_HEIGHT, SLIDE_WIDTH, slideTitle, type Slide } from '@openartifactsai/slides-core';
import { Button, IconButton, cn, isComposingKey, toast } from '@openartifactsai/ui';
import { keepAwake } from '@openartifactsai/editor-kit';
import { NO_STEPS, type DeckWalk } from '@openartifactsai/editor-kit/show-steps';
import { useDeck } from '../../state/deck.ts';
import { useView } from '../../state/view.ts';
import { buildSteps, playableSlides, playbackOptions, playedNumber, shownSlide, type BuildStep } from '../../services/present.ts';
import { firingsAt, firingsLeft, ownStepsDone, playOrder, type Firing } from '../../services/click-triggers.ts';
import { waitingClip } from '../../lib/waiting-clip.ts';
import { cardDestination, wholeSlideArtifact } from '../../lib/cards.ts';
import { mountedSlides, slideAhead, walksDeck } from '../../lib/live-show.ts';
import type { WalkedDeck } from '../../services/deck-walk.ts';
import { cardHost, useCardInfo } from '../../services/linked-artifacts.ts';
import { resolveSrc } from '../../services/session.ts';
import { useEndlessPictures } from '../../render/still-pictures.ts';
import { PicturesAhead } from '../PicturesAhead.tsx';
import { BUILD_MS } from '../../render/css.ts';
import { sceneArrival, type SceneArrival } from '../../code-frames/arrival.ts';
import { NotesEditor } from '../NotesPane.tsx';
import { NotesSizeControl, useNotesSize } from './NotesSize.tsx';
import { SpeakerWindow, openSpeakerPopup, usePopupClosed, usePopupStyles } from './SpeakerWindow.tsx';
import { NotesRest } from './NotesRest.tsx';
import { ShowAnnouncer } from './ShowAnnouncer.tsx';
import { ShowGrid, type ShowGridKeys } from './ShowGrid.tsx';
import { ShowSlide, showBleed } from './ShowSlide.tsx';
import type { ShowLink } from './link-elements.ts';
import { SpeakerPage } from './SpeakerPage.tsx';
import type { SpeakerShow } from './SpeakerParts.tsx';
import { useShowFullscreen } from './use-show-fullscreen.ts';
import { popupRoot } from '../../services/popups.ts';
import { useOnPhone } from '../../services/phone-show.ts';
import { deckHasNotes, showWindowOpen } from '../../services/show.ts';
import { useCoarsePointer } from '../../services/pointer.ts';
import type { PresentMode } from '../../lib/present-start.ts';
import {
  CONTROLS_IDLE_MS,
  CONTROLS_LINGER_MS,
  EXIT_LABEL,
  GRID_LABEL,
  controlsHideAt,
  fullscreenLabel,
  isFocusingPress,
  keyedLabel,
  notesAtStart,
  notesBlocked,
  notesToggle,
  notesToggleLabel,
  pauseLabel,
  type ClockState,
  type NotesPlace,
} from '../../lib/present-controls.ts';
import { prefersReducedMotion, runTransition, transitionBetween } from './transitions.ts';
import { applyLeavingLook, leavingLook, useEmbedPictures, type LeavingLook } from './leaving.ts';
import { pagerText } from '../../lib/inline-view.ts';
import { swipeTurn } from '../../lib/swipe.ts';
import { LINK_TITLE, linkLead } from '../../lib/show-link.ts';
import { END_OF_SHOW, showKeyReader, type BlankScreen } from '../../lib/show-keys.ts';
import { useSingleKeys } from '../../state/single-keys.ts';

/** Where the show is. */
export interface ShowPosition {
  /** Slide on screen. */
  id: string;
  /** Build steps played on it. */
  done: number;
  /** Clicks on elements that play builds, per slide. */
  fired: Readonly<Record<string, readonly Firing[]>>;
  arrival?: SceneArrival;
  /** The last step was just played (draw it entering / exiting). */
  animate: boolean;
  /** Reached by going back: what ends on it has ended. */
  seen?: boolean;
  /** Reached by a step back from the slide after it. */
  steppedBack?: boolean;
}

/** A transition in progress: the slide leaving and how. */
interface Leaving {
  slide: Slide;
  done: number;
  firings?: readonly Firing[];
  direction: 1 | -1;
  kind: NonNullable<ReturnType<typeof transitionBetween>>;
  look?: LeavingLook;
}

const ownsPress = 'button, input, textarea, select, video, iframe, [contenteditable], [data-open-artifacts-clip-controls], [data-presenter-controls], [data-presenter-notes], [data-presenter-link], [data-presenter-trigger], [data-presenter-grid]';
/** What Enter presses instead of moving the show on. */
const pressedByEnter = 'a, button, video, [role="button"], [role="link"]';

const NOTHING_FIRED: readonly Firing[] = [];

/** Keep Tab in the open show. A slide still fading out can have a second copy of a link. */
function cycleShow(root: HTMLElement, current: HTMLElement | null, backward: boolean, blank: boolean): void {
  const stops = [...root.querySelectorAll<HTMLElement>('button, a[href], textarea, input, select, [tabindex]')].filter((item) => {
    if (item.tabIndex < 0 || item.matches(':disabled') || item.closest('[hidden], [inert], [aria-hidden="true"], [data-base-ui-focus-guard], [data-focus-guard]')) return false;
    if (item.closest('[data-open-artifacts-mode="present"]') && (blank || !current?.contains(item))) return false;
    return item.getClientRects().length > 0 && getComputedStyle(item).visibility === 'visible';
  });
  const now = stops.indexOf(root.ownerDocument.activeElement as HTMLElement);
  const at = now < 0 ? (backward ? stops.length - 1 : 0) : (now + (backward ? -1 : 1) + stops.length) % stops.length;
  (stops[at] ?? root).focus({ preventScroll: true });
}

/** The show. Mounted while `view.presenting` is set. */
export function Presenter(): ReactNode {
  const presenting = useView((s) => s.presenting);
  const run = useView((s) => s.presentRun);
  if (!presenting) return null;
  const only = presenting.only === true;
  return <Show key={run} start={presenting.start} speaker={presenting.speaker && !only} only={only} awake={!only && !presenting.unasked} mode={only ? 'page' : (presenting.mode ?? 'screen')} />;
}

/** Steps of a slide after `firings`; a slide on its own plays every build in order. */
function stepsOf(slide: Slide, firings: readonly Firing[] | undefined): BuildStep[] {
  return firings ? playOrder(slide, firings).steps : buildSteps(slide);
}

/** Build steps of a slide in the deck (0 when it is gone). */
function stepCount(id: string): number {
  const slide = shownSlide(id);
  return slide ? buildSteps(slide).length : 0;
}

/** A slide's own colour or gradient, to fill around it when it shows on its own. */
function backdrop(slide: Slide): string | undefined {
  const value = slide.style.background;
  return value && !value.includes('url(') ? value : undefined;
}

function Show({ start, speaker, only, awake, mode }: { start: string; speaker: boolean; only: boolean; awake: boolean; mode: PresentMode }): ReactNode {
  const slides = useDeck(useShallow(state => playableSlides(state).map(id => shownSlide(id, state)!)));
  const playable = useMemo(() => slides.map(item => item.id), [slides]);
  const endlessPictures = useEndlessPictures(slides, resolveSrc);
  const options = useMemo(() => playbackOptions(slides, { showWindow: mode === 'window', only, endlessPictures }), [slides, mode, only, endlessPictures]);
  const hasTimedAdvance = options.timed;
  const hasLooping = options.motion && !prefersReducedMotion();
  const [position, setPosition] = useState<ShowPosition>(() => ({ id: start, done: only ? stepCount(start) : 0, animate: false, fired: {} }));
  const index = Math.max(0, playable.indexOf(position.id));
  const slide = useDeck((s) => shownSlide(position.id, s));
  const firings = only ? undefined : (position.fired[position.id] ?? NOTHING_FIRED);
  const steps = useMemo(() => (slide ? stepsOf(slide, firings) : []), [slide, firings]);
  /** The deck on screen that the show walks, and its steps around the one it is at. */
  const deckWalk = useRef<DeckWalk | null>(null);
  const [deckSteps, setDeckSteps] = useState(NO_STEPS);
  const walkedDeck = useMemo<WalkedDeck>(() => ({ walk: deckWalk, fromEnd: position.steppedBack === true, changed: setDeckSteps }), [position.steppedBack]);
  const whole = useMemo(() => (slide && !only ? wholeSlideArtifact(slide) : undefined), [slide, only]);
  const wholeInfo = useCardInfo(whole?.href);
  const holdsWhole = useMemo(() => slides.some((item) => wholeSlideArtifact(item)), [slides]);
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const [startedClips, setStartedClips] = useState<ReadonlySet<string>>(() => new Set());
  /** What plays by itself, stopped: slides that turn after a time, and animations that repeat. */
  const [hold, setHold] = useState({ timers: false, loops: false });
  const paused = hasTimedAdvance ? hold.timers : hold.loops;
  const pauseText = pauseLabel({ timed: hasTimedAdvance, looping: hasLooping && (hold.loops || !paused), paused });
  const [controls, setControls] = useState(true);
  /** Speaker notes docked under the slide. */
  const [panel, setPanel] = useState(false);
  /** A notes popup was blocked earlier in this show. */
  const [blockedBefore, setBlockedBefore] = useState(false);
  const [speakerWindow, setSpeakerWindow] = useState<Window | null>(null);
  /** The window of its own a "New window" show plays in. */
  const [showWindow] = useState(() => (mode === 'window' ? showWindowOpen() : null));
  const coarse = useCoarsePointer();
  const onPhone = useOnPhone();
  const editable = useDeck((s) => !s.readOnly);
  const singleKeys = useSingleKeys((s) => s.on);
  const hasNotes = useDeck(deckHasNotes);
  const [clock, setClock] = useState<ClockState>(() => ({ startedAt: Date.now(), pausedAt: null }));
  const root = useRef<HTMLDivElement>(null);
  const currentRoot = useRef<HTMLDivElement>(null);
  const leavingRoot = useRef<HTMLDivElement>(null);
  const finishTransition = useRef<(() => void) | null>(null);
  /** Where a touch began (swipes turn slides on touch screens). */
  const swipe = useRef<{ x: number; y: number; at: number; pointer: number } | null>(null);
  const swiped = useRef(false);
  const host = showWindow ?? window;
  const [size, setSize] = useState({ w: host.innerWidth, h: host.innerHeight });
  const screenStarted = mode === 'screen';
  const notes: NotesPlace = speakerWindow ? 'window' : panel ? 'panel' : 'off';
  const notesUnder = panel;
  const [notesSize, setNotesSize] = useNotesSize();
  const stageH = notesUnder ? size.h * 0.72 : size.h;
  const scale = Math.min(size.w / SLIDE_WIDTH, stageH / SLIDE_HEIGHT);
  const room = showBleed.room(size.w, stageH, SLIDE_WIDTH, SLIDE_HEIGHT);

  useEffect(() => {
    reportSlide(position.id, only ? { position: index + 1, count: playable.length } : undefined);
    // Others in the room (and anyone following) see the slide on screen, not the one the editor had.
    useView.getState().setShowing(position.id);
  }, [position.id, only, index, playable.length]);

  // A slide that left the show (deleted, skipped) hands over to its neighbour.
  useEffect(() => {
    if (playable.length === 0) {
      useView.getState().present(null);
      return;
    }
    if (!playable.includes(position.id)) {
      const id = playable[Math.min(index, playable.length - 1)]!;
      setPosition((p) => ({ id, done: only ? stepCount(id) : 0, animate: false, fired: p.fired }));
    }
  }, [playable, position.id, index, only]);

  /* ----- Navigation ----- */

  const ownStep = useMemo(() => (slide && firings ? ownStepsDone(playOrder(slide, firings), position.done) : position.done), [slide, firings, position.done]);
  const embedPictures = useEmbedPictures(currentRoot, slide, ownStep, !showWindow);

  /** A black or white screen, or the end of the show, over the slide. */
  const [blank, setBlank] = useState<BlankScreen | null>(null);
  /** The grid of slides, over the stage and (seen only there) in the speaker view. */
  const [stageGrid, setStageGrid] = useState(false);
  const [notesGrid, setNotesGrid] = useState(false);
  const stageGridKeys = useRef<ShowGridKeys>(null);
  const notesGridKeys = useRef<ShowGridKeys>(null);
  /** The key held down has done its part (it closed a grid, or started a clip): its repeats do nothing. */
  const spentPress = useRef(false);
  const exitRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    setBlank(null);
    setStageGrid(false);
  }, [position.id]);

  const go = useCallback(
    (target: number, direction: 1 | -1, options: { allDone?: boolean; cut?: boolean; afresh?: boolean } = {}) => {
      const list = playableSlides();
      const id = list[target];
      if (!id || id === position.id) return;
      finishTransition.current?.();
      const deck = useDeck.getState();
      const from = shownSlide(position.id, deck);
      const to = shownSlide(id, deck);
      if (!to) return;
      const firedHere = position.fired[position.id] ?? NOTHING_FIRED;
      const fired = options.afresh ? {} : { ...position.fired, [position.id]: firingsLeft(firedHere) };
      const done = options.allDone ? stepsOf(to, only ? undefined : fired[id]).length : 0;
      const animate = !options.cut && !prefersReducedMotion();
      const arrival = animate && from ? sceneArrival(currentRoot.current, from, to, deck.index) : undefined;
      const kind = animate && from && !arrival ? transitionBetween(from, to, direction) : null;
      const look = kind && from && currentRoot.current
        ? leavingLook(currentRoot.current, from, embedPictures.current, { magic: kind.kind === 'magic', finished: position.done >= stepsOf(from, only ? undefined : firedHere).length })
        : undefined;
      setLeaving(kind && from ? { slide: from, done: position.done, firings: only ? undefined : firedHere, direction, kind, look } : null);
      setStartedClips(new Set());
      setPosition({ id, done, animate: false, arrival, fired, seen: direction < 0, steppedBack: direction < 0 && options.allDone === true && !options.cut });
    },
    [position, only, embedPictures],
  );

  /** To a slide out of turn (its number, a link, Home and End, the grid): from its start, over whatever covered the stage. */
  const jump = useCallback(
    (target: number, allDone = only) => {
      setBlank(null);
      setStageGrid(false);
      if (target !== index) {
        go(target, target > index ? 1 : -1, { cut: true, allDone });
        return;
      }
      finishTransition.current?.();
      if (!allDone) deckWalk.current?.enter(false);
      setPosition((p) => ({ ...p, done: allDone ? steps.length : 0, animate: false, fired: allDone ? p.fired : { ...p.fired, [p.id]: firingsAt(p.fired[p.id] ?? NOTHING_FIRED, 0) } }));
    },
    [go, index, only, steps.length],
  );

  /** A tile picked in a grid. The slide on screen keeps its step. */
  const pick = useCallback(
    (target: number) => {
      setNotesGrid(false);
      if (target !== index) {
        jump(target);
        return;
      }
      setBlank(null);
      setStageGrid(false);
    },
    [jump, index],
  );

  /** One step on; true when it started a clip instead. `held`: by a key held down, which never ends the show. */
  const next = useCallback(
    (held = false): boolean => {
      if (stageGrid) {
        setStageGrid(false);
        return true;
      }
      if (leaving) {
        finishTransition.current?.();
        return false;
      }
      if (blank) {
        // Past the end the show ends; a black or white screen goes back to the slide.
        if (blank !== 'end') setBlank(null);
        else if (!held) exitRef.current();
        return false;
      }
      // A step forward first starts a clip on screen that waits for a click.
      if (playWaitingClip(currentRoot.current, playedNumber(steps, position.done))) return true;
      if (deckSteps.left > 0) {
        deckWalk.current?.turn(1);
        return false;
      }
      if (only) {
        if (index < playable.length - 1) go(index + 1, 1, { allDone: true });
      } else if (position.done < steps.length) setPosition((p) => ({ ...p, done: p.done + 1, animate: true }));
      else if (index < playable.length - 1) go(index + 1, 1);
      else if (options.repeat) go(0, 1, { afresh: true });
      else if (!held && !coarse) setBlank('end');
      return false;
    },
    [stageGrid, leaving, blank, deckSteps, only, position.done, steps, index, playable.length, go, options.repeat, coarse],
  );

  const aboutLink = useCallback(
    (href: string): ShowLink => {
      const lead = linkLead(href, localSlide(href), playable, index);
      return typeof lead === 'number' ? { lead, slide: pagerText(lead, playable.length, slideTitle(slides[lead]!, LINK_TITLE)).announcement } : { lead };
    },
    [slides, playable, index],
  );

  const followLink = (href: string): void => {
    const { lead } = aboutLink(href);
    if (href === 'next' || href === 'previous') {
      if (typeof lead === 'number') go(lead, lead > index ? 1 : -1, { allDone: only && lead < index });
    } else if (typeof lead === 'number') jump(lead);
    else if (lead === 'web') {
      // The tab that opens takes full screen away: the next press on the slide brings it back.
      if (screen.on) screen.wait(true);
      openAddress(href);
    }
  };

  const previous = useCallback(() => {
    if (stageGrid) {
      setStageGrid(false);
      return;
    }
    if (leaving) finishTransition.current?.();
    if (blank) {
      setBlank(null);
      return;
    }
    if (deckSteps.behind > 0) {
      deckWalk.current?.turn(-1);
      return;
    }
    if (only) {
      if (index > 0) go(index - 1, -1, { allDone: true });
      return;
    }
    if (position.done > 0) {
      const done = position.done - 1;
      setPosition((p) => ({ ...p, done, animate: false, fired: { ...p.fired, [p.id]: firingsAt(p.fired[p.id] ?? NOTHING_FIRED, done) } }));
      return;
    }
    if (index > 0) go(index - 1, -1, { allDone: true });
  }, [stageGrid, leaving, blank, deckSteps, only, position.done, index, go]);

  /** An element that plays builds was clicked, on the stage or in a speaker view. */
  const playTrigger = useCallback(
    (id: string) => {
      if (stageGrid) setStageGrid(false);
      if (stageGrid || blank) return;
      finishTransition.current?.();
      setPosition((p) => ({ ...p, done: p.done + 1, animate: true, fired: { ...p.fired, [p.id]: [...(p.fired[p.id] ?? NOTHING_FIRED), { id, after: p.done }] } }));
    },
    [stageGrid, blank],
  );

  const toggleBlank = (screen: 'black' | 'white'): void => {
    setBlank(blank === screen && !stageGrid ? null : screen);
    setStageGrid(false);
  };
  /** `beside`: the speaker view's own grid. */
  const toggleGrid = (beside: boolean): void => (beside ? setNotesGrid : setStageGrid)((open) => !open);
  const togglePause = useCallback(() => setHold({ timers: !paused, loops: !paused }), [paused]);
  const holdTimers = useCallback(() => setHold((held) => (held.timers ? held : { ...held, timers: true })), []);

  const exit = useCallback(() => {
    setBlank(null);
    const id = position.id;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    useView.getState().present(null);
    useView.getState().showSlide(id);
    reportSlide(id);
  }, [position.id]);
  exitRef.current = exit;

  // Auto steps: the first plays as the slide settles, the rest right after the step before.
  useEffect(() => {
    if (leaving || hold.loops || blank) return;
    const step = steps[position.done];
    if (!step?.auto) return;
    const timer = setTimeout(() => setPosition((p) => (p.id === position.id ? { ...p, done: p.done + 1, animate: true } : p)), position.done === 0 ? 0 : steps[position.done - 1]?.ms ?? BUILD_MS);
    return () => clearTimeout(timer);
  }, [leaving, hold.loops, blank, steps, position.id, position.done]);

  // Timed auto-advance (`data-advance`) when all builds on the slide have played.
  useEffect(() => {
    if (only || leaving || blank || stageGrid || hold.timers || !slide?.advance) return;
    if (position.done < steps.length) return;
    const ms = slide.advance * 1000;
    const timer = setTimeout(() => next(), ms);
    return () => clearTimeout(timer);
  }, [only, leaving, blank, stageGrid, hold.timers, slide?.advance, position.done, steps.length, next]);

  /* ----- Transitions ----- */

  useLayoutEffect(() => {
    if (!leaving || !slide) return;
    // A slide that cannot be drawn, or a transition that fails, cuts to the next slide.
    if (!leavingRoot.current || !currentRoot.current) {
      setLeaving(null);
      return;
    }
    let run: ReturnType<typeof runTransition>;
    try {
      if (leaving.look) applyLeavingLook(leavingRoot.current, leaving.look);
      run = runTransition(leaving.kind, { slide: leaving.slide, root: leavingRoot.current }, { slide, root: currentRoot.current }, leaving.direction, scale);
    } catch (error) {
      reportError(error);
      setLeaving(null);
      return;
    }
    let live = true;
    finishTransition.current = run.finish;
    void run.done.then(() => {
      if (!live) return;
      finishTransition.current = null;
      setLeaving(null);
    });
    return () => {
      live = false;
    };
    // The transition runs once per slide change; a resize mid-way does not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving]);

  /* ----- Controls and full screen ----- */

  // The control bar hides at `hideAt`: CONTROLS_IDLE_MS after the last move, never before a linger ends.
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideAt = useRef(0);
  const wake = useCallback((delay: number = CONTROLS_IDLE_MS) => {
    setControls(true);
    const now = performance.now();
    hideAt.current = controlsHideAt(hideAt.current, now, delay);
    if (idle.current) clearTimeout(idle.current);
    idle.current = setTimeout(() => setControls(false), hideAt.current - now);
  }, []);

  const screen = useShowFullscreen(root, () => {
    // Back from full screen with the show still on: the controls stay up a while.
    wake(CONTROLS_LINGER_MS);
    if (!stageGrid) return;
    setStageGrid(false);
    screen.wait(true);
  });
  const covered = blank !== null || stageGrid;
  const barShown = controls || stageGrid;
  /** Full screen was lost, or refused itself to the notes window: that window says how it comes back. */
  const hinted = screen.waits && !screen.on && !screen.denied && document.fullscreenEnabled;

  /* ----- Input ----- */

  const readKey = useMemo(showKeyReader, []);
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!event.repeat) spentPress.current = false;
    if (event.defaultPrevented || isComposingKey(event) || event.metaKey || event.ctrlKey || event.altKey) return;
    const view = event.currentTarget as Window;
    /** Pressed in a speaker view: its own grid takes the keys. */
    const beside = view === speakerWindow || (showWindow !== null && view === window);
    const place = `${index} ${position.done}`;
    const { on: letters } = useSingleKeys.getState();
    if (event.key === 'Tab') {
      readKey(event, [], place, letters);
      if (only || beside || !root.current) return;
      event.preventDefault();
      wake();
      cycleShow(root.current, currentRoot.current, event.shiftKey, covered);
      return;
    }
    const target = event.target as HTMLElement | null;
    const on = (selector: string): boolean => Boolean(target?.closest?.(selector));
    if (on('textarea, input, [contenteditable]:not([contenteditable="false"])')) return;
    if (event.repeat && spentPress.current) {
      event.preventDefault();
      return;
    }
    const inGrid = on('[data-presenter-grid]');
    if (event.key === ' ' && !inGrid && on('button, video')) return;
    if (event.key !== 'Escape' && on('video,[data-open-artifacts-clip-controls]')) return;

    const gridOpen = beside ? notesGrid : stageGrid;
    const grid = beside ? notesGridKeys.current : stageGridKeys.current;
    if (gridOpen && event.key !== 'Enter' && grid?.press(event)) {
      readKey(event, [], place, letters);
      return;
    }
    /** A key in the window with the slide brings back a full screen that waits for one. */
    const resume = (): boolean => !event.repeat && !beside && screen.resume();
    const action = readKey(event, numbers, place, letters);
    if (action === 'start') {
      if (only) return;
      event.preventDefault();
      if (view === speakerWindow) return;
      setBlank(null);
      setStageGrid(false);
      if (showWindow) showWindow.focus();
      else if (!document.fullscreenElement && !event.repeat) screen.enter();
      wake();
      return;
    }
    if (action === 'fullscreen') {
      if (only || showWindow) return;
      event.preventDefault();
      if (event.repeat) return;
      // The browser lets only the window with the slide go full screen.
      if (beside && !document.fullscreenElement) screen.wait(true);
      else screen.toggle();
      return;
    }
    if (action === 'digit') {
      event.preventDefault();
      return;
    }
    if (action) {
      event.preventDefault();
      resume();
      if (action === 'grid' || action === 'pause' || 'blank' in action) {
        if (event.repeat) return;
        if (action === 'pause') {
          if (pauseText) togglePause();
        } else if (action !== 'grid') toggleBlank(action.blank);
        else if (!only) toggleGrid(beside);
      } else if ('slide' in action) {
        if (beside && notesGrid) pick(action.slide);
        else jump(action.slide);
      } else if (action.step === 1) spentPress.current = next(event.repeat);
      else previous();
      return;
    }
    switch (event.key) {
      case 'Enter':
      case 'ArrowRight':
      case 'ArrowDown':
      case 'PageDown':
      case ' ':
        if (event.key === 'Enter') {
          if (gridOpen && (inGrid || !on(pressedByEnter))) {
            grid?.press(event);
            return;
          }
          if (on(pressedByEnter)) return;
        }
        event.preventDefault();
        if (!resume()) spentPress.current = next(event.repeat);
        return;
      case 'ArrowLeft':
      case 'ArrowUp':
      case 'PageUp':
        event.preventDefault();
        if (!resume()) previous();
        return;
      case 'Home':
        event.preventDefault();
        if (!resume()) jump(0);
        return;
      case 'End':
        event.preventDefault();
        if (!resume()) jump(playable.length - 1, true);
        return;
      case 'Escape':
        event.preventDefault();
        if (gridOpen) {
          if (beside) setNotesGrid(false);
          else setStageGrid(false);
        } else if (!event.repeat || view === speakerWindow) exit();
        return;
    }
  });

  useEffect(() => {
    const press = (event: KeyboardEvent): void => onKey(event);
    const views = [window, speakerWindow, showWindow];
    for (const view of views) view?.addEventListener('keydown', press);
    return () => {
      for (const view of views) view?.removeEventListener('keydown', press);
    };
  }, [speakerWindow, showWindow]);

  useEffect(() => {
    const onResize = (): void => setSize({ w: host.innerWidth, h: host.innerHeight });
    host.addEventListener('resize', onResize);
    return () => {
      host.removeEventListener('resize', onResize);
      if (idle.current) clearTimeout(idle.current);
    };
  }, [host]);

  // Closing a grid spends the key that did it.
  useEffect(() => {
    if (!stageGrid && !notesGrid) return;
    wake();
    return () => {
      spentPress.current = true;
      wake();
    };
  }, [stageGrid, notesGrid, wake]);

  // Before the next one, which would leave the show itself as what had the focus.
  useLayoutEffect(() => {
    if (only || showWindow) return;
    const owner = root.current;
    const prior = document.activeElement as HTMLElement | null;
    owner?.focus({ preventScroll: true });
    return () => {
      if (document.activeElement !== document.body && !owner?.contains(document.activeElement)) return;
      const fallback = document.querySelector<HTMLElement>('[data-slides-present-entry] button');
      const back = prior?.isConnected && prior !== document.body ? prior : fallback;
      back?.focus({ preventScroll: true });
      // Nothing outside the show takes the focus until full screen is over.
      if (document.fullscreenElement) document.addEventListener('fullscreenchange', () => {
        if (document.activeElement === document.body) back?.focus({ preventScroll: true });
      }, { once: true });
    };
  }, [only, showWindow]);

  // Focus on something of the slide that went away or was covered (or on nothing) comes back to the show, so the keyboard goes on.
  useLayoutEffect(() => {
    const owner = root.current;
    const page = owner?.ownerDocument;
    if (only || !owner || !page?.hasFocus()) return;
    const focused = page.activeElement;
    const reachable = !covered && currentRoot.current?.contains(focused) && focused?.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    if (focused === page.body || (focused?.closest('[data-open-artifacts-mode="present"]') && !reachable)) owner.focus({ preventScroll: true });
  }, [only, position.id, position.done, covered]);

  // When this window last gained focus: a press right after only focuses it.
  const focusedAt = useRef(-Infinity);
  const focusing = useRef(false);
  useEffect(() => {
    const onFocus = (event: FocusEvent): void => {
      focusedAt.current = event.timeStamp;
    };
    host.addEventListener('focus', onFocus);
    return () => host.removeEventListener('focus', onFocus);
  }, [host]);

  /* ----- Speaker notes ----- */

  /** Opens the notes popup; when it can't open, docks the notes or says why. */
  const openNotesWindow = (atStart: boolean): boolean => {
    const wasFullscreen = Boolean(document.fullscreenElement);
    const popup = openSpeakerPopup();
    if (!popup) {
      const fallback = notesBlocked(screenStarted, atStart);
      setBlockedBefore(true);
      setPanel(fallback.notes === 'panel');
      if (fallback.toast) toast.add({ title: fallback.toast });
      return false;
    }
    if (wasFullscreen) screen.wait(true);
    setPanel(false);
    setSpeakerWindow(popup);
    return true;
  };

  const toggleNotes = (): void => {
    wake();
    switch (notesToggle({ notes, screenStarted, fullscreen: Boolean(document.fullscreenElement), enteringFullscreen: screen.entering.current, coarse })) {
      case 'close-window':
        speakerWindow?.close();
        closeNotesWindow();
        return;
      case 'hide-panel':
        setPanel(false);
        return;
      case 'show-panel':
        setPanel(true);
        return;
      case 'open-window':
        openNotesWindow(false);
        return;
      case 'none':
        return;
    }
  };
  const closeNotesWindow = useCallback(() => {
    setSpeakerWindow(null);
    setNotesGrid(false);
  }, []);

  useEffect(() => {
    const step = speaker && !showWindow ? notesAtStart(screenStarted, coarse) : 'none';
    if (step === 'show-panel') setPanel(true);
    const beside = step === 'open-window' && openNotesWindow(true);
    // A show without full screen keeps its controls up longer.
    if (!screenStarted || only || !root.current?.requestFullscreen || document.fullscreenElement) {
      wake(CONTROLS_LINGER_MS);
      return;
    }
    wake();
    // The press that started the show opens one thing: after the notes window, full screen waits for the next.
    if (beside || navigator.userActivation?.isActive === false) screen.wait(true);
    else screen.enter();
    // Only when the show starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The show's own window: the deck's typefaces and late styles follow it, and closing it ends the show.
  usePopupStyles(showWindow);
  usePopupClosed(showWindow, exit);

  useEffect(() => (awake ? keepAwake() : undefined), [awake]);
  useEffect(() => (awake && showWindow ? keepAwake(showWindow) : undefined), [awake, showWindow]);

  // The show ends: the popup closes with it.
  useEffect(() => {
    const away = (): void => {
      speakerWindow?.close();
      showWindow?.close();
    };
    window.addEventListener('pagehide', away);
    return () => {
      window.removeEventListener('pagehide', away);
      speakerWindow?.close();
    };
  }, [speakerWindow, showWindow]);

  const onStartClip = useCallback((key: string) => setStartedClips((set) => new Set([...set, key])), []);

  const order = useDeck((s) => s.index.order);
  const numbers = useMemo(() => playable.map((id) => order.indexOf(id) + 1), [playable, order]);
  const gridStep = useMemo(() => ({ done: position.done, firings: firings ?? NOTHING_FIRED }), [position.done, firings]);

  if (!slide) return null;
  const canPrevious = index > 0 || position.done > 0 || deckSteps.behind > 0;
  const canNext = index < playable.length - 1 || position.done < steps.length || deckSteps.left > 0 || options.repeat;
  const original = whole && blank !== 'end' ? cardDestination(whole, cardHost(true), wholeInfo) : undefined;
  /** Pointer moves over a frame are not heard, so the bar stays in reach. */
  const barRests = original?.frame !== undefined && !covered;
  const mounted = mountedSlides(slides, slide, { leaving: leaving?.slide, ahead: only || showWindow ? undefined : slideAhead(slides, index, options.repeat) });
  const deckOn = (item: Slide): WalkedDeck | undefined => (!only && walksDeck(slides, playable.indexOf(item.id), buildSteps(item).length) ? walkedDeck : undefined);

  /** The slide and what covers it, in this window or the show's own. */
  const stage = (
    <>
      <div className="absolute inset-x-0 top-0 isolate" style={{ height: stageH }} inert={covered}>
        {mounted.map(({ slide: item, part, key }) =>
          part === 'current' ? (
            <ShowSlide
              key={key}
              slide={item}
              done={position.done}
              firings={firings}
              onTrigger={only ? undefined : playTrigger}
              animate={position.animate}
              scale={scale}
              room={room}
              rootRef={currentRoot}
              arrival={position.arrival}
              paused={hold.loops}
              startedClips={startedClips}
              onStartClip={onStartClip}
              aboutLink={aboutLink}
              onLink={followLink}
              className="z-[2]"
              motion
              seen={position.seen}
              walkedDeck={deckOn(item)}
              showWindow={showWindow !== null}
            />
          ) : part === 'ahead' ? (
            <ShowSlide key={key} slide={item} done={0} firings={NOTHING_FIRED} ahead animate={false} scale={scale} className="z-0 opacity-[0.001]" walkedDeck={deckOn(item)} />
          ) : (
            <ShowSlide key={key} slide={item} done={leaving?.done ?? 0} firings={leaving?.firings} leaving animate={false} scale={scale} room={room} rootRef={leavingRoot} className={leaving?.kind.kind === 'uncover' ? 'z-[3]' : 'z-[1]'} walkedDeck={deckOn(item)} showWindow={showWindow !== null} embedPictures={showWindow ? undefined : leaving?.look?.embeds} />
          ),
        )}
        <PicturesAhead key={`ahead ${position.id}`} slide={slides[index + 1] ?? (options.repeat ? slides[0] : undefined)} scale={scale} page={host.document} />
      </div>
      {blank ? (
        <div data-presenter-blank={blank} className="absolute inset-x-0 top-0 z-10 flex items-center justify-center" style={{ background: blank === 'white' ? '#fff' : '#000', height: stageH }}>
          {blank === 'end' ? <p className="text-sm text-white/60">{END_OF_SHOW}</p> : null}
        </div>
      ) : null}
      {stageGrid ? (
        <div className="absolute inset-x-0 top-0 z-10 flex flex-col bg-black" style={{ height: stageH }}>
          <ShowGrid slides={slides} numbers={numbers} at={index} step={gridStep} onPick={pick} keys={stageGridKeys} overStage />
        </div>
      ) : null}
      <ShowAnnouncer slide={slide} steps={steps} done={position.done} index={index} count={playable.length} blank={blank} quiet={stageGrid} onlyFocused={only} />
    </>
  );

  /** Presses, swipes and clicks on the stage. */
  const pointer: HTMLAttributes<HTMLDivElement> = {
    onPointerMove: only ? undefined : () => wake(),
    onPointerDown: (event) => {
      swiped.current = false;
      swipe.current = event.button === 0 && event.isPrimary && !(event.target as Element).closest(ownsPress)
        ? { x: event.clientX, y: event.clientY, at: event.timeStamp, pointer: event.pointerId } : null;
      focusing.current = isFocusingPress({
        pointerType: event.pointerType,
        fullscreen: Boolean(host.document.fullscreenElement),
        hasFocus: host.document.hasFocus(),
        sinceFocus: event.timeStamp - focusedAt.current,
      });
    },
    onPointerCancel: () => { swipe.current = null; },
    onPointerUp: (event) => {
      const startAt = swipe.current;
      swipe.current = null;
      if (!startAt || startAt.pointer !== event.pointerId) return;
      const way = event.pointerType === 'mouse' ? 0 : swipeTurn(event.clientX - startAt.x, event.clientY - startAt.y, event.timeStamp - startAt.at);
      if (!way) return;
      swiped.current = true;
      if (way > 0) next();
      else previous();
    },
    onClick: (event) => {
      if (swiped.current && event.detail > 0) {
        event.preventDefault();
        swiped.current = false;
        return;
      }
      if ((event.target as Element).closest(ownsPress)) return;
      if (event.detail > 1 || screen.resume()) return;
      if (focusing.current) {
        focusing.current = false;
        wake();
        return;
      }
      next();
    },
    onContextMenu: (event) => {
      if ((event.target as Element).closest(ownsPress)) return;
      event.preventDefault();
      previous();
    },
  };

  const speakerShow: SpeakerShow = {
    slides,
    numbers,
    index,
    slide,
    position,
    steps: steps.length,
    deckSteps,
    firings: firings ?? NOTHING_FIRED,
    blank,
    nextIndex: index < playable.length - 1 ? index + 1 : options.repeat ? 0 : null,
    canPrevious: canPrevious || covered,
    canNext: canNext || covered,
    still: hold.loops,
    pause: pauseText === null ? null : { label: keyedLabel(pauseText, singleKeys), paused, toggle: togglePause },
    grid: playable.length > 1 ? { label: keyedLabel(GRID_LABEL, singleKeys), open: notesGrid, toggle: () => toggleGrid(true), pick, keys: notesGridKeys } : null,
    clock,
    onClock: setClock,
    onNext: () => void next(),
    onPrevious: previous,
    onTrigger: playTrigger,
    onNotesEdited: holdTimers,
  };

  if (showWindow) {
    const target = popupRoot(showWindow);
    return (
      <>
        {target ? createPortal(<div ref={root} tabIndex={-1} className="relative h-full select-none overflow-hidden bg-black outline-none" {...pointer}>{stage}</div>, target) : null}
        <SpeakerPage show={speakerShow} notes={speaker} onExit={exit} />
      </>
    );
  }

  const show = (
    <div
      ref={root}
      role={only ? 'group' : 'dialog'}
      aria-modal={only ? undefined : true}
      aria-label={only ? pagerText(index, playable.length, slideTitle(slide)).announcement : uiText('Presentation')}
      tabIndex={only ? 0 : -1}
      data-presenter-only={only ? '' : undefined}
      className={cn(
        'fixed inset-0 z-[2000] select-none overflow-hidden',
        only ? 'outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-4 focus-visible:outline-accent' : 'bg-black',
        !barShown && !only && 'cursor-none',
      )}
      style={only ? { background: backdrop(slide) ?? '#000' } : undefined}
      {...pointer}
    >
      {stage}

      {notesUnder ? (
        <div data-presenter-notes className="absolute inset-x-0 bottom-0 flex flex-col border-t border-white/15 bg-neutral-950 text-white" style={{ height: size.h - stageH }}>
          <div className="flex items-center gap-2 px-4 pt-2 text-[11px] uppercase tracking-wide text-white/50">
            <span className="flex-1">{uiFormat`Speaker notes \u00b7 Slide ${index + 1} of ${playable.length}`}</span>
            <NotesSizeControl size={notesSize} onSize={setNotesSize} />
          </div>
          <NotesRest className="min-h-0 flex-1" style={{ fontSize: 18 * notesSize }}>
            <NotesEditor key={position.id} slideId={position.id} label={uiText('Speaker notes')} onEdited={holdTimers} className="h-full w-full px-4 py-2 leading-relaxed text-white before:text-white/40" />
          </NotesRest>
        </div>
      ) : null}

      {only ? null : <div
        data-presenter-controls
        onFocus={() => wake()}
        className={cn(
          'absolute bottom-4 z-20 flex w-max max-w-[calc(100%-1rem)] flex-wrap items-center justify-center gap-1 rounded-[1.75rem] bg-neutral-900/85 px-2 py-1 text-white shadow-lg backdrop-blur transition-opacity duration-300',
          holdsWhole ? 'left-4' : 'left-1/2 -translate-x-1/2',
          barShown ? 'opacity-100' : barRests ? 'opacity-70' : 'pointer-events-none opacity-0',
        )}
        style={notesUnder ? { bottom: size.h - stageH + 16 } : undefined}
      >
        <IconButton label={uiText('Previous')} shortcut={'\u2190'} icon={<ChevronLeft className="size-4" />} className="text-white hover:bg-white/15 hover:text-white" disabled={!canPrevious && !covered} onClick={previous} />
        <span className="min-w-16 text-center text-xs tabular-nums text-white/80">
          {index + 1}
          <span className="text-white/50"> / {playable.length}</span>
        </span>
        <IconButton
          label={uiText('Next')}
          shortcut="→"
          icon={<ChevronRight className="size-4" />}
          className="text-white hover:bg-white/15 hover:text-white"
          disabled={!canNext && !covered}
          onClick={() => next()}
        />
        <span className="mx-1 h-4 w-px bg-white/20" />
        {playable.length > 1 ? (
          <IconButton
            label={keyedLabel(GRID_LABEL, singleKeys)}
            active={stageGrid}
            icon={<LayoutGrid className="size-4" />}
            className={cn('text-white hover:bg-white/15 hover:text-white', stageGrid && 'bg-white/20 text-white hover:bg-white/25')}
            onClick={() => toggleGrid(false)}
          />
        ) : null}
        {pauseText !== null ? (
          <IconButton
            label={keyedLabel(pauseText, singleKeys)}
            icon={paused ? <Play className="size-4" /> : <Pause className="size-4" />}
            className="text-white hover:bg-white/15 hover:text-white"
            onClick={togglePause}
          />
        ) : null}
        {original && wholeInfo ? (
          <Button
            size="sm"
            variant="ghost"
            role="link"
            className="gap-1 text-white hover:bg-white/15 hover:text-white"
            onClick={() => {
              if (screen.on) screen.wait(true);
              openAddress(original.href);
            }}
          >
            <span className="max-w-48 truncate">{wholeInfo.title}</span>
            <ArrowUpRight className="size-3.5 shrink-0" aria-hidden />
          </Button>
        ) : null}
        {hasNotes || notes !== 'off' ? (
          <IconButton
            label={notesToggleLabel({ notes, fullscreen: screen.on, coarse, blockedBefore })}
            active={notes !== 'off'}
            icon={<StickyNote className="size-4" />}
            className={cn('text-white hover:bg-white/15 hover:text-white', notes !== 'off' && 'bg-white/20 text-white hover:bg-white/25')}
            onClick={toggleNotes}
          />
        ) : null}
        {document.fullscreenEnabled ? (
          <IconButton
            label={keyedLabel(fullscreenLabel({ fullscreen: screen.on, denied: screen.denied }), singleKeys)}
            aria-keyshortcuts={singleKeys ? 'F' : undefined}
            aria-disabled={screen.denied && !screen.on ? true : undefined}
            icon={screen.on ? <Minimize className="size-4" /> : <Maximize className="size-4" />}
            className="text-white hover:bg-white/15 hover:text-white aria-disabled:opacity-40"
            onClick={() => {
              if (!screen.denied || screen.on) screen.toggle();
            }}
          />
        ) : null}
        {onPhone && editable ? (
          <Button size="sm" variant="ghost" className="text-white hover:bg-white/15 hover:text-white" onClick={exit}>
            {uiText('Edit')}
          </Button>
        ) : coarse ? (
          <IconButton label={EXIT_LABEL} icon={<X className="size-4" />} className="text-white hover:bg-white/15 hover:text-white" onClick={exit} />
        ) : (
          <Button size="sm" variant="ghost" icon={<X className="size-4" />} className="gap-1 text-white hover:bg-white/15 hover:text-white" onClick={exit}>
            {EXIT_LABEL}
          </Button>
        )}
      </div>}
    </div>
  );
  // Beside the show's element: what is pressed in the popup is no press on the slide.
  return (
    <>
      {show}
      {speakerWindow ? <SpeakerWindow popup={speakerWindow} show={speakerShow} hinted={hinted} onClosed={closeNotesWindow} /> : null}
    </>
  );
}

/** Plays the visible clip whose turn it is among those waiting for a click (the focused one first); false when none is due. */
function playWaitingClip(root: HTMLElement | null, played: number): boolean {
  const waiting = [...(root?.querySelectorAll<HTMLButtonElement>('[data-clip-waits]') ?? [])].filter(
    (button) => button.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true,
  );
  const pick = waiting[waitingClip(waiting.map((button) => ({ after: button.dataset.clipTurn, focused: button === document.activeElement })), played)];
  pick?.click();
  return Boolean(pick);
}
