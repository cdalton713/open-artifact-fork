/** The parts of a slide that the page shows only in print: steps not come to yet, and notes, which go to the foot of the sheet. */

import { childrenOf, hasText, isPlaced, isSeen, laysOutChildren } from './boxes.ts';
import { isStep, pin, plainBox } from './slide-copy.ts';
import { namesOf, type PrintedPart, type Slideshow } from './slideshow.ts';

const WITH_SIZE = 'img, svg, canvas, video, iframe, object, embed';

const isNotesName = (name: string): boolean => /(?:^|[_-])(?:speaker|notes?|script|handout)/i.test(name);
const areaOf = (element: Element): number => {
  const { width, height } = element.getBoundingClientRect();
  return width * height;
};
const hasPlace = (element: Element): boolean => isPlaced(getComputedStyle(element));

/** One of several of its kind, like the items of a list that come one by one. */
function isOneOfMany(element: HTMLElement): boolean {
  const names = namesOf(element);
  if (element.matches('li, tr, dt, dd') || names.some(isStep)) return true;
  if (names.some((name) => /print/i.test(name))) return false;
  const [firstClass] = element.classList;
  const stepAttributes = element.getAttributeNames().filter(isStep);
  return childrenOf(element.parentElement!).some((other) => other !== element && ((firstClass && other.classList.contains(firstClass)) || stepAttributes.some((name) => other.hasAttribute(name))));
}

interface Part extends PrintedPart {
  element: HTMLElement;
}

/**
 * Gives the copy of a slide what the print styles show and hide. The result: what they bring out beside the slide, like
 * the notes of the speaker.
 */
export function showPrintedParts(slide: HTMLElement, original: HTMLElement, { printed }: Slideshow): HTMLElement[] {
  const originals = original.querySelectorAll('*');
  const parts = [...slide.querySelectorAll<HTMLElement>('*')].flatMap((element, index): Part[] => {
    const part = originals[index] && printed.get(originals[index]);
    return part ? [{ element, ...part }] : [];
  });
  /** Only lies behind the rest of the slide. */
  const isBackdrop = (element: Element): boolean => (hasPlace(element) && areaOf(element) > areaOf(slide) * 0.8) || (!hasText(element) && !element.matches(WITH_SIZE) && !element.querySelector(WITH_SIZE));
  const hidden = parts.filter(({ shows }) => !shows).map(({ element }) => element);
  const [inPlace, beside]: [HTMLElement[], HTMLElement[]] = [[], []];
  for (const { element, shows, styles } of parts) {
    if (!shows || isSeen(element)) continue;
    const written = element.style.cssText;
    const { display, opacity } = getComputedStyle(element);
    const stoodOutside = display === 'none' || hasPlace(element);
    pin(element, { ...styles, transition: 'none' });
    if (opacity === '0' && !isSeen(element)) pin(element, { visibility: 'visible' });
    if (!isSeen(element)) {
      element.style.cssText = written;
      continue;
    }
    const isInRow = element.parentElement === slide || laysOutChildren(getComputedStyle(element.parentElement!));
    // Shown for a neighbour that goes: a picture instead of a film.
    const replaces = [element.previousElementSibling, element.nextElementSibling].some((next) => hidden.some((gone) => next?.contains(gone) && !isBackdrop(gone)));
    const belongs = !hasText(element) || getComputedStyle(element).display.startsWith('inline') || beside.some((other) => other.contains(element)) || (!namesOf(element).some(isNotesName) && (hasPlace(element) || replaces || isOneOfMany(element)));
    (stoodOutside && isInRow && !belongs ? beside : inPlace).push(element);
  }
  // What goes with these parts gets its print styles too; the rest of the slide stays as it is on the screen.
  const shown = [...inPlace, ...beside];
  for (const { element, shows, styles } of parts) {
    if (shown.includes(element)) continue;
    const isNext = inPlace.some(({ parentElement }) => (shows ? parentElement === element.parentElement : !!parentElement?.contains(element)));
    const isInside = shown.some((part) => part.contains(element));
    if ((isNext && (shows || !isBackdrop(element))) || (isInside && !shows)) pin(element, styles);
  }
  return beside;
}

/** Puts these parts at the foot of a sheet, black on white. */
export function placeAtFoot(sheet: HTMLElement, parts: HTMLElement[]): HTMLElement {
  const pictures = parts.flatMap((part) => [...part.querySelectorAll<HTMLElement>(WITH_SIZE)]);
  const sizes = pictures.map((picture) => {
    const { width, height } = getComputedStyle(picture);
    return { width, height };
  });
  pictures.forEach((picture, index) => pin(picture, sizes[index]!));
  const foot = plainBox({ position: 'absolute', inset: 'auto 0 0', padding: '12px 32px', font: '16px/1.4 sans-serif', 'text-align': 'start' });
  foot.append(...parts);
  for (const part of parts) pin(part, { position: 'static', transform: 'none', translate: 'none', margin: '0', width: 'auto', 'max-width': 'none', height: 'auto', 'max-height': 'none', 'font-size': 'inherit' });
  for (const part of foot.querySelectorAll<HTMLElement>('*')) pin(part, { color: '#000', background: 'none' });
  pin(foot, { color: '#000', background: '#fff' });
  sheet.append(foot);
  return foot;
}
