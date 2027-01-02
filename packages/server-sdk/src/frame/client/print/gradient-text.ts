/** Letters filled with a gradient, which Safari prints as a block of colour: on paper they get one colour. */

import type { TransitionLog } from '../page/transition-log.ts';
import { isSeen, PICTURES } from './boxes.ts';
import { contrast, gradientColors, isFaint } from './colors.ts';
import { paintStill } from './still-paint.ts';
import type { Changes } from './undo.ts';

export const PSEUDO = ['::before', '::after'] as const;
const CLEAR = 'rgba(0, 0, 0, 0)';
/** The least contrast at which large text can be read. */
const READABLE = 3;

/** The background shows only through the letters. */
export const fillsLetters = ({ backgroundClip, backgroundImage }: CSSStyleDeclaration): boolean => backgroundClip.includes('text') && backgroundImage.includes('gradient(');

/** Two colours of the gradient meet at an edge: the stop after is at the same place, or before it. */
function hasEdges(gradient: string): boolean {
  const places = [...gradient.matchAll(/\)((?: -?[\d.]+(?:%|px)){1,2})/g)].flatMap(([, stops]) => stops!.trim().split(' '));
  return places.some((place, index) => {
    if (index === 0) return false;
    const [at, before] = [parseFloat(place), places[index - 1]!];
    return at <= 0 || (place.endsWith('%') === before.endsWith('%') && at <= parseFloat(before));
  });
}

/** The gradient draws stripes or dots. `size`: its `background-size`; a small one is repeated over the box. */
export function isPattern(image: string, size = 'auto'): boolean {
  const fillsBox = (part: string): boolean => part === '' || part === 'auto' || part === 'cover' || (part.endsWith('%') && parseFloat(part) >= 100);
  return image.split('gradient(').some(hasEdges) || !size.split(/[ ,]+/).every(fillsBox);
}

/** The colours that can stand for a gradient that fills letters. None: the letters are drawn as they are. */
export function letterColors(style: CSSStyleDeclaration): string[] {
  const { backgroundClip, backgroundImage, backgroundSize } = style;
  const fillsOnlyLetters = fillsLetters(style) && backgroundClip.split(', ').every((clip) => clip === 'text');
  if (!fillsOnlyLetters || backgroundImage.includes('calc(') || isPattern(backgroundImage, backgroundSize)) return [];
  return gradientColors(backgroundImage).filter((color) => !isFaint(color));
}

function hasPaintedPseudo(element: Element): boolean {
  return PSEUDO.some((pseudo) => {
    const style = getComputedStyle(element, pseudo);
    return /^["']/.test(style.content) && !fillsLetters(style) && (style.backgroundImage !== 'none' || !isFaint(style.backgroundColor));
  });
}

/** The colour the element stands on; null when that is a picture, or a gradient whose colours are far apart. */
function groundUnder(element: Element): string | null {
  for (let at: Element | null = element; at; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (fillsLetters(style)) continue;
    if (style.backgroundImage.includes('url(') || hasPaintedPseudo(at)) return null;
    const colors = gradientColors(style.backgroundImage);
    const isEven = colors.every((color) => !isFaint(color) && contrast(color, colors[0]!) < READABLE) && /^(?:auto(?: auto)?|cover|100% 100%|)$/.test(style.backgroundSize);
    if (!isEven && colors.some((color) => !isFaint(color))) return null;
    const ground = [...colors, style.backgroundColor].find((color) => !isFaint(color));
    if (ground) return ground;
  }
  return '#fff';
}

/** Something else is painted at the middle of the element, neither around it nor in it. */
function liesOnSomething(element: Element): boolean {
  const { left, top, width, height } = element.getBoundingClientRect();
  const [x, y] = [left + width / 2, top + height / 2];
  return [...document.querySelectorAll('body *')].some((other) => {
    const rect = other.getBoundingClientRect();
    if (rect.left > x || rect.right < x || rect.top > y || rect.bottom < y || other.contains(element) || element.contains(other) || !isSeen(other)) return false;
    const { backgroundColor, backgroundImage } = getComputedStyle(other);
    return other.matches(PICTURES) || backgroundImage !== 'none' || !isFaint(backgroundColor);
  });
}

/** The first of the gradient's colours, or another one when that can not be read where the letters stand. */
export function letterColor(colors: string[], element: Element, standsOn: Element = element): string {
  const [first] = colors;
  const ground = groundUnder(standsOn);
  if (ground === null) return first!;
  const isReadable = (color: string): boolean => !isFaint(color) && contrast(color, ground) >= READABLE;
  if (isReadable(first!) || liesOnSomething(element)) return first!;
  const others = [getComputedStyle(element).color, getComputedStyle(document.body).color, '#000', '#fff'];
  return [...colors, ...others].find(isReadable) ?? first!;
}

/** Writes the letters of an element, and all in it that have no fill of their own, in one colour. */
export function writePlain(element: Element, changes: Changes, transitions: TransitionLog): void {
  const colors = letterColors(getComputedStyle(element));
  if (colors.length === 0) return;
  const color = letterColor(colors, element, element.parentElement ?? element);
  changes.add(() => transitions.settleIn(element));
  const inside = [...element.querySelectorAll('*')];
  const ownFill = inside.filter((part) => fillsLetters(getComputedStyle(part)));
  const written = [element, ...inside.filter((part) => !ownFill.some((other) => other.contains(part)))];
  const fillOf = (style: CSSStyleDeclaration): string => style.webkitTextFillColor || style.color;
  // Their letters stay clear, or the colour given to those around them would fill them.
  for (const part of ownFill) if (isFaint(fillOf(getComputedStyle(part)))) changes.forceForNow(part, { '-webkit-text-fill-color': CLEAR });
  for (const part of [element, ...inside]) {
    for (const pseudo of PSEUDO) {
      const style = getComputedStyle(part, pseudo);
      if (/^["']./.test(style.content) && fillsLetters(style) && isFaint(style.webkitTextFillColor)) paintStill(part, { '-webkit-text-fill-color': CLEAR }, changes, pseudo);
    }
  }
  for (const part of written) if (isFaint(getComputedStyle(part).color)) changes.forceForNow(part, { color });
  transitions.settleIn(element);
  for (const part of written) if (isFaint(fillOf(getComputedStyle(part)))) changes.forceForNow(part, { '-webkit-text-fill-color': color });
  transitions.settleIn(element);
  paintStill(element, { 'background-image': 'none' }, changes);
}
