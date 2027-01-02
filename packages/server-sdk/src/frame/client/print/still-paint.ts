/** Another paint for an element while the page is on paper, also for its `::before` and `::after`. */

import { styleOf, type Changes } from './undo.ts';

/** Properties of an element with their values. */
export type Paint = Record<string, string>;

/** `background-image` to `backgroundImage`, as a keyframe names it. */
const keyframeName = (property: string): string => property.replace(/^-/, '').replace(/-(\w)/g, (_all, letter: string) => letter.toUpperCase());

/**
 * Paints an element through an animation that stands still: it reaches pseudo-elements, and leaves the element's own
 * styles alone. An important style of the page wins over it; a background picture is written over that one too.
 */
export function paintStill(element: Element, paint: Paint, changes: Changes, pseudoElement?: string): void {
  const pictureBefore = getComputedStyle(element).backgroundImage;
  const frame = Object.fromEntries(Object.entries(paint).map(([property, value]) => [keyframeName(property), value]));
  const animation = element.animate([frame, frame], { duration: 1, fill: 'both', ...(pseudoElement && { pseudoElement }) });
  changes.add(() => animation.cancel());
  const picture = paint['background-image'];
  const style = styleOf(element);
  if (!picture || pseudoElement || !style || getComputedStyle(element).backgroundImage !== pictureBefore) return;
  // One set by a shorthand with a variable can not be read, and so not be written back.
  if (Array.from(style).includes('background-image') && !style.getPropertyValue('background-image')) return;
  changes.forceForNow(element, { 'background-image': picture });
}
