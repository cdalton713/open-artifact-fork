/** Copies of slides on their sheets: how much room each one needs, and what gives it that room. */

import { hasOwnText, isPlaced } from './boxes.ts';
import { pin, plainBox } from './slide-copy.ts';
import { holderOf } from './slideshow.ts';

/** Something moved this far is not in its place for the reader. */
const FAR_MOVE_PX = 100;

/** The part shows whole, whatever is around it, and stands in the slide or reaches out of it. */
function showsInSlide(part: Element, slide: Element, top: number, bottom: number): boolean {
  for (let at: Element | null = part; at && at !== slide; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (Number(style.opacity || 1) <= 0.4 || style.visibility === 'hidden' || style.overflowY !== 'visible') return false;
    const isMoved = isPlaced(style) || (style.transform.startsWith('matrix(') && Math.abs(new DOMMatrix(style.transform).m42) > FAR_MOVE_PX);
    const rect = at.getBoundingClientRect();
    if (isMoved && (rect.top > bottom - 1 || rect.bottom < top + 1)) return false;
  }
  return true;
}

/** Where the slide's own children stand, and the texts that reach out over its top or its bottom. */
function contentRects(slide: HTMLElement, top: number, bottom: number): DOMRect[] {
  return [...slide.querySelectorAll('*')].flatMap((part) => {
    const rect = part.getBoundingClientRect();
    if (rect.height <= 0) return [];
    if (part.parentElement === slide && !isPlaced(getComputedStyle(part))) return [rect];
    const reachesOut = rect.top < top - 1 || rect.bottom > bottom + 1;
    return reachesOut && hasOwnText(part) && !part.closest('[aria-hidden=true]') && showsInSlide(part, slide, top, bottom) ? [rect] : [];
  });
}

/** Makes the slide this high, its padding and border included or not. */
export function setSlideHeight(slide: HTMLElement, height: number): void {
  const set = (value: number): void => pin(slide, { height: `${value}px`, 'min-height': `${value}px`, 'max-height': 'none' });
  set(height);
  set(2 * height - Math.max(height, slide.offsetHeight));
}

/** How much is cut off in those parts of the slide that would get higher with it. */
function cutHeight(slide: HTMLElement): number {
  const cut = [...slide.querySelectorAll<HTMLElement>('*')]
    .map((part) => ({ part, shown: part.clientHeight, whole: part.scrollHeight }))
    .filter(({ part, shown, whole }) => shown > 60 && whole > shown + 8 && getComputedStyle(part).overflowY !== 'visible' && (part.innerText ?? '').trim() !== '');
  if (cut.length === 0) return 0;
  const written = slide.style.cssText;
  setSlideHeight(slide, slide.offsetHeight * 1.5);
  const growing = cut.filter(({ part, shown }) => part.clientHeight > shown + 4);
  slide.style.cssText = written;
  return Math.max(0, ...growing.map(({ shown, whole }) => whole - shown));
}

/** What a slide needs on its sheet. */
export interface SlideRoom {
  /** The height from the top of the sheet to the end of all that is in the slide; null: the slide is not on its sheet. */
  height: number | null;
  /** The width from the sheet's edge to the slide's far side. */
  width: number;
  /** The height that the slide itself has to get for its content; 0: it has it. */
  slideHeight: number;
}

export function measureSlide(slide: HTMLElement, sheet: Element): SlideRoom {
  const [rect, paper] = [slide.getBoundingClientRect(), sheet.getBoundingClientRect()];
  const { visibility, opacity, overflowY, paddingTop, paddingBottom } = getComputedStyle(slide);
  const content = contentRects(slide, rect.top, rect.bottom);
  const scale = rect.width / slide.offsetWidth || 1;
  const above = Math.max(0, rect.top - Math.min(...content.map(({ top }) => top)));
  const below = /auto|scroll/.test(overflowY) ? (slide.scrollHeight - slide.clientHeight) * scale : Math.max(0, ...content.map(({ bottom }) => bottom - rect.bottom));
  // Centred content that stood out above starts below the padding once the slide is high enough.
  const padding = above > 0 ? parseFloat(paddingTop) + parseFloat(paddingBottom) || 0 : 0;
  const more = above + below + (cutHeight(slide) + padding) * scale;
  const isOnSheet = rect.right > paper.left && rect.left < paper.right && rect.top < paper.bottom && rect.bottom > paper.top && rect.width > 0;
  return {
    height: isOnSheet && visibility !== 'hidden' && Number(opacity || 1) > 0.5 ? rect.bottom - Math.min(rect.top, paper.top) + more : null,
    width: Math.max(rect.width, rect.right - paper.left),
    slideHeight: more > 0 ? slide.offsetHeight + more / scale : 0,
  };
}

/** Moves a slide that lies partly beside its sheet onto it. `zoom`: what the copy of the page is scaled by. */
export function moveOntoSheet(slide: HTMLElement, sheet: HTMLElement, zoom: number): void {
  // A box in the sheet with the page's zoom shows how the browser gives places in it.
  const probe = sheet.appendChild(plainBox({ position: 'absolute', top: '0', left: '0', width: '100px', height: '1px', zoom: String(zoom) }));
  const corner = probe.getBoundingClientRect();
  probe.remove();
  const scale = corner.width / 100 / zoom || 1;
  const [rect, paper] = [slide.getBoundingClientRect(), sheet.getBoundingClientRect()];
  /** How far something from `start` on has to move to lie within the paper, or from its edge when it is longer. */
  const missing = (start: number, length: number, edge: number, room: number): number => Math.max(edge, Math.min(start, edge + Math.max(0, room - length))) - start;
  const across = missing(rect.left, rect.width, corner.left, paper.width * scale);
  const down = missing(rect.top, rect.height, corner.top, paper.height * scale);
  if (Math.abs(across) <= 1 && Math.abs(down) <= 1) return;
  const holder = holderOf(slide);
  const holderScale = holder.getBoundingClientRect().width / holder.offsetWidth || 1;
  const { translate } = getComputedStyle(slide);
  const own = translate && translate !== 'none' ? translate.split(' ') : [];
  slide.style.translate = [across, down].map((pixels, axis) => `calc(${own[axis] ?? '0px'} + ${pixels / holderScale}px)`).join(' ');
}
