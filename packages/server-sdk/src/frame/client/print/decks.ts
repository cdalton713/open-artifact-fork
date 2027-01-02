/** Decks whose slides scroll and snap into place: on paper every slide starts a sheet. */

import { ancestors, bodyElements, childrenOf, isPlaced, laysOutChildren, mentions, paints, PICTURES, scrolls } from './boxes.ts';
import { onColorScheme } from './light.ts';
import { hasSizeOfItsOwn } from './scrollers.ts';
import type { Changes } from './undo.ts';

/** The least part of the deck's width or height that a slide fills. */
const SLIDE_SHARE = 0.75;

type Direction = 'across' | 'down';

/** Whether the page is about this box: it fills the page, or holds nearly all of its words. */
function isMainPart(box: HTMLElement, pageText: number): boolean {
  const root = document.documentElement;
  if (box.clientWidth < root.clientWidth * SLIDE_SHARE) return false;
  const longest = Math.max(...[root, ...ancestors(box)].map((at) => at.scrollHeight));
  const own = box.innerText.length;
  return box.clientHeight >= longest * SLIDE_SHARE || own * 2 >= pageText || pageText - own < 200;
}

/** The slides of a box that is a deck: it snaps to its children, each of which fills it, in one row or one column. */
export function snappingSlides(box: HTMLElement, windowHeight: number, pageText: number): HTMLElement[] {
  if (box.childElementCount < 2) return [];
  const { overflowX, overflowY, scrollSnapType } = getComputedStyle(box);
  if (!scrollSnapType || scrollSnapType === 'none') return [];
  const directions: Direction[] = [];
  if (scrolls(overflowX) && box.scrollWidth > box.clientWidth) directions.push('across');
  if (scrolls(overflowY) && box.scrollHeight > box.clientHeight) directions.push('down');
  if (directions.length === 0 || box.clientHeight < Math.min(windowHeight, box.clientWidth) / 2) return [];
  if (box.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) === false) return [];
  const slides = childrenOf(box).filter((child) => child instanceof HTMLElement && child.offsetWidth > 0 && !isPlaced(getComputedStyle(child)));
  const [first] = slides;
  if (!first || slides.length < 2) return [];
  const fills: Record<Direction, (slide: HTMLElement) => boolean> = {
    across: (slide) => slide.offsetWidth >= box.clientWidth * SLIDE_SHARE && Math.abs(slide.offsetTop - first.offsetTop) <= 1,
    down: (slide) => slide.offsetHeight >= box.clientHeight * SLIDE_SHARE && Math.abs(slide.offsetLeft - first.offsetLeft) <= 1,
  };
  return directions.some((direction) => slides.every(fills[direction])) && isMainPart(box, pageText) ? slides : [];
}

/**
 * How a deck gets the room for all its slides. `grown`: everything around it grows along. `pinned`: it, or something
 * around it, is out of the flow or has a size of its own; the boxes keep their heights and the slides run on below them.
 */
type Room = 'grown' | 'pinned';

export function roomFor(deck: Element): Room | null {
  const styles = [deck, ...ancestors(deck)].map((element) => getComputedStyle(element));
  if (styles.some(({ contain }) => /paint|strict|content/.test(contain))) return null;
  if (!styles.some((style) => isPlaced(style) || hasSizeOfItsOwn(style))) return 'grown';
  // What stands below a pinned deck would be under its slides.
  const end = deck.getBoundingClientRect().bottom + 1;
  const isBelow = (element: Element): boolean => !deck.contains(element) && !element.contains(deck) && element.getClientRects().length > 0 && element.getBoundingClientRect().bottom > end;
  return [...document.body.querySelectorAll('*')].some(isBelow) ? null : 'pinned';
}

const reachesOut = ({ minWidth, overflowX }: CSSStyleDeclaration): Record<string, string> => ({
  'overflow-x': 'visible',
  'overflow-y': 'visible',
  // A flex item that scrolled could be narrower than its content.
  ...(minWidth === 'auto' && overflowX !== 'visible' && { 'min-width': '0px' }),
});

/** Centred content that is longer than its box would begin above it. */
const keptInside = (alignment: string): string => {
  const [word] = /(?:center|end|flex-end|self-end)$/.exec(alignment) ?? [];
  return word && !alignment.startsWith('safe') ? `safe ${word}` : alignment;
};

const byContent = (tracks: string): string => tracks.replace(/\S+px(?!\S)/g, 'auto');

function openPinned(deck: HTMLElement, changes: Changes, windowHeight: number): void {
  const chain = [deck, ...ancestors(deck)].map((element) => {
    const style = getComputedStyle(element);
    return { element, height: style.height, isFixed: style.position === 'fixed', cuts: style.overflowY !== 'visible', open: reachesOut(style) };
  });
  for (const { element, height, isFixed, cuts, open } of chain) {
    if (isFixed) changes.force(element, { position: 'absolute' });
    if (element === deck || isFixed || cuts) changes.force(element, { ...open, height, 'min-height': '0px', 'flex-basis': 'auto' });
  }
  const isStatic = /^(?:static)?$/.test(getComputedStyle(document.body).position);
  changes.force(document.body, { ...(isStatic && { position: 'relative' }), 'min-height': `${windowHeight}px` });
}

/** The slides as rows of a grid, each as high as what is on it and in the middle of the sheet when it is narrower. */
const ONE_BELOW_THE_OTHER = {
  'grid-auto-flow': 'row',
  'grid-template': 'none / 100%',
  'justify-items': 'safe center',
  'align-items': 'stretch',
  'align-content': 'start',
  'grid-auto-rows': 'auto',
  'row-gap': '0px',
  display: 'grid',
};

function openGrown(deck: HTMLElement, changes: Changes): void {
  const chain = [deck, ...ancestors(deck)];
  const plans = chain.map((element) => {
    const style = getComputedStyle(element);
    const plan: Record<string, string> = { ...reachesOut(style), height: 'auto', 'max-height': 'none', 'aspect-ratio': 'auto' };
    if (element === deck) plan.width = style.width;
    const around = element === document.body ? null : getComputedStyle(element.parentElement!);
    if (around && laysOutChildren(around)) {
      if (around.display.includes('flex') && around.flexDirection.includes('column')) Object.assign(plan, { 'flex-basis': 'auto', 'flex-shrink': '0' });
      else {
        const alignment = mentions(style.alignSelf, 'auto', 'normal', 'stretch') ? around.alignItems : style.alignSelf;
        plan['align-self'] = /center|end/.test(alignment) ? keptInside(alignment) : 'start';
      }
    }
    if (element !== deck) {
      Object.assign(plan, { 'justify-content': keptInside(style.justifyContent), 'align-content': keptInside(style.alignContent) });
      const isRow = style.display.includes('flex') && !style.flexDirection.includes('column');
      if (style.display.includes('grid')) Object.assign(plan, { 'grid-template-rows': byContent(style.gridTemplateRows), 'grid-auto-rows': byContent(style.gridAutoRows) });
      if ((isRow || style.display.includes('grid')) && /center|end/.test(style.alignItems)) plan['align-items'] = 'start';
    }
    return { element, plan };
  });
  for (const { element, plan } of plans) changes.force(element, plan);
}

const BACKGROUND = ['color', 'image', 'size', 'repeat', 'position-x', 'position-y'].map((part) => `background-${part}`);

/** Slides below a pinned deck have left its background: one that paints none of its own takes it along. */
function takeGroundAlong(deck: HTMLElement, slides: HTMLElement[], changes: Changes): void {
  const ground = [deck, ...ancestors(deck)].map((element) => getComputedStyle(element)).find(paints);
  if (!ground) return;
  for (const slide of slides) {
    if (paints(getComputedStyle(slide))) continue;
    onColorScheme(changes, () => changes.force(slide, Object.fromEntries(BACKGROUND.map((name) => [name, ground.getPropertyValue(name)]))));
  }
}

/** Lays the slides of every deck out below one another, each at least as large as it was. `slides` collects them. */
export function layOutDecks(changes: Changes, windowHeight: number, pageText: number, slides: Set<HTMLElement>): void {
  for (const deck of bodyElements()) {
    const own = snappingSlides(deck, windowHeight, pageText);
    const room = own.length > 0 ? roomFor(deck) : null;
    if (!room) continue;
    const sizes = own.map((slide) => {
      const { width, height } = getComputedStyle(slide);
      return { width, height };
    });
    const pictures = [...deck.querySelectorAll(PICTURES)].map((picture) => ({ picture, height: picture.clientHeight }));
    if (room === 'pinned') openPinned(deck, changes, windowHeight);
    else openGrown(deck, changes);
    changes.force(deck, ONE_BELOW_THE_OTHER);
    // A picture as high as its slide would grow with it for ever.
    for (const { picture, height } of pictures) if (height > 0) changes.force(picture, { 'max-height': `${height}px` });
    own.forEach((slide, index) => {
      slides.add(slide);
      const { width, height } = sizes[index]!;
      changes.force(slide, { width, height: 'auto', 'min-height': height, 'transition-property': 'none', ...(index > 0 && { 'break-before': 'page' }) });
    });
    if (room === 'pinned') takeGroundAlong(deck, own, changes);
  }
}
