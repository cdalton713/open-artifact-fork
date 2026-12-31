/**
 * A deck that shows one slide at a time, on paper: over the page, which is hidden, stands one sheet for each slide, with
 * a copy of the whole page as it looks with that slide on show.
 */

import { enlargesZoomedText, isTouchWebKit } from '../page/touch-text.ts';
import { isPlaced, paints, zoomOf } from './boxes.ts';
import { LatePictures } from './late-pictures.ts';
import { onColorScheme } from './light.ts';
import { copyContents, copyOnShow, copyVariables, finishBuilds, followSlide, pin, plainBox, replaceStage, SLOT, writeSlideNumber } from './slide-copy.ts';
import { measureSlide, moveOntoSheet, setSlideHeight, type SlideRoom } from './slide-fit.ts';
import { guardSlides } from './slide-guard.ts';
import { placeAtFoot, showPrintedParts } from './slide-print-parts.ts';
import { holderOf, slidesOnShow, type Slideshow } from './slideshow.ts';
import type { Changes } from './undo.ts';

/** How much longer than its sheet a slide may be before it counts as too long. */
const SPARE_PX = 8;
/** Slides that need more room than this share of their sheet are scaled. */
const FITS = 0.99;

interface SlideSheet {
  sheet: HTMLElement;
  /** What is scaled when the slide is too long: the copy of the page, or a frame around it. */
  frame: HTMLElement;
  page: HTMLElement;
  slide: HTMLElement;
}

/** The page without its scripts and buttons, and with a place for the slide. */
function copyPage(show: Slideshow, sheetHeight: number): { page: HTMLElement; slot: HTMLElement } {
  const { slides, shown } = show;
  const { body } = document;
  for (const slide of slides) slide.setAttribute(SLOT, '');
  const page = body.cloneNode(true) as HTMLElement;
  for (const slide of slides) slide.removeAttribute(SLOT);
  copyContents(page, body);
  page.inert = false;
  for (const part of page.querySelectorAll('script, style, link, template')) part.remove();
  for (const button of page.querySelectorAll<HTMLElement>('button, [role=button], [role=tab], [onclick]')) if (!button.closest(`[${SLOT}]`) && !button.querySelector(`[${SLOT}]`)) pin(button, { visibility: 'hidden' });
  replaceStage(page, shown, sheetHeight);
  const copies = [...page.querySelectorAll<HTMLElement>(`[${SLOT}]`)];
  const slot = copies[slides.indexOf(shown)]!;
  // Slides in the flow push the one on show to its place: empty ones stay for them.
  const holdPlaces = slides.some((slide) => slide !== shown && slide.offsetWidth > 0 && !isPlaced(getComputedStyle(slide)));
  for (const copy of copies) {
    if (copy === slot) continue;
    if (!holdPlaces) copy.remove();
    copy.removeAttribute(SLOT);
    copy.replaceChildren();
    pin(copy, { visibility: 'hidden' });
  }
  return { page, slot };
}

function makeSheets(show: Slideshow, sheetHeight: number, scalesFrame: boolean): SlideSheet[] {
  const { slides, shown } = show;
  let { page, slot } = copyPage(show, sheetHeight);
  return slides.map((original, index) => {
    const slide = copyOnShow(original, show);
    copyContents(slide, original);
    slide.setAttribute(SLOT, '');
    slot.replaceWith(slide);
    slot = slide;
    const copy = page.cloneNode(true) as HTMLElement;
    copyContents(copy, page);
    copyVariables(document.documentElement, copy);
    if (isTouchWebKit()) pin(copy, { '-webkit-text-size-adjust': '100%' });
    const own = copy.querySelector<HTMLElement>(`[${SLOT}]`)!;
    if (original !== shown) {
      writeSlideNumber(copy, index + 1, show);
      followSlide(own, original, shown);
    }
    for (const picture of copy.querySelectorAll('img')) picture.loading = 'eager';
    const sheet = plainBox({ position: 'relative', height: `${sheetHeight}px`, 'max-height': 'none', overflow: 'hidden', contain: 'strict', 'break-after': 'page', 'break-inside': 'avoid' });
    const frame = scalesFrame ? plainBox({ position: 'relative', width: '100%', height: '100%', 'transform-origin': '0 0' }) : sheet;
    if (frame !== sheet) sheet.append(frame);
    frame.append(copy);
    return { sheet, frame, page: copy, slide: own };
  });
}

/** Paints the ground of the page on each whole sheet. */
function paintSheets(sheets: SlideSheet[]): void {
  const { documentElement: root, body } = document;
  const rootStyle = getComputedStyle(root);
  for (const { sheet, page } of sheets) {
    page.style.background = body.style.background;
    for (const name of body.style) if (name.startsWith('background')) page.style.setProperty(name, body.style.getPropertyValue(name));
    sheet.style.background = (paints(rootStyle) ? rootStyle : getComputedStyle(page)).background;
    sheet.style.backgroundAttachment = 'scroll';
    if (!paints(rootStyle)) page.style.background = 'none';
  }
}

/** Scrolls what is around the copied slide as it is on the page, where that brings the slide into view. */
function scrollToSlide(slide: HTMLElement, shown: HTMLElement): void {
  let box: HTMLElement | null = holderOf(slide);
  for (let at = shown.parentElement; at && box && at !== document.documentElement; at = at.parentElement, box = box.parentElement) {
    if (!at.scrollLeft && !at.scrollTop) continue;
    const [rect, around] = [slide.getBoundingClientRect(), box.getBoundingClientRect()];
    box.scrollBy({ left: rect.left - around.left, top: rect.top - around.top, behavior: 'instant' });
  }
}

/** Scales a slide with its page to the sheet, and gives it the height it needs. */
function fitOnSheet({ sheet, frame, page, slide }: SlideSheet, room: SlideRoom, foot: HTMLElement | null, sheetHeight: number, enlargesText: boolean): void {
  const zoom = zoomOf(page);
  const height = foot ? Math.max(room.height!, sheetHeight) + foot.offsetHeight : room.height!;
  const fit = Math.min(sheetHeight / height, innerWidth / room.width);
  const isScaled = fit < FITS;
  const letText: Record<string, string> = enlargesText ? { '-webkit-text-size-adjust': 'auto' } : {};
  const ownZoom = isScaled && frame === sheet ? zoom * fit : zoom;
  if (isScaled) {
    if (frame !== sheet) pin(frame, { width: `${100 / fit}%`, height: `${100 / fit}%`, transform: `scale(${fit})` });
    pin(page, { zoom: String(ownZoom), transition: 'none', ...letText });
    if (foot) {
      // The page ends where the notes begin.
      pin(page, { position: 'relative', contain: 'layout', height: `${sheetHeight / zoom}px`, 'min-height': '0', 'max-height': 'none' });
      pin(foot, { zoom: String(frame === sheet ? fit : 1), ...letText });
    }
  }
  if (isScaled || room.slideHeight > 0) for (let at = slide.parentElement; at; at = at === page ? null : at.parentElement) at.style?.setProperty('overflow', 'visible');
  if (room.slideHeight > 0) setSlideHeight(slide, room.slideHeight);
  moveOntoSheet(slide, sheet, ownZoom);
}

/**
 * Lays the deck out on sheets of this height. Slides that need more are scaled to it when `mustFit`. The result: the
 * height that the longest slide needs, or 0 when a slide can not be shown this way.
 */
export function layOutSlideSheets(show: Slideshow, sheetHeight: number, mustFit: boolean, changes: Changes): number {
  const { documentElement: root, body } = document;
  if (zoomOf(root) !== 1) return 0;
  const { slides } = show;
  const onShow = slidesOnShow(slides);
  const now: Slideshow = onShow.length === 1 ? { ...show, shown: onShow[0]! } : show;
  const wereLaidOut = new Set(slides.filter((slide) => slide.getClientRects().length > 0));
  // The frame's own scale leaves the size of the text to nobody: a zoom would have it enlarged.
  const sheets = makeSheets(now, sheetHeight, enlargesZoomedText('auto'));
  const pictures = new LatePictures(changes);
  const stack = plainBox({ width: '100vw' });
  stack.append(...sheets.map(({ sheet }) => sheet));
  const written = body.getAttribute('style');
  changes.add(() => {
    stack.remove();
    if (written === null) body.removeAttribute('style');
    else body.setAttribute('style', written);
  });
  pin(body, { position: 'absolute', inset: '0 0 auto', height: `${sheetHeight}px`, 'clip-path': 'inset(50%)', visibility: 'hidden' });
  body.before(stack);
  onColorScheme(changes, () => paintSheets(sheets));
  for (const animation of stack.getAnimations?.({ subtree: true }) ?? []) {
    try {
      animation.finish();
    } catch {
      // one that never ends goes on
    }
  }
  const measured = sheets.map((each, index) => {
    const { slide, frame, sheet } = each;
    const original = slides[index]!;
    scrollToSlide(slide, now.shown);
    if (original !== now.shown) finishBuilds(slide);
    const placePictures = pictures.watch(slide, original, show);
    const beside = showPrintedParts(slide, original, show);
    placePictures(beside);
    const foot = beside.length > 0 ? placeAtFoot(frame, beside) : null;
    // The page's rules for other media and widths no longer change how it shows.
    const { display, visibility, opacity } = getComputedStyle(slide);
    pin(slide, { display, visibility, opacity, transition: 'none' });
    return { each, foot, room: measureSlide(slide, sheet) };
  });
  const heights = measured.map(({ room }) => room.height);
  if (heights.includes(null)) return 0;
  const longest = Math.max(...heights.map((height) => height ?? 0));
  if (mustFit || longest <= sheetHeight + SPARE_PX) {
    const enlargesText = enlargesZoomedText();
    for (const { each, foot, room } of measured) fitOnSheet(each, room, foot, sheetHeight, enlargesText);
  }
  const isNew = new Set(sheets.filter((_, index) => !wereLaidOut.has(slides[index]!)).map(({ slide }) => slide));
  changes.add(guardSlides(sheets.map(({ slide }) => slide), (slide) => isNew.has(slide)));
  return Math.ceil(longest);
}
