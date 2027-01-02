/** The sheets of the print: what starts a new one is moved to its top, and all of them are of one size. */

import { bodyElements, topOf } from './boxes.ts';
import type { Changes } from './undo.ts';

export interface Sheets {
  /** The height of all sheets together. */
  height: number;
  /** The height of one; as much as `height` when everything stands on one piece of paper. */
  sheet: number;
}

export interface SheetLimits {
  /** The longest sheet. */
  longest: number;
  /** The height of a sheet of plain paper. */
  paper: number;
}

/** Where the element would have to move for each pixel of its top margin: less than one in a scaled part. */
function moveTo(element: HTMLElement, top: number, sheet: number, changes: Changes): void {
  const before = { value: element.style.getPropertyValue('margin-top'), priority: element.style.getPropertyPriority('margin-top') };
  changes.add(() => element.style.setProperty('margin-top', before.value, before.priority));
  const topWith = (margin: number): number => {
    element.style.setProperty('margin-top', `${margin}px`);
    return topOf(element);
  };
  // Margins this large do not collapse with those around them.
  const far = topWith(2 * sheet);
  const near = topWith(sheet);
  const perPixel = (far - near) / sheet || 1;
  topWith(sheet + (top - near) / perPixel);
}

/**
 * Cuts the page into sheets as high as the longest part between two of its page breaks. A part longer than the longest
 * sheet makes the whole page one piece, unless there are slides, or lists that have grown: then that part runs on over
 * the next sheets.
 */
export function layOutSheets(changes: Changes, slides: ReadonlySet<HTMLElement>, grownLists: ReadonlySet<HTMLElement>, { longest, paper }: SheetLimits): Sheets {
  const hasList = (part: Element): boolean => [...grownLists].some((list) => part.contains(list));
  const heightOf = (part: Element): number => part.getBoundingClientRect().height;
  for (const slide of slides) {
    const height = heightOf(slide);
    const runsOn = height > longest && hasList(slide);
    if (!runsOn && topOf(slide) + height > longest) changes.force(slide, { 'break-before': 'page' });
  }
  const parts: { start: HTMLElement | null; top: number; length: number }[] = [{ start: null, top: 0, length: 0 }];
  const endPart = (at: number): void => {
    const part = parts.at(-1)!;
    part.length = at - part.top;
  };
  for (const start of bodyElements().slice(1)) {
    if (getComputedStyle(start).breakBefore !== 'page') continue;
    const top = topOf(start);
    if (top <= parts.at(-1)!.top) continue;
    endPart(top);
    parts.push({ start, top, length: 0 });
  }
  const whole = document.documentElement.scrollHeight;
  endPart(whole);
  let sheet = Math.ceil(Math.max(...parts.map(({ length }) => length)));
  if (sheet > longest && (slides.size > 0 || (grownLists.size > 0 && parts.length > 1))) {
    const fitting = parts.map(({ length }) => length).filter((length) => length <= longest);
    const plainSlides = [...slides].filter((slide) => !hasList(slide));
    sheet = Math.ceil(Math.max(...fitting, ...plainSlides.map(heightOf), plainSlides.length === 0 ? paper : 0));
  }
  if (sheet > longest || sheet <= 0) return { height: whole, sheet: whole };
  let count = 0;
  for (const { start, length } of parts) {
    if (start) moveTo(start, count * sheet, sheet, changes);
    count += Math.max(1, Math.ceil(length / sheet));
  }
  return { height: count * sheet, sheet };
}
