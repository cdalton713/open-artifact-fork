/**
 * Parts that the page's script still has something to do with once they come into view: count a figure up, draw a line,
 * fill a bar. Shown before that they would be wrong or empty on paper.
 */

import { cutsOff, isPlaced, paints } from './boxes.ts';
import { ENTRANCE, isAnimated, isNone } from './show-rules.ts';

/** A figure at its start: `0`, `0.0 %`, `00:00`, `0 of 12`, with a few words around it. */
const START_FIGURE = [/0(?:[.,]0+)?/, /0+(?::0+)+/, /0+\s*(?:\/|of)\s*\d[\d.,]*/].map((figure) => new RegExp(`^\\D{0,40}${figure.source}\\D{0,40}$`, 'i'));

const FILLED = ['img', 'svg', 'canvas', 'video', 'iframe', 'input', 'select', 'textarea', 'button'].join();

const isDecorated = (style: CSSStyleDeclaration): boolean => paints(style) || !isNone(style.boxShadow) || /[1-9]/.test(style.borderWidth);
const isMovedAway = (style: CSSStyleDeclaration): boolean => ENTRANCE.some((name) => name !== 'filter' && !/^(?:none|matrix\(1, 0, 0, 1, 0, 0\)|)$/.test(style.getPropertyValue(name)));
/** A background with no size yet, or one that turns round like a dial. */
const fillsUp = ({ backgroundImage, backgroundSize }: CSSStyleDeclaration): boolean => backgroundImage.includes('conic') || /(?<![\d.])0(?:%|px)/.test(backgroundSize);
/** What is about to change its size has a transition for it. */
const growsSoon = ({ transitionProperty }: CSSStyleDeclaration): boolean => /width|height|flex|inset|left|right|clip/.test(transitionProperty);

/** Moved out of the box around it, which cuts it off, or clipped to nothing. */
function isOutOfItsBox(element: Element, { clipPath, transform }: CSSStyleDeclaration): boolean {
  if (clipPath.startsWith('inset(') && clipPath.includes('100%')) return true;
  const box = element.parentElement;
  if (!box || isNone(transform) || !cutsOff(getComputedStyle(box).overflow)) return false;
  const [own, around] = [element.getBoundingClientRect(), box.getBoundingClientRect()];
  const isBeyond = (rect: DOMRect, other: DOMRect): boolean => rect.left >= other.right - 1 || rect.top >= other.bottom - 1;
  return isBeyond(own, around) || isBeyond(around, own);
}

function isUnfinishedPseudo(element: Element, pseudo: '::before' | '::after', showsOnInteraction: (element: Element) => boolean): boolean {
  const style = getComputedStyle(element, pseudo);
  if (/^(?:none|normal|)$/.test(style.content)) return false;
  if (Number(style.opacity) < 0.03) return !showsOnInteraction(element);
  if (style.content.includes('counter') && [style, getComputedStyle(element)].some(({ counterReset }) => !isNone(counterReset))) return true;
  return isDecorated(style) && ((style.width === '0px') !== (style.height === '0px') || fillsUp(style) || isMovedAway(style));
}

/** `showsOnInteraction`: whether an element's pseudo-element only waits for the pointer. */
export function awaitsScript(element: Element, showsOnInteraction: (element: Element) => boolean): boolean {
  const text = (element.textContent ?? '').trim();
  if (START_FIGURE.some((figure) => figure.test(text))) return true;
  const style = getComputedStyle(element);
  const isMoving = isAnimated(style) || /[1-9]/.test(style.transitionDuration);
  const { width, height } = element.getBoundingClientRect();
  if (element instanceof SVGElement) return isMoving || !isNone(style.strokeDasharray) || (element.matches('rect, circle, ellipse') && (width === 0 || height === 0));
  if (element.localName === 'canvas' || fillsUp(style) || isOutOfItsBox(element, style)) return true;
  if ((element instanceof HTMLProgressElement || element instanceof HTMLMeterElement) && !element.value) return true;
  const { offsetWidth, offsetHeight } = element instanceof HTMLElement ? element : { offsetWidth: 0, offsetHeight: 0 };
  // Scaled to nothing.
  if (!element.matches('br, wbr') && offsetWidth > 0 && offsetHeight > 0 && (width === 0 || height === 0)) return true;
  if (isDecorated(style)) {
    if ((width === 0) !== (height === 0) || growsSoon(style)) return true;
    const isEmpty = text === '' && !element.matches(FILLED) && !element.querySelector(FILLED);
    const isPartOfBar = isPlaced(style) && width < (element.parentElement?.clientWidth ?? 0) * 0.9;
    if (isEmpty && Math.max(offsetWidth, offsetHeight, width, height) > 20 && (isMoving || isPartOfBar || isMovedAway(style))) return true;
  }
  return isUnfinishedPseudo(element, '::before', showsOnInteraction) || isUnfinishedPseudo(element, '::after', showsOnInteraction);
}
