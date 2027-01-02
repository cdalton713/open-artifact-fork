/**
 * Builds that wait for a click on another element of the slide
 * (`data-build-in="fade on:map"`). They stay out of the slide's own steps:
 * clicking the element plays its next group of them where the show is, and
 * starts over after the last. Written ids that name nothing on the slide
 * leave their builds in the usual order.
 */

import { walkNodes, type Slide } from '@openartifactsai/slides-core';
import { buildSteps, type BuildStep } from './present.ts';

/** An element that plays builds when clicked. */
export interface ClickTrigger {
  id: string;
  /** Where it is in the slide. */
  path: readonly number[];
  /** What each click plays: a step, and the automatic ones after it. */
  groups: BuildStep[][];
}

/** One click on a trigger. */
export interface Firing {
  id: string;
  /** The slide's step it was clicked at; -1 once the show has left the slide. */
  after: number;
}

/** The steps of a slide during a show. */
export interface PlayOrder {
  /** Played on an earlier visit to the slide. */
  past: BuildStep[];
  /** The slide's own steps with the clicked ones among them. */
  steps: BuildStep[];
  /** The steps that play only when their trigger is clicked. */
  clicked: ReadonlySet<BuildStep>;
}

/** The slide's triggers, with the steps each one plays. */
export function clickTriggers(slide: Slide, steps: readonly BuildStep[] = buildSteps(slide)): ClickTrigger[] {
  if (!steps.some((step) => step.trigger)) return [];
  const byId = new Map<string, ClickTrigger>();
  walkNodes(slide, ({ id }, path) => {
    if (id) byId.set(id, { id, path, groups: [] });
  });
  let current: ClickTrigger | undefined;
  for (const step of steps) {
    const own = step.trigger ? byId.get(step.trigger) : undefined;
    if (current && step.auto && (!own || own === current)) current.groups.at(-1)!.push(step);
    else {
      current = own;
      own?.groups.push([step]);
    }
  }
  return [...byId.values()].filter((trigger) => trigger.groups.length > 0);
}

/** The slide's steps after `firings`. */
export function playOrder(slide: Slide, firings: readonly Firing[] = []): PlayOrder {
  const all = buildSteps(slide);
  const triggers = new Map(clickTriggers(slide, all).map((trigger) => [trigger.id, trigger]));
  const clicked = new Set([...triggers.values()].flatMap((trigger) => trigger.groups.flat()));
  if (triggers.size === 0) return { past: [], steps: all, clicked };
  const order = all.filter((step) => !clicked.has(step));
  const clicks = new Map<string, number>();
  let past = 0;
  for (const { id, after } of firings) {
    const groups = triggers.get(id)?.groups;
    if (!groups) continue;
    const click = clicks.get(id) ?? 0;
    clicks.set(id, click + 1);
    const played = groups[click % groups.length]!;
    order.splice(past + Math.max(0, after), 0, ...played);
    if (after < 0) past += played.length;
  }
  return { past: order.slice(0, past), steps: order.slice(past), clicked };
}

/** How many of the slide's own steps are among the first `done` of `order`. */
export function ownStepsDone({ steps, clicked }: PlayOrder, done: number): number {
  return steps.slice(0, done).filter((step) => !clicked.has(step)).length;
}

/** The clicks still played after stepping back to `step`. */
export function firingsAt(firings: readonly Firing[], step: number): Firing[] {
  return firings.filter(({ after }) => after < step);
}

/** The clicks of a slide the show has left: all of them count as played when it comes back. */
export function firingsLeft(firings: readonly Firing[]): Firing[] {
  return firings.map(({ id }) => ({ id, after: -1 }));
}
