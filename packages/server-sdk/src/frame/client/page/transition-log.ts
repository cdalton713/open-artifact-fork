/**
 * Which transitions the page has under way. A layout for paper starts transitions of its own, which have to be over at
 * once, while a movement the page began by itself goes on, so that the print shows what the person saw.
 */

import { mentions, shadowRoots } from '../print/boxes.ts';

/** The time of the page's animations, which its transitions are measured in. */
const now = (): number => Number(document.timeline?.currentTime ?? 0);

/** Properties whose change moves something. */
const MOVES = ['transform', 'translate', 'rotate', 'scale', 'zoom', 'height', 'width', 'margin', 'padding', 'inset', 'gap', 'flex', 'grid', 'font', 'spacing', 'aspect', 'column-count', 'indent', 'clamp'];
const SIDES = new Set(['top', 'right', 'bottom', 'left']);
const moves = (property: string): boolean => SIDES.has(property) || MOVES.some((name) => property.includes(name));
const isColor = (property: string): boolean => /color|fill|stroke|shadow/.test(property);

const targetOf = (animation: Animation): Element | null => (animation.effect instanceof KeyframeEffect ? animation.effect.target : null);
const durationOf = (animation: Animation): number => Number(animation.effect?.getComputedTiming().duration);

/** Ending one transition may start another: after this many rounds the rest is left alone. */
const END_ROUNDS = 20;
const SETTLE_ROUNDS = 8;

export class TransitionLog {
  /** When each transition of an element ended; Infinity while it runs. */
  #ended = new WeakMap<EventTarget, Map<string, number>>();
  /** When pictures finished loading, and what fades in because one has. */
  #loaded = new WeakMap<EventTarget, number>();
  #pictureFades = new WeakSet<EventTarget>();
  /** Long movements that were on their way when a pass began. */
  #underWay = new WeakSet<Animation>();
  /** When the layout was last changed by the window or by a print. */
  #laidOut = -Infinity;
  #passStarted = 0;
  #watched: WeakMap<Element, string>;

  /** `watched`: the elements the page waits for to come into view. `isIdle`: the page is not laid out for paper. */
  constructor(watched: WeakMap<Element, string>, isIdle: () => boolean) {
    this.#watched = watched;
    addEventListener('load', ({ target }) => target && this.#loaded.set(target, now()), true);
    const onRun = ({ target, propertyName }: TransitionEvent): void => {
      if (!(target instanceof Element) || !isIdle() || now() - this.#laidOut <= 300) return;
      if (this.#hasJustLoaded(target)) this.#pictureFades.add(target);
      const times = this.#ended.get(target) ?? new Map<string, number>();
      this.#ended.set(target, times.set(propertyName, Infinity));
    };
    const onEnd = ({ target, propertyName }: TransitionEvent): void => {
      const times = target && this.#ended.get(target);
      if (times && times.get(propertyName) === Infinity) times.set(propertyName, now());
    };
    addEventListener('transitionrun', onRun, true);
    addEventListener('transitionend', onEnd, true);
    addEventListener('transitioncancel', onEnd, true);
  }

  /** The layout changes now: a transition that starts with it is no movement of the page's own. */
  noteLayout(): void {
    this.#laidOut = now();
  }

  /** The page is about to be laid out for paper. */
  startPass(): void {
    this.#passStarted = now();
    for (const animation of document.getAnimations?.() ?? []) {
      const isLong = Number(animation.effect?.getComputedTiming().endTime) > 1000;
      if (animation instanceof CSSTransition && isLong && Number(animation.currentTime) > 200) this.#underWay.add(animation);
    }
  }

  /** A long movement of the page itself, which goes on. */
  isSlow(animation: Animation): boolean {
    if (this.#underWay.has(animation)) return true;
    return animation instanceof CSSTransition && !mentions(animation.transitionProperty, 'color', 'fill', 'shadow') && durationOf(animation) > 2000;
  }

  /** Ends the transitions that move or fade something because of the layout, so that the page can be measured. */
  settle(): void {
    for (let round = 0; round < SETTLE_ROUNDS; round++) {
      const running = [document, ...shadowRoots()].flatMap((root) => root.getAnimations?.() ?? []).filter((animation) => animation instanceof CSSTransition);
      const ours = running.filter((animation) => !this.isSlow(animation) && animation.playbackRate !== 0);
      const fading = new Set(ours.filter(({ transitionProperty }) => transitionProperty === 'opacity').map(targetOf));
      const due = ours.filter((transition) => {
        const target = targetOf(transition);
        // What fades in because it came into view is shown at once, whoever scrolled there.
        if (this.#startedByPage(transition)) return target !== null && fading.has(target) && this.#watched.has(target);
        return fading.has(target) || moves(transition.transitionProperty);
      });
      if (due.length === 0) return;
      for (const transition of due) transition.finish();
    }
  }

  /** Ends the page's changes of colour. */
  settleColors(): void {
    for (let round = 0; round < END_ROUNDS; round++) {
      const due = (document.getAnimations?.() ?? []).filter((animation) => animation instanceof CSSTransition && !this.isSlow(animation) && isColor(animation.transitionProperty));
      if (due.length === 0) return;
      for (const animation of due) animation.finish();
    }
  }

  /** Ends the transitions in an element, so that a style just written counts. */
  settleIn(element: Element): void {
    for (const animation of element.getAnimations?.({ subtree: true }) ?? []) if (animation instanceof CSSTransition && !this.isSlow(animation)) animation.finish();
  }

  #startedByPage(transition: CSSTransition): boolean {
    const target = targetOf(transition);
    if (target && this.#pictureFades.has(target)) return false;
    const ended = target ? this.#ended.get(target)?.get(transition.transitionProperty) : undefined;
    if (ended !== undefined && ended > this.#passStarted - 300) return true;
    const { startTime, currentTime } = transition;
    const startsNow = startTime === null || Number(currentTime) < 1 || Math.abs(Number(startTime) - this.#laidOut) < 100;
    return !startsNow && durationOf(transition) > 1000;
  }

  #hasJustLoaded(target: Element): boolean {
    return [target, ...target.querySelectorAll('img')].some((picture) => now() - (this.#loaded.get(picture) ?? -Infinity) < 1000);
  }
}
