/** Keeps the copies of slides as they are, while the page's own script goes on changing slides by itself. */

import type { Step } from './undo.ts';

/** A script that answers every change at once is held off this many times in one go, and not for ever. */
const MOST_ANSWERS = 100;

/** Styles that a script gives its slide by the size of the window. */
const SIZES = ['height', 'width', 'padding', 'margin', 'inset', 'top', 'bottom', 'left', 'right', 'font-size', 'gap', 'transform', 'translate', 'scale', 'zoom'];
const isSize = (name: string): boolean => SIZES.some((size) => name.includes(size));

const styleFrom = (text: string): CSSStyleDeclaration => {
  const { style } = document.createElement('i');
  style.cssText = text;
  return style;
};

/** A part of a slide as it was laid out for the sheet. */
interface PartBefore {
  style: string;
  wasOnPage: boolean;
  isOnPage: () => boolean;
  /** The slide had no place on the page before it was copied: its script sizes it wholly by the window. */
  isNew: boolean;
}

/** Takes back what the script wrote for a window as high as the paper: sizes that changed as much as the window did. */
function takeBackSizes(part: HTMLElement, { style: text, wasOnPage, isOnPage, isNew }: PartBefore, ratio: number): void {
  const before = styleFrom(text);
  const isLost = wasOnPage && !isOnPage();
  for (const name of new Set([...part.style, ...before])) {
    if (!isSize(name)) continue;
    const [now, was] = [part.style.getPropertyValue(name), before.getPropertyValue(name)];
    if (now === was) continue;
    const change = parseFloat(now) / parseFloat(was);
    const followsWindow = isNew ? Math.abs(change / ratio - 1) < 0.02 : Number.isFinite(change) && change - 1 > (ratio - 1) / 2;
    if (isLost || followsWindow) part.style.setProperty(name, was, before.getPropertyPriority(name));
  }
}

/** `slides`: the copies. `isNew`: whether a slide was not laid out on the page itself. The result ends it. */
export function guardSlides(slides: HTMLElement[], isNew: (slide: HTMLElement) => boolean): Step {
  const windowHeight = innerHeight;
  const around = new Set<Element>();
  const parts = new Map<Element, PartBefore>();
  for (const slide of slides) {
    let page: HTMLElement = slide;
    while (page.tagName !== 'BODY' && page.parentElement) {
      around.add(page);
      page = page.parentElement;
    }
    const paper = page.parentElement ?? page;
    for (const part of slide.querySelectorAll<HTMLElement>('*')) {
      const isOnPage = (): boolean => {
        const { width, height, bottom } = part.getBoundingClientRect();
        return width > 0 && height > 0 && bottom <= paper.getBoundingClientRect().bottom + 8;
      };
      parts.set(part, { style: part.getAttribute('style') ?? '', wasOnPage: isOnPage(), isOnPage, isNew: isNew(slide) });
    }
  }
  let answers = 0;
  const observer = new MutationObserver((records) => {
    // On paper the browser itself has resized the page: nothing is changed any more.
    if (matchMedia('print').matches) return;
    if (answers === 0) setTimeout(() => (answers = 0));
    if (++answers > MOST_ANSWERS) return;
    for (const { target, attributeName, oldValue } of records.reverse()) {
      if (!(target instanceof HTMLElement) || !attributeName) continue;
      if (around.has(target)) {
        if (oldValue === null) target.removeAttribute(attributeName);
        else target.setAttribute(attributeName, oldValue);
      } else if (attributeName === 'style' && innerHeight !== windowHeight) {
        const before = parts.get(target);
        if (before) takeBackSizes(target, before, innerHeight / windowHeight);
      }
    }
    observer.takeRecords();
  });
  for (const element of around) observer.observe(element, { attributeFilter: ['class', 'style'], attributeOldValue: true, subtree: slides.some((slide) => slide === element) });
  return () => observer.disconnect();
}
