/**
 * Text highlighting: a `<span>` that paints behind words in one of two colors,
 * picked from the color of the words so they stay readable.
 */

import { attributeValue, textContent, type HtmlElement, type HtmlNode } from './html.ts';
import { styleMap } from './style.ts';

/** Behind dark words. */
export const HIGHLIGHT_LIGHT = '#ffec99';
/** Behind light words. */
export const HIGHLIGHT_DARK = '#6b5900';
/** The ink of words whose own color is see-through (clipped gradients). */
const INK_FALLBACK = '#141413';

/** Inline formatting that counts as a highlight when it paints a background (`<mark>` does by default). */
export const FORMATTING_TAGS: ReadonlySet<string> = new Set(['b', 'strong', 'i', 'em', 'u', 'ins', 's', 'del', 'strike', 'mark', 'small', 'big', 'font', 'span']);

type Rgba = [number, number, number, number];

/** A hex or `rgb()` / `rgba()` color; null for anything else. */
export function parseColor(text: string): Rgba | null {
  const value = text.trim().toLowerCase();
  if (value === 'transparent') return [0, 0, 0, 0];
  const hex = /^#([0-9a-f]{3,8})$/.exec(value)?.[1];
  if (hex) {
    if (hex.length !== 3 && hex.length !== 4 && hex.length !== 6 && hex.length !== 8) return null;
    const full = hex.length < 6 ? [...hex].map((digit) => digit + digit).join('') : hex;
    const at = (index: number): number => Number.parseInt(full.slice(index, index + 2), 16);
    return [at(0), at(2), at(4), full.length === 8 ? at(6) / 255 : 1];
  }
  const parts = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(value);
  if (!parts) return null;
  const alpha = parts[4] === undefined ? 1 : Number(parts[4]) / (parts[5] ? 100 : 1);
  return [Number(parts[1]), Number(parts[2]), Number(parts[3]), alpha];
}

/** WCAG relative luminance. */
function luminance([r, g, b]: Rgba): number {
  const channel = (value: number): number => {
    const unit = value / 255;
    return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Ink lighter than this reads better on the dark highlight: where both highlights give the same contrast. */
export const HIGHLIGHT_SPLIT = Math.sqrt((luminance(parseColor(HIGHLIGHT_LIGHT)!) + 0.05) * (luminance(parseColor(HIGHLIGHT_DARK)!) + 0.05)) - 0.05;

/** The ink a highlight keeps: the words' color, unless it shows nothing. */
export function highlightInk(color: string): string {
  return parseColor(color)?.[3] === 0 ? INK_FALLBACK : color;
}

/** The highlight behind words of color `ink`; a color that can't be read gets the light one. */
export function highlightFor(ink: string): string {
  const parsed = parseColor(ink);
  return parsed && luminance(parsed) > HIGHLIGHT_SPLIT ? HIGHLIGHT_DARK : HIGHLIGHT_LIGHT;
}

/** True for either highlight color, however it is written. */
export function isHighlightColor(color: string): boolean {
  const parsed = parseColor(color);
  return parsed !== null && [HIGHLIGHT_LIGHT, HIGHLIGHT_DARK].some((each) => parseColor(each)!.every((value, index) => value === parsed[index]));
}

/** The declarations of a highlight over words of color `color`. */
export function highlightStyle(color: string): { color: string; 'background-color': string; '-webkit-text-fill-color': string } {
  const ink = highlightInk(color);
  return { color: ink, 'background-color': highlightFor(ink), '-webkit-text-fill-color': 'currentcolor' };
}

/** Whether a template element, as written, highlights its words. */
export function isHighlightSource(element: HtmlElement): boolean {
  if (!FORMATTING_TAGS.has(element.tag)) return false;
  const style = styleMap(attributeValue(element, 'style') ?? '');
  const background = (style['background-color'] ?? style.background ?? '').trim();
  if (isHighlightColor(background)) return true;
  if (background === '') return element.tag === 'mark';
  return !/^(none|transparent)$|gradient\(|url\(/i.test(background) && parseColor(background)?.[3] !== 0;
}

/** Whether every word inside a template element is highlighted. */
export function isTextHighlighted(element: HtmlElement): boolean {
  let words = false;
  const covered = (nodes: readonly HtmlNode[]): boolean =>
    nodes.every((node) => {
      if (node.type === 'element') {
        if (!isHighlightSource(node)) return covered(node.children);
        words ||= textContent(node).trim() !== '';
        return true;
      }
      return node.type !== 'text' || node.value.trim() === '';
    });
  return covered(element.children) && words;
}
