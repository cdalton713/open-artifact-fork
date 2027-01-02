/**
 * The presentation model: which slides play, the build steps of a slide,
 * and the phase of every build-animated element at a step.
 *
 * Builds belong to pinned children of the section and run in number order
 * (1–50), builds sharing a number together. One without a number takes the
 * number after everything before it in the document, lines that come in one
 * by one included. An `auto` build runs right after the step before it (or
 * as the slide appears, when it is the first). What each object does is read
 * in builds.ts. One that waits for a click on an element (`on:<id>`) takes a
 * number only when it is written.
 *
 * A source slide's in-flow fragments (`class="fragment"`, see
 * `Slide.motion`) are steps too: `data-fragment-index` N steps with build
 * N + 1, as a pinned fragment does; the rest are numbered like builds.
 */

import { LIMITS, isPinned, withoutStarterWords, type Slide, type SlideNode, type Transition } from '@openartifactsai/slides-core';
import type { BuildPhase, PartPhases } from '../render/SlideView.tsx';
import { isSourceSlide, pictureObjects } from '../lib/slide-pictures.ts';
import { deckOrder, useDeck } from '../state/deck.ts';
import { buildPieces, objectBuilds, ownAnimations, timingOf, triggerOn, type BuildStart } from './builds.ts';
import { retimeAnimations } from './motion.ts';

/** One click (or automatic step) of a slide's builds. */
export interface BuildStep {
  /** Pinned child indexes that enter. */
  enter: number[];
  /** Pinned child indexes that leave. */
  exit: number[];
  /** Runs without waiting for a click. */
  auto: boolean;
  /** How long to wait before the next automatic step, including delays. */
  ms?: number;
  /** In-flow fragments revealed (element origins, see `Slide.motion`). */
  reveal?: number[];
  /** Pinned child indexes whose own animation starts. */
  play?: number[];
  /** Parts that come in, as [pinned child index, part]. */
  pieces?: Array<[child: number, piece: number]>;
  /** The number this step plays at. Parts of one object come in between two numbers. */
  order: number;
  /** Id of the element whose click plays this step (see click-triggers.ts). */
  trigger?: string;
}

/** Transition durations, ms. */
export const TRANSITION_MS: Record<Transition, number> = { fade: 320, push: 420, magic: 480 };

/** The slides that play, in order: not skipped, not held, not in conflict. */
export function playableSlides(state = useDeck.getState()): string[] {
  return deckOrder(state).filter((id) => {
    const entry = state.slides[id];
    return entry && !entry.slide.hidden;
  });
}

/** A slide of the deck as the audience sees it. */
export function shownSlide(id: string | null | undefined, state = useDeck.getState()): Slide | undefined {
  const slide = id ? state.slides[id]?.slide : undefined;
  return slide && withoutStarterWords(slide);
}

/**
 * A loop mark anywhere in the show makes the last slide lead back to the
 * first. `motion` says something in it never stops by itself; code frames
 * stand still in a show window of its own and on a single slide's page.
 * `endlessPictures`: the SVG pictures known to go on for ever.
 */
export function playbackOptions(slides: readonly Slide[], { showWindow = false, only = false, endlessPictures }: { showWindow?: boolean; only?: boolean; endlessPictures?: ReadonlySet<string> } = {}) {
  const scenesPlay = !showWindow && !only;
  return {
    repeat: slides.length > 1 && slides.some(slide => slide.loop),
    timed: slides.some(slide => slide.advance),
    motion: slides.some(slide => (scenesPlay && slide.children.some(child => child.kind === 'embed' && child.scene))
      || Object.values(slide.motion?.elements ?? {}).some(style =>
        Object.entries(style).some(([key, value]) => key.startsWith('animation') && /\binfinite\b/i.test(value)))
      || (isSourceSlide(slide) && pictureObjects(slide).some(src => endlessPictures?.has(src)))),
  };
}

/** A build, a fragment or an animation on its way to a step. */
interface StepEvent {
  /** Pinned child index, or -1 for an in-flow fragment. */
  child: number;
  kind: 'in' | 'out' | 'own' | 'piece' | 'reveal';
  order: number;
  /** A build that waits for a click on an element and has no number is by itself, ahead of what takes this one. */
  ahead?: number;
  auto: boolean;
  trigger?: string;
  origin?: number;
  piece?: number;
  together?: boolean;
  ms?: number;
}

/** What one object does, numbered from `next` where the page gave no number. */
function objectEvents(slide: Slide, node: SlideNode, child: number, next: number): StepEvent[] {
  const own = ownAnimations(slide, node);
  const builds = objectBuilds(node, own);
  const timing = timingOf(node);
  const events: StepEvent[] = [];
  const base = { child, ...(timing && { together: timing.with, ms: (timing.delay ?? 0) + (timing.duration ?? 500) }) };
  const reached = (before: readonly StepEvent[]): number => Math.max(next, ...before.map((event) => Math.floor(event.order) + 1));
  const start = (build: BuildStart): Pick<StepEvent, 'order' | 'ahead' | 'auto' | 'trigger'> => {
    const { order, auto } = build;
    const trigger = triggerOn(slide, build);
    const number = reached(events.filter((event) => event.ahead === undefined));
    if (order !== undefined || !trigger) return { order: order ?? number, auto, ...(trigger && { trigger }) };
    return { order: reached(events), ahead: number, auto, trigger };
  };
  if (builds.own) {
    const ms = Math.max(...retimeAnimations(own, timing ?? {}).map((a) => a.delay + a.duration * a.iterations));
    events.push({ ...base, ...start(builds.own), kind: 'own', ms });
  }
  if (builds.in) {
    const { by } = builds.in;
    const first = start(builds.in);
    const pieces = by ? buildPieces(node, by) : null;
    if (!pieces) events.push({ ...base, ...first, kind: 'in' });
    for (const { piece, after } of pieces?.sort((a, b) => a.after - b.after) ?? []) events.push({ ...base, ...first, kind: 'piece', piece, order: first.order + after });
  }
  if (builds.out) events.push({ ...base, ...start(builds.out), kind: 'out' });
  return events;
}

/** Every event of a slide in document order, and the number each pinned child would have taken by its place. */
function numberedEvents(slide: Slide, flow: boolean): { events: StepEvent[]; places: Map<number, number> } {
  const sources: Array<{ place: number; child: number; events: (next: number) => StepEvent[] }> = [];
  slide.children.forEach((node, child) => {
    if (isPinned(node)) sources.push({ place: node.origin ?? child, child, events: (next) => objectEvents(slide, node, child, next) });
  });
  if (flow) {
    // Only source slides have fragments, and their pinned children all carry an origin.
    for (const { origin, index } of slide.motion?.fragments ?? []) {
      sources.push({ place: origin, child: -1, events: (next) => [{ child: -1, kind: 'reveal', auto: false, origin, order: index === undefined ? next : Math.min(LIMITS.buildOrder, index + 1) }] });
    }
  }
  // A build without a number takes the one after everything before it in the document.
  let next = 1;
  const events: StepEvent[] = [];
  const places = new Map<number, number>();
  for (const source of sources.sort((a, b) => a.place - b.place)) {
    if (source.child >= 0) places.set(source.child, next);
    for (const event of source.events(next)) {
      events.push(event);
      if (event.ahead === undefined) next = Math.max(next, Math.floor(event.order) + 1);
    }
  }
  return { events, places };
}

/** The number each pinned child takes by its place when it has none of its own, and the highest number the slide reaches. */
export function buildNumbers(slide: Slide): { places: ReadonlyMap<number, number>; last: number } {
  const { events, places } = numberedEvents(slide, true);
  return { places, last: Math.max(0, ...events.filter((event) => event.ahead === undefined).map((event) => Math.floor(event.order))) };
}

const inPlayOrder = (a: StepEvent, b: StepEvent): number =>
  (a.ahead ?? a.order) - (b.ahead ?? b.order) || Number(a.ahead === undefined) - Number(b.ahead === undefined);

const playTogether = (a: StepEvent, b: StepEvent): boolean =>
  inPlayOrder(a, b) === 0 && (a.ahead === undefined || (a.child === b.child && a.order === b.order));

/**
 * The build steps of a slide. `flow: false` leaves in-flow fragments out
 * for callers that need only the pinned build timeline.
 */
export function buildSteps(slide: Slide, options: { flow?: boolean } = {}): BuildStep[] {
  const groups: StepEvent[][] = [];
  for (const event of numberedEvents(slide, options.flow !== false).events.sort(inPlayOrder)) {
    const last = groups.at(-1);
    if (last && playTogether(last[0]!, event)) last.push(event);
    else groups.push([event]);
  }
  const steps: BuildStep[] = [];
  for (const group of groups) {
    // A simultaneous effect follows its group's trigger, even when drawn below the triggering object.
    const trigger = group.findLast((event) => event.trigger)?.trigger;
    const follows = group.every((event) => event.together) && (!trigger || steps.at(-1)?.trigger === trigger);
    if (!follows || !steps.length) {
      const { ahead, order } = group[0]!;
      steps.push({ enter: [], exit: [], auto: follows || group.some((event) => event.auto), order: ahead ?? order, ...(trigger && { trigger }) });
    }
    for (const event of group) putEvent(steps.at(-1)!, event);
  }
  return steps;
}

function putEvent(step: BuildStep, event: StepEvent): void {
  if (event.ms) step.ms = Math.max(step.ms ?? 0, event.ms);
  switch (event.kind) {
    case 'in':
      step.enter.push(event.child);
      break;
    case 'out':
      step.exit.push(event.child);
      break;
    case 'own':
      (step.play ??= []).push(event.child);
      break;
    case 'piece':
      (step.pieces ??= []).push([event.child, event.piece!]);
      break;
    case 'reveal':
      (step.reveal ??= []).push(event.origin!);
  }
}

/** In-flow fragments still hidden after `done` steps (element origins). */
export function hiddenFragments(slide: Slide, steps: readonly BuildStep[], done: number): Set<number> {
  const hidden = new Set((slide.motion?.fragments ?? []).map((f) => f.origin));
  for (const step of steps.slice(0, done)) for (const origin of step.reveal ?? []) hidden.delete(origin);
  return hidden;
}

/**
 * The phase of every build-animated child after `done` of `steps`, and of
 * each part of one that comes in part by part. The step just played
 * (`animate`) shows as entering / exiting. A build that waits for a click on
 * an element is not among `steps` until then; its object waits all the same.
 */
export function buildPhases(slide: Slide, steps: readonly BuildStep[], done: number, animate: boolean): Map<number, BuildPhase | PartPhases> {
  const whole = new Map<number, BuildPhase>();
  const parts = new Map<number, Map<number, BuildPhase>>();
  const all = buildSteps(slide);
  for (const [i, piece] of all.flatMap((step) => step.pieces ?? [])) parts.set(i, (parts.get(i) ?? new Map<number, BuildPhase>()).set(piece, 'before'));
  slide.children.forEach((_child, i) => {
    if (all.some((step) => step.enter.includes(i))) whole.set(i, 'before');
    else if (parts.has(i) || all.some((step) => step.exit.includes(i))) whole.set(i, 'shown');
  });
  steps.slice(0, done).forEach((step, k) => {
    const latest = animate && k === done - 1;
    for (const i of step.enter) whole.set(i, latest ? 'entering' : 'shown');
    for (const i of step.exit) whole.set(i, latest ? 'exiting' : 'gone');
    for (const [i, piece] of step.pieces ?? []) {
      const each = parts.get(i)!;
      // Coming in again after the whole object left, it starts over.
      if (whole.get(i) === 'gone') {
        whole.set(i, 'shown');
        for (const part of each.keys()) each.set(part, 'before');
      }
      each.set(piece, latest ? 'entering' : 'shown');
    }
  });
  const phases = new Map<number, BuildPhase | PartPhases>(whole);
  for (const [i, each] of parts) {
    phases.set(i, { whole: whole.get(i)!, parts: each, effect: objectBuilds(slide.children[i]!).in?.effect ?? 'fade' });
  }
  return phases;
}

/** The phases of a slide at rest: an object that has left is drawn all the same, so nothing on the page goes missing from a picture of it. */
export function restingPhases(slide: Slide): Map<number, BuildPhase | PartPhases> {
  const steps = buildSteps(slide);
  const phases = buildPhases(slide, steps, steps.length, false);
  for (const [child, phase] of phases) {
    if (phase === 'gone') phases.set(child, 'shown');
    else if (typeof phase === 'object') phases.set(child, { ...phase, whole: 'shown' });
  }
  return phases;
}

/** The build number the show has reached after `done` steps; every number once all have played. */
export function playedNumber(steps: readonly BuildStep[], done: number): number {
  const next = steps[done];
  return next ? Math.floor(next.order) - 1 : Infinity;
}

/** The number of steps an `auto` chain runs from `from` (inclusive). */
export function autoRun(steps: readonly BuildStep[], from: number): number {
  let n = 0;
  while (from + n < steps.length && steps[from + n]!.auto) n++;
  return n;
}
