/** The page at rest for paper: its animations stand at their end, and nothing changed for paper starts a transition. */

import { isWebKit, mentions, scrolls } from './boxes.ts';
import { Changes, styleOf, type Step } from './undo.ts';

/** The styles each element is to get. */
export type StylePlan = Map<Element, Record<string, string>>;

export const planStyles = (plan: StylePlan, element: Element, styles: Record<string, string>): void => void plan.set(element, { ...plan.get(element), ...styles });

/** What is in transition on an element itself, not on its `::before` or `::after`: a value for `transition-property`. */
function transitionsOf(element: Element): string {
  const running = element.getAnimations?.().filter((animation) => animation instanceof CSSTransition) ?? [];
  return running.map(({ transitionProperty }) => transitionProperty).join() || 'none';
}

/** Runs `change` while these elements start no transition; the ones that run go on. */
function withoutTransitions(elements: Iterable<Element>, change: () => void): void {
  // All is read before any of it is written, or the browser works out the page's styles again for each element.
  const kept = [...elements].flatMap((element) => {
    const style = styleOf(element);
    // Writing one part of a shorthand that holds a variable would lose the variable.
    return style && !style.transition.includes('var(') ? [{ style, running: transitionsOf(element) }] : [];
  });
  const written = kept.map(({ style, running }): Step => {
    const [value, priority] = [style.getPropertyValue('transition-property'), style.getPropertyPriority('transition-property')];
    style.setProperty('transition-property', running, 'important');
    return () => style.setProperty('transition-property', value, priority);
  });
  change();
  void document.body.offsetHeight;
  for (const putBack of written) putBack();
}

/** Gives the elements their styles at once. What the page writes there in the meantime stays when it is undone. */
export function applyPlan(plan: StylePlan, changes: Changes, afterwards?: (steps: Changes) => void): void {
  const steps = new Changes();
  withoutTransitions(plan.keys(), () => {
    for (const [element, styles] of plan) steps.forceForNow(element, styles);
    afterwards?.(steps);
  });
  changes.add(() => withoutTransitions(plan.keys(), () => steps.undo()));
}

/** Where a CSS animation leaves its element. */
interface End {
  element: Element;
  styles: Record<string, string>;
  isReached: boolean;
}

/** An animation that takes longer than this is not one that brings something into view. */
const LONGEST_ENTRANCE_MS = 5000;
/** An element with less opacity than this can not be seen. */
export const UNSEEN_OPACITY = 0.03;

/** How far it is follows from where the element is scrolled to. */
const isAtScrollPlace = ({ timeline }: Animation): boolean => timeline?.constructor.name === 'ViewTimeline';

const cssName = (name: string): string => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** Changing its height could move more than the element itself. */
const isTall = (element: Element): boolean => element.clientHeight > innerHeight / 4 || [element, ...element.querySelectorAll('*')].some((part) => scrolls(getComputedStyle(part).overflowY));

function endOf(animation: Animation): End | null {
  const { effect, playState } = animation;
  if (!(animation instanceof CSSAnimation) || !(effect instanceof KeyframeEffect) || !effect.target || effect.pseudoElement) return null;
  const { target } = effect;
  const { direction, iterations, endTime } = effect.getComputedTiming();
  const runsOnce = direction === 'normal' && iterations === 1;
  const byScrolling = isAtScrollPlace(animation);
  const isReached = playState === 'finished' && !byScrolling;
  if (!byScrolling) {
    const lasts = Number(endTime);
    if (animation.timeline !== document.timeline || !(lasts > 0 && lasts <= LONGEST_ENTRANCE_MS)) return null;
    if (!isReached && !(playState === 'running' && runsOnce)) return null;
    // Other browsers keep a finished animation where it is while the window changes.
    if (isReached && !isWebKit()) return null;
  }
  const frames = effect.getKeyframes();
  const last = byScrolling ? frames.findLast(({ opacity }) => Number(opacity) > 0.5) : frames.at(-1);
  const opacity = last?.opacity === undefined ? null : Number(last.opacity);
  if (playState === 'running' && (opacity ?? 1) < UNSEEN_OPACITY) return null;
  const now = getComputedStyle(target).opacity;
  const holdsOpacity = !!styleOf(target)?.getPropertyPriority('opacity');
  // Finished, but not filling: the element has gone back to how it was.
  if (isReached && !(holdsOpacity ? (opacity ?? 1) > UNSEEN_OPACITY : opacity === null || opacity === Number(now))) return null;
  const styles: Record<string, string> = {};
  for (const [name, value] of Object.entries(last ?? {})) {
    const property = cssName(name);
    if (property === 'opacity' && holdsOpacity) continue;
    if (/^(?:max-)?height$/.test(property) && isTall(target)) continue;
    // Colours are left to the layout for light paper.
    if (!isReached && isColor(property)) continue;
    if ((runsOnce || byScrolling) && CSS.supports(property, String(value))) styles[property] = String(value);
    else if (property === 'opacity') styles.opacity = now;
  }
  return { element: target, styles, isReached };
}

const isColor = (property: string): boolean => mentions(property, 'color', 'background', 'shadow') || ['fill', 'stroke'].some((name) => property.endsWith(name));

/** In the 3D scene it is part of, the element turns its back. */
function isTurnedAway(element: Element): boolean {
  let turned = new DOMMatrix();
  for (let at: Element | null = element; at; at = at.parentElement) {
    const { display, transform, rotate, scale, transformStyle } = getComputedStyle(at);
    if (display === 'contents') continue;
    if (at !== element && transformStyle !== 'preserve-3d') break;
    if ([rotate, scale].some((value) => value && value !== 'none')) return false;
    if (transform !== 'none') turned = new DOMMatrix(transform).multiply(turned);
  }
  return turned.m33 < 0;
}

/**
 * Puts the page's animations where they are heading, and hides what shows its back: paper has no third dimension.
 * `withBack`: the elements that do not show from behind.
 */
export function settleAnimations(withBack: Element[], changes: Changes): void {
  const ends = (document.getAnimations?.() ?? []).flatMap((animation) => endOf(animation) ?? []);
  const reached = ends.filter(({ isReached }) => isReached).flatMap(({ element, styles }) => Object.keys(styles).map((name) => ({ element, name, value: getComputedStyle(element).getPropertyValue(name) })));
  const plan: StylePlan = new Map();
  for (const { element, styles } of ends) planStyles(plan, element, styles);
  for (const element of withBack) if (isTurnedAway(element)) planStyles(plan, element, { visibility: 'hidden' });
  const NO_MOVE = 'matrix(1, 0, 0, 1, 0, 0)';
  applyPlan(plan, changes, (steps) => {
    // The last frame may not be all that the element had at the end: then what it had is written.
    for (const { element, name, value } of reached) {
      const now = getComputedStyle(element).getPropertyValue(name);
      if (now !== value && !(now === 'none' && value === NO_MOVE)) steps.forceForNow(element, { [name]: value });
    }
  });
}
