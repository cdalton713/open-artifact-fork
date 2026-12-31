/** Decks that show one slide at a time: printed as they are, only the slide on show would be on paper. */

import { bodyElements, childrenOf, isSeen, scrolls, zoomOf } from './boxes.ts';
import { pageRules, inPixels, readRules, type Reading } from './rules.ts';
import { Changes, styleOf } from './undo.ts';

/** How the page's print styles leave a part of a slide that they show or hide. */
export interface PrintedPart {
  shows: boolean;
  styles: Record<string, string>;
}

export interface Slideshow {
  slides: HTMLElement[];
  /** The slide on show. */
  shown: HTMLElement;
  printed: Map<Element, PrintedPart>;
}

/** The names an element goes by: its classes and its id. */
export const namesOf = (element: Element): string[] => [...element.classList, element.id].filter(Boolean);

/** `slide`, `slide-3`, `title_slide`. */
const isSlideName = (name: string): boolean => /^(?:[\w-]*[-_])?slide(?:[-_]?\d+)?$/i.test(name);
/** `next-slide` names a button, or the state of a slide. */
const isNeighbourName = (name: string): boolean => /(?:prev|previous|next|current)[-_]slide/i.test(name);
const isDeckName = (name: string): boolean => /(?:^|[_-])(?:deck|slides|slideshow|presentation|stage)(?![a-z])/i.test(name);

/** A deck in an element of its own, which scales the slide on show by itself. */
const STAGE = 'deck-stage';
export const isOnStage = (slide: Element): boolean => slide.parentElement?.localName === STAGE;
/** What a slide stands in on the page; a stage is not counted. */
export const holderOf = (slide: HTMLElement): HTMLElement => (isOnStage(slide) ? slide.parentElement! : slide).parentElement!;

function slidesIn(deck: Element): HTMLElement[] {
  const children = childrenOf(deck).filter((child) => child instanceof HTMLElement);
  if (deck.localName === STAGE) return children.filter((child) => !child.matches('style, script, template, [data-deck-skip], [hidden], [slot]'));
  const slides = children.filter((child) => {
    if (child.matches('button, a')) return false;
    const names = namesOf(child);
    return (child.matches('[data-slide]') || names.some(isSlideName)) && (child.classList.contains('slide') || !names.some(isNeighbourName));
  });
  return slides.length < 2 && namesOf(deck).some(isDeckName) ? children.filter((child) => child.matches('section, article')) : slides;
}

/** The share of the window's width in which a slide shows; 0 when it can not be seen. */
export function shownShare(slide: Element): number {
  const { top, right, bottom, left } = slide.getBoundingClientRect();
  const { visibility, opacity } = getComputedStyle(slide);
  if (visibility === 'hidden' || Number(opacity || 1) < 0.5 || Math.min(bottom, innerHeight) <= Math.max(top, 0)) return 0;
  return Math.max(0, Math.min(right, innerWidth) - Math.max(left, 0)) / innerWidth;
}

export const slidesOnShow = (slides: HTMLElement[]): HTMLElement[] => slides.filter((slide) => shownShare(slide) > 0.05);

function isInLongScroller(element: Element): boolean {
  for (let at: Element | null = element; at; at = at.parentElement) if (scrolls(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight * 1.25) return true;
  return false;
}

/** With more letters than this beside its slides, a page is not only a deck. */
const MOST_TEXT_BESIDE = 600;

export function findSlideshow(): Slideshow | null {
  const { documentElement: root, body } = document;
  if (!body || zoomOf(root) !== 1 || root.scrollHeight > innerHeight * 1.25) return null;
  for (const deck of bodyElements()) {
    const slides = slidesIn(deck);
    const [shown, ...others] = slides.length > 1 ? slidesOnShow(slides) : [];
    if (!shown || others.length > 0 || shownShare(shown) <= 0.5) continue;
    if (shown.offsetHeight < shown.offsetWidth / 4 || isInLongScroller(deck)) return null;
    const letters = slides.filter((slide) => slide.getClientRects().length > 0).reduce((sum, slide) => sum + slide.innerText.length, 0);
    return body.innerText.length - letters < MOST_TEXT_BESIDE ? { slides, shown, printed: new Map() } : null;
  }
  return null;
}

const PLACING = new Set(['display', 'opacity', 'visibility', 'position', 'top', 'right', 'bottom', 'left', 'transform', 'translate']);

/** The rules for print that show, hide or place something. */
interface PlacingRule {
  selector: string;
  styles: Record<string, string>;
}

function readPlacingRules(reading: Reading): PlacingRule[] {
  const rules: PlacingRule[] = [];
  for (const { rule, onlyPrint } of pageRules()) {
    const style = onlyPrint && rule instanceof CSSStyleRule ? styleOf(rule) : null;
    const names = Array.from(style ?? []).filter((name) => PLACING.has(name));
    if (!style || names.length === 0 || !(rule instanceof CSSStyleRule)) continue;
    rules.push({ selector: rule.selectorText, styles: Object.fromEntries(names.map((name) => [name, inPixels(style.getPropertyValue(name), reading)])) });
  }
  return rules;
}

/** What the page's print styles say about an element, as far as it is said to it and not to what is around it. */
const saidAbout = (element: Element, rules: PlacingRule[]): Record<string, string> => Object.assign({}, ...rules.filter(({ selector }) => element.matches(selector)).map(({ styles }) => styles));

/** How the print styles, which hold now, leave a part of a slide; null when they neither show nor hide it. */
function readPrintedPart(part: Element, rules: PlacingRule[], isSlideSeen: boolean): PrintedPart | null {
  const said = saidAbout(part, rules);
  if (!said.display && !said.opacity && !said.visibility) return null;
  const { display, opacity, position, visibility, transform } = getComputedStyle(part);
  // In a slide that is not on show, `hidden` may only be the slide's.
  const isOwnVisibility = isSlideSeen || visibility !== 'hidden' || said.visibility === 'hidden';
  const ownVisibility = isOwnVisibility ? visibility : said.visibility === 'visible' ? 'visible' : '';
  const shows = display !== 'none' && ownVisibility !== 'hidden' && opacity !== '0';
  const isHidden = (said.display === 'none' && display === 'none') || (said.opacity === '0' && opacity === '0') || (said.visibility === 'hidden' && isSlideSeen && ownVisibility === 'hidden');
  if (!shows && !isHidden) return null;
  const { transform: move, ...rest } = said;
  // The element is still moved by something that says more.
  const styles = { ...rest, ...(move && !(move === 'none' && transform !== 'none') && { transform: move }), display, opacity, position };
  return { shows, styles: ownVisibility ? { ...styles, visibility: ownVisibility } : styles };
}

/** With more letters than this brought out beside the slides, the print styles make a document of the page. */
const MOST_PRINTED_BESIDE = 200;

/** The page's own styles give the slide a sheet, or make it as large as one. */
function hasOwnSheet(slide: HTMLElement): boolean {
  const { breakBefore, breakAfter } = getComputedStyle(slide);
  return breakBefore === 'page' || breakAfter === 'page' || (slide.offsetWidth > innerWidth / 2 && slide.offsetHeight > slide.offsetWidth / 2);
}

/**
 * The deck of a page that shows one slide at a time. Null also when the page's print styles make a document of it, or do
 * away with the deck without giving most slides a sheet: then it is printed as they say. `isSlow`: a movement that goes on.
 */
export function chooseSlideshow(reading: Reading, isSlow: (animation: Animation) => boolean): Slideshow | null {
  const show = findSlideshow();
  if (!show) return null;
  const { slides, printed } = show;
  const areApart = (): boolean => new Set(slides.map((slide) => slide.getBoundingClientRect().top)).size === slides.length;
  const wereApart = areApart();
  const hiddenBeside = [...document.body.querySelectorAll<HTMLElement>('*')].filter((element) => !isSeen(element) && !slides.some((slide) => slide.contains(element)));
  const trial = new Changes();
  let isDocument = false;
  try {
    const rules = readPlacingRules(reading);
    for (const animation of document.getAnimations?.() ?? []) {
      const target = isSlow(animation) && animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
      if (target) trial.force(target, { 'transition-property': getComputedStyle(target).transitionProperty });
    }
    trial.sheet('*{transition:none!important}');
    trial.add(() => void document.body.offsetHeight);
    readRules(document, reading, trial);
    for (const slide of slides) {
      const isSlideSeen = isSeen(slide);
      for (const part of slide.querySelectorAll('*')) {
        const state = readPrintedPart(part, rules, isSlideSeen);
        if (state) printed.set(part, state);
      }
    }
    const hidden = new Set(hiddenBeside);
    const broughtOut = hiddenBeside.filter((element) => isSeen(element) && !hidden.has(element.parentElement!) && rules.some(({ selector }) => element.matches(selector)));
    const letters = broughtOut.reduce((sum, element) => sum + (element.innerText ?? '').length, 0);
    isDocument = (letters > MOST_PRINTED_BESIDE && areApart() && !wereApart) || (!findSlideshow() && slides.filter(hasOwnSheet).length <= slides.length / 2);
  } catch {
    // a selector or a style that only another browser knows: the deck is one all the same
  } finally {
    trial.undo();
  }
  return isDocument ? null : show;
}
