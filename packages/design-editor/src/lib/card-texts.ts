/**
 * Where a text style goes when the selected element does not write its words
 * itself: the texts inside selected boxes, and the inner wrapper that sets a
 * text's size.
 */

import { attributeValue, elementChildren, hasDynamicStyle, INLINE_TEXT_TAGS, styleMap, type HtmlElement, type StylePatch } from '@openartifactsai/dc';
import { hasTextControls } from './text-controls.ts';

/** The most texts a style on boxes reaches. */
export const MAX_CARD_TEXTS = 64;

/** Computed style of an element, empty when it is not drawn. */
export type StyleOf = (element: HtmlElement) => Readonly<Record<string, string>>;

/** Elements whose insides are not words of the card. */
const CLOSED = new Set(['svg', 'img', 'picture', 'video', 'audio', 'canvas', 'iframe', 'object', 'embed', 'math', 'script', 'style', 'helmet', 'template', 'noscript', 'input', 'textarea', 'select', 'dc-import', 'x-import']);
const NOT_BOXES = new Set([...CLOSED, 'sc-for', 'sc-if']);

const TEXT_STYLE = /^(?:color|letter-spacing|line-height)$|^(?:font|text)(?:-|$)/;
const ICON_NAME = /icon|emoji/i;
const ICON_FACE = /icons?\b|symbols|awesome|glyph/i;
const PICTURES_ONLY = /^[\s\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\p{Co}\u200d\ufe0f\u20e3]*$/u;
const ALIGN_WORD = /^(?:left|right|center|justify|start|end)$/i;

const inlineStyle = (element: HtmlElement): Record<string, string> => styleMap(attributeValue(element, 'style') ?? '');

/** The words written directly in an element, not those of its child elements. */
const ownWords = (element: HtmlElement): string =>
  element.children.map((node) => (node.type === 'text' ? node.value : '')).join('').trim();

function drawsIcons(element: HtmlElement, computed: Readonly<Record<string, string>>): boolean {
  const family = (computed['font-family'] ?? inlineStyle(element)['font-family'] ?? '').split(',')[0]!;
  return ICON_NAME.test(attributeValue(element, 'class') ?? '') || ICON_FACE.test(family);
}

/** Its text style comes from the script: writing over it would cut that link. */
function scripted(element: HtmlElement): boolean {
  if (attributeValue(element, 'class')?.includes('{{')) return true;
  return Object.entries(inlineStyle(element)).some(([prop, value]) => TEXT_STYLE.test(prop) && value.includes('{{'));
}

/** A box: something with a surface or a layout, not words, a picture or a drawing. */
export function isCardBox(element: HtmlElement, computed: Readonly<Record<string, string>>): boolean {
  if (NOT_BOXES.has(element.tag)) return false;
  for (let node = element.parent; node; node = node.parent) if (node.tag === 'svg') return false;
  return !hasTextControls(element, computed.display ?? inlineStyle(element).display);
}

export interface CardTexts {
  /** The texts a style is written on, in document order. */
  texts: HtmlElement[];
  /** Boxes that also take a `text-align`. */
  aligned: HtmlElement[];
  /** More texts than a style reaches. */
  over: boolean;
}

/**
 * The texts inside the selected boxes, or `null` when a text style belongs
 * to the selection itself: something that is not a box is selected, there
 * are no texts, or every text is selected already.
 */
export function cardTexts(selected: readonly HtmlElement[], styleOf: StyleOf): CardTexts | null {
  const boxes = selected.every((element) => {
    const computed = styleOf(element);
    return isCardBox(element, computed) && (ownWords(element) !== '' || !(computed['text-decoration-line'] ?? '').includes('line'));
  });
  if (!boxes || !selected.length) return null;
  const chosen = new Set(selected);
  const texts = new Set<HtmlElement>();
  const visit = (element: HtmlElement): void => {
    if (texts.size > MAX_CARD_TEXTS) return;
    const computed = styleOf(element);
    if (drawsIcons(element, computed)) return;
    const words = ownWords(element);
    const takes = words !== '' && !PICTURES_ONLY.test(words) && !hasDynamicStyle(element) && (chosen.has(element) || !scripted(element));
    if (takes) texts.add(element);
    const items = /flex|grid/.test(computed.display ?? inlineStyle(element).display ?? '');
    for (const child of elementChildren(element)) {
      if (CLOSED.has(child.tag)) continue;
      // Inline pieces of a text are written with it; a flex or grid item stands on its own.
      const display = styleOf(child).display ?? inlineStyle(child).display;
      if (takes && !items && (display ? display === 'inline' : INLINE_TEXT_TAGS.has(child.tag))) continue;
      visit(child);
    }
  };
  selected.forEach(visit);
  if (!texts.size || [...texts].every((text) => chosen.has(text))) return null;
  const list = [...texts].slice(0, MAX_CARD_TEXTS);
  const aligned = new Set<HtmlElement>(selected.filter((element) => !texts.has(element)));
  for (const text of list) {
    if (chosen.has(text)) continue;
    for (let node = text.parent; node; node = node.parent) {
      if (!texts.has(node) && ALIGN_WORD.test(inlineStyle(node)['text-align'] ?? '')) aligned.add(node);
      if (chosen.has(node)) break;
    }
  }
  return { texts: list, aligned: [...aligned], over: texts.size > MAX_CARD_TEXTS };
}

/**
 * The element that sets a text's size, when an inline wrapper around all of
 * its words does: a size written on the text itself would not show.
 */
export function sizerOf(element: HtmlElement): HtmlElement | null {
  let node = element;
  let sizer: HtmlElement | null = null;
  while (!ownWords(node)) {
    const inner = elementChildren(node).filter((child) => child.tag !== 'br');
    if (inner.length !== 1 || !INLINE_TEXT_TAGS.has(inner[0]!.tag)) break;
    node = inner[0]!;
    if (inlineStyle(node)['font-size']) sizer = node;
  }
  return sizer;
}

/** One text a style is written on. */
export interface TextPlace {
  element: HtmlElement;
  /** Takes the size instead of `element`. */
  sizer: HtmlElement | null;
  /** Its letters are filled by a background, so `color` does not show. */
  clipped: boolean;
}

/** A style patch split over the elements that take each of its properties. */
export function textEdits(patch: StylePatch, texts: readonly TextPlace[], aligned: readonly HtmlElement[]): { element: HtmlElement; patch: StylePatch }[] {
  const out = new Map<HtmlElement, StylePatch>();
  const put = (element: HtmlElement, prop: string, value: StylePatch[string]) => {
    out.set(element, { ...out.get(element), [prop]: value });
  };
  for (const [prop, value] of Object.entries(patch)) {
    for (const text of texts) {
      if (prop === 'color' && text.clipped) continue;
      put(prop === 'font-size' ? (text.sizer ?? text.element) : text.element, prop, value);
    }
    if (prop === 'text-align') for (const element of aligned) put(element, prop, value);
  }
  return [...out].map(([element, own]) => ({ element, patch: own }));
}

/**
 * The weight each text takes from Bold: regular when all are bold already,
 * else bold for those that are not (`null`: left as it is).
 */
export function boldWeights(weights: readonly string[]): (string | null)[] {
  const bold = weights.map((weight) => weight === 'bold' || Number(weight || 400) >= 600);
  return bold.every(Boolean) ? weights.map(() => '400') : bold.map((is) => (is ? null : '700'));
}
