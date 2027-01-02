/** Highlighted words: the two highlighter colors, and the color words keep on them. */

import { contrastRatio, toRgba, type Rgba } from './css/color.ts';
import type { Marks } from './model.ts';
import { cleanWordsLook } from './text.ts';

/** The highlighters: a light one for dark words and a dark one for light words. */
export const HIGHLIGHTERS = ['#ffec99', '#6b5900'] as const;

/** Every color the Highlight command has put behind words. */
const COMMAND_COLORS: readonly string[] = [...HIGHLIGHTERS, '#fff3a3'];

/** Below this contrast, words whose highlight is taken off go back to the color of their text. */
const LOST = 2;

/** Whether words stand on a highlight dense enough to be read against it rather than what is behind. */
export function isHighlighted(marks: Marks | undefined): boolean {
  const ground = marks?.look?.background;
  return ground !== undefined && (toRgba(ground)?.a ?? 1) >= 0.5;
}

/** Whether the Highlight command chose what the words stand on, so that it can choose again when their color changes. */
export function hasPickedHighlight(marks: Marks | undefined): boolean {
  return COMMAND_COLORS.includes(marks?.look?.background ?? '');
}

/** The highlighter words in `ink` read better on. */
export function highlighterFor(ink: string): string {
  const color = toRgba(ink);
  const [light, dark] = HIGHLIGHTERS;
  if (!color) return light;
  return contrastRatio(color, toRgba(light)!) >= contrastRatio(color, toRgba(dark)!) ? light : dark;
}

/** Highlights words drawn in `ink`. A highlight they have stays, and so does the color they are drawn in. */
export function withHighlight(marks: Marks | undefined, ink: string): Marks {
  const color = marks?.color ?? ink;
  return { ...marks, color, look: { ...marks?.look, background: marks?.look?.background ?? highlighterFor(color) } };
}

/**
 * Takes the highlight off words in a text of color `ink`. Their own color goes too when it is the text's, or
 * when it was chosen for a background of their own and cannot be seen on `ground`.
 */
export function withoutHighlight(marks: Marks | undefined, ink: string, ground?: Rgba | null): Marks {
  const { color, look, ...rest } = marks ?? {};
  const { background, ...type } = look ?? {};
  const kept = cleanWordsLook(type);
  const own = toRgba(color ?? '');
  const inherited = toRgba(ink);
  const same = own !== null && inherited !== null && own.r === inherited.r && own.g === inherited.g && own.b === inherited.b && own.a === inherited.a;
  const lost = own !== null && Boolean(ground) && !hasPickedHighlight(marks) && contrastRatio(own, ground!) < LOST;
  return { ...rest, ...(color && !same && !lost ? { color } : {}), ...(kept ? { look: kept } : {}) };
}

/** Gives highlighted words the color their text gets, on the highlighter it reads on. A background someone picked, and other words, stay. */
export function highlightInInk<M extends Marks | undefined>(marks: M, ink: string): M | Marks {
  if (!hasPickedHighlight(marks)) return marks;
  return { ...marks, color: ink, look: { ...marks?.look, background: highlighterFor(ink) } };
}

/** Pins the color highlighted words are drawn in, so that a new color of the text around them leaves them legible. */
export function keepHighlightedInk(marks: Marks | undefined, ink: string): Marks | undefined {
  return isHighlighted(marks) && !marks?.color ? { ...marks, color: ink } : marks;
}
