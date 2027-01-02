/**
 * Plays a source slide's motion while presenting (services/motion.ts has
 * the rules): the deck's `@keyframes` and `@property` go into the page, each
 * element's animations (flash-guarded) and `@starting-style` entrance are
 * set on its drawn element as the slide appears, count-ups count, and
 * in-flow fragments wait hidden for their step. An object whose settings ask
 * for a step holds its first frame until then. Back on a slide already
 * played, everything that ends has ended. Nothing plays with reduced motion
 * (steps still come, without moving).
 */

import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import type { Slide, SlideNode } from '@openartifactsai/slides-core';
import { BUILD_MS, buildAnimation } from '../../render/css.ts';
import { keepsOwnLayer, ownMotionSteps, playsOwnMotion, timingOf } from '../../services/builds.ts';
import { countUp } from '../../services/count-player.ts';
import { deckMotionCss, deckMotionRules } from '../../services/deck-motion.ts';
import { elementMotion, type CountUp } from '../../services/motion.ts';
import { playMotion } from '../../services/motion-play.ts';
import { buildSteps, type BuildStep } from '../../services/present.ts';
import { prefersReducedMotion } from './transitions.ts';

const DECK_STYLE_ID = 'open-artifacts-deck-motion';

/** The deck's motion rules, put into `doc` (this page, or a show window). */
function deckMotion(doc: Document): ReturnType<typeof deckMotionRules> {
  let style = doc.getElementById(DECK_STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = doc.createElement('style');
    style.id = DECK_STYLE_ID;
    doc.head.append(style);
  }
  const text = deckMotionCss().join('\n');
  if (style.textContent !== text) style.textContent = text;
  return deckMotionRules();
}

/** The drawn elements of a slide's nodes by origin (0: the slide itself). */
function elementsByOrigin(box: HTMLElement, slide: Slide): Map<number, { element: HTMLElement; node?: SlideNode }> {
  const out = new Map<number, { element: HTMLElement; node?: SlideNode }>();
  const root = box.querySelector<HTMLElement>('[data-open-artifacts-slide]');
  if (root) out.set(0, { element: root });
  const walk = (nodes: readonly SlideNode[], path: number[]): void => {
    nodes.forEach((node, i) => {
      const here = [...path, i];
      if (node.origin !== undefined) {
        const element = box.querySelector<HTMLElement>(`[data-open-artifacts-path="${here.join('.')}"]`);
        if (element) out.set(node.origin, { element, node });
      }
      const children = (node as { children?: unknown }).children;
      if (Array.isArray(children)) walk(children as SlideNode[], here);
    });
  };
  walk(slide.children, []);
  return out;
}

/** What of a slide's motion to play. */
export interface MotionPlay {
  /** The slide's steps so far and to come; one that waits for a click on an element joins them when it is played. */
  steps: readonly BuildStep[];
  /** Steps played so far. */
  done: number;
  /** In-flow fragments not yet stepped to. */
  hidden: ReadonlySet<number>;
  /** This is the slide on screen, not the one leaving. */
  play: boolean;
  /** The show came back to it. */
  seen: boolean;
}

/** One element's own animation, on its way through the slide. */
interface Playing {
  element: HTMLElement;
  animation: string;
  count?: CountUp;
  /** Index of the object among the slide's children. */
  child: number;
  /** A step starts it, not the slide. */
  waits: boolean;
  /** A loop that fades away on a step. */
  leaves: boolean;
  state: 'waiting' | 'played';
  stopCount?: () => void;
}

function startPlaying(item: Playing, how: 'wait' | 'play' | 'end'): void {
  item.stopCount?.();
  playMotion(item.element, item.animation, how);
  item.stopCount = how === 'play' && item.count ? countUp(item.element, item.count) : undefined;
  item.state = how === 'wait' ? 'waiting' : 'played';
}

/** The step (0-based) of the first `done` that last started an object's animation, or -1. */
function startedOn(child: number, steps: readonly BuildStep[], done: number): number {
  return steps.slice(0, done).findLastIndex((step) => step.play?.includes(child));
}

/** Plays `slide`'s motion inside `box` (the shown slide), and keeps its fragments not yet stepped to hidden. */
export function useSlideMotion(box: RefObject<HTMLElement | null>, slide: Slide, { steps, done, hidden, play, seen }: MotionPlay): void {
  const motion = slide.motion;
  const playing = useRef<Playing[]>([]);
  const now = useRef({ steps, done, seen });
  now.current = { steps, done, seen };
  const before = useRef(done);

  // An animated element is a layer of its own for the whole show, so what is stacked in it does not shift as the animation ends.
  useLayoutEffect(() => {
    if (!motion || !box.current) return;
    const isolated: HTMLElement[] = [];
    for (const { element, node } of elementsByOrigin(box.current, slide).values()) {
      if (!node || !keepsOwnLayer(slide, node)) continue;
      element.style.isolation = 'isolate';
      isolated.push(element);
    }
    return () => {
      for (const element of isolated) element.style.isolation = '';
    };
  }, [box, slide, motion]);

  // Animations, entrances and count-ups, once as the slide appears.
  useLayoutEffect(() => {
    const container = box.current;
    if (!play || !motion || !container) return;
    const doc = container.ownerDocument;
    const rules = deckMotion(doc);
    const elements = elementsByOrigin(container, slide);
    let entranceCss = '';
    const prefix = `open-artifacts-start-${Math.random().toString(36).slice(2, 8)}`;
    const origins = new Set([...Object.keys(motion.elements), ...Object.keys(motion.starting)].map(Number));
    const still = prefersReducedMotion();
    const all = buildSteps(slide);
    const items: Playing[] = [];
    for (const origin of origins) {
      const found = elements.get(origin);
      // Builds draw their own animation.
      if (!found || !playsOwnMotion(found.node)) continue;
      const follows = found.node && ownMotionSteps(slide, found.node, all);
      const waits = follows?.starts !== undefined;
      if (still && !waits) continue;
      const options = { timing: found.node && timingOf(found.node), held: waits };
      const { animation, keyframes, count } = elementMotion(motion.elements[origin] ?? {}, motion.starting[origin], rules, `${prefix}-${origin}`, options);
      if (!animation) continue;
      entranceCss += keyframes;
      items.push({ element: found.element, animation, ...(count && { count }), child: found.node ? slide.children.indexOf(found.node) : -1, waits, leaves: follows?.leaves !== undefined, state: 'waiting' });
    }
    let style: HTMLStyleElement | undefined;
    if (entranceCss) {
      style = doc.createElement('style');
      style.textContent = entranceCss;
      doc.head.append(style);
    }
    for (const item of items) {
      const { steps: order, done: played, seen: back } = now.current;
      const over = item.waits ? startedOn(item.child, order, played) >= 0 : back;
      startPlaying(item, over ? 'end' : item.waits ? 'wait' : 'play');
    }
    playing.current = items;
    return () => {
      playing.current = [];
      for (const { element, stopCount } of items) {
        element.style.animation = '';
        stopCount?.();
      }
      style?.remove();
    };
  }, [box, slide, motion, play]);

  // Animations on a step: each starts on it, and waits again when the show steps back.
  useLayoutEffect(() => {
    const forward = done > before.current;
    before.current = done;
    for (const item of playing.current) {
      // The loop goes on while it fades: the list keeps it first.
      if (item.leaves) {
        const left = steps.slice(0, done).some((step) => step.exit.includes(item.child));
        item.element.style.animation = left ? `${item.animation}, ${buildAnimation('out', 'fade')}` : item.animation;
      }
      if (!item.waits) continue;
      const started = startedOn(item.child, steps, done);
      const latest = started >= 0 && started === done - 1;
      // Clicking an element again plays what it started once more.
      if (started >= 0 === (item.state === 'played') && !(forward && latest)) continue;
      startPlaying(item, started < 0 ? 'wait' : latest && !prefersReducedMotion() ? 'play' : 'end');
    }
  }, [steps, done]);

  // In-flow fragments: hidden until their step.
  const hiddenKey = useMemo(() => [...hidden].sort((a, b) => a - b).join(','), [hidden]);
  useLayoutEffect(() => {
    const container = box.current;
    if (!container || !motion?.fragments.length) return;
    const elements = elementsByOrigin(container, slide);
    const fade = prefersReducedMotion() ? '' : `opacity ${BUILD_MS}ms ease`;
    for (const fragment of motion.fragments) {
      const element = elements.get(fragment.origin)?.element;
      if (!element) continue;
      element.style.transition = fade;
      element.style.opacity = hidden.has(fragment.origin) ? '0' : '';
    }
    // `hidden` is read through its key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box, slide, motion, hiddenKey]);
}
