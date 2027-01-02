/**
 * Markup a slide's file holds that the slide cannot draw.
 *
 * An element the format does not know stays in the file. Where it stood the
 * slide has a stand-in: its words as a line, its blocks as a box, or an empty
 * picture frame of its size. What a stand-in leaves out is kept as text in
 * `data-not-shown` and never becomes part of a page, so scripts and style
 * sheets are kept the same way.
 */

import { VOID_ELEMENTS, buildStartTag, escapeAttribute, type HtmlElement, type HtmlNode } from '@openartifactsai/dc/html';
import { splitDeclarations } from './css/properties.ts';
import { SOURCE_MARK } from './limits.ts';
import { boxPaints, type Slide, type SlideNode } from './model.ts';

const WORDLESS_TAGS = new Set([
  'script', 'style', 'template', 'noscript', 'noembed', 'noframes', 'title',
  'iframe', 'canvas', 'object', 'audio', 'video', 'dialog', 'x-embed',
]);
/** Tags that stand on their own, not in a line of text. */
const BLOCKS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'pre', 'ul', 'ol', 'dl', 'dt', 'dd', 'div', 'table', 'hr', 'img', 'video', 'svg',
  'x-shape', 'x-icon', 'x-connector', 'x-chart',
  'article', 'header', 'footer', 'main', 'nav', 'figure', 'figcaption', 'blockquote', 'details', 'summary', 'form', 'fieldset', 'legend', 'address',
]);

const LINE_BREAKERS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'pre', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'div', 'table', 'tr', 'section', 'article', 'aside',
  'header', 'footer', 'main', 'nav', 'figure', 'figcaption', 'blockquote', 'details', 'summary', 'form', 'fieldset', 'legend', 'address', 'option',
]);
const TABLE_PARTS = new Set(['td', 'th', 'thead', 'tbody']);
const KEEPS_ITS_TAG = new Set(['ul', 'ol', 'dl', 'table', 'pre', 'form']);

/** True for a tag whose words, inside a line of text, stand on lines of their own. */
export function breaksLine(tag: string): boolean {
  return LINE_BREAKERS.has(tag);
}

/** True when a tag inside text did nothing but break the line, so the break says it all. */
export function onlyBreaksLine(el: HtmlElement): boolean {
  return el.attrs.every(({ name }) => name.toLowerCase() === SOURCE_MARK) && !KEEPS_ITS_TAG.has(el.tag) && (breaksLine(el.tag) || TABLE_PARTS.has(el.tag));
}

export const NOT_SHOWN_DIAGNOSTIC =
  "data-not-shown holds markup that Slides can't show. Write it in this format, then delete the attribute";

/** True for an element with words a reader would see. */
export function holdsWords(node: HtmlNode): boolean {
  if (node.type === 'text') return node.value.trim() !== '';
  if (node.type !== 'element' || WORDLESS_TAGS.has(node.tag)) return false;
  return node.children.some(holdsWords);
}

function holdsBlocks(el: HtmlElement): boolean {
  return el.children.some((child) => child.type === 'element' && (BLOCKS.has(child.tag) || holdsBlocks(child)));
}

/** What the slide has in place of an element it does not know. */
export type StandInKind = 'none' | 'picture' | 'line' | 'box';

export function standInFor(el: HtmlElement): StandInKind {
  if (el.tag === 'aside' || !placeholderDimensions(el)) return 'none';
  if (WORDLESS_TAGS.has(el.tag)) return 'picture';
  if (holdsBlocks(el)) return 'box';
  return holdsWords(el) ? 'line' : 'picture';
}

/** Attributes a stand-in takes over from the element it stands for. */
const TAKEN_OVER = new Set(['id', 'style', 'alt', 'lang', 'dir', 'data-build-in', 'data-build-out', 'data-timing', 'data-href', 'data-keep-ratio', 'data-item', 'data-locked', 'data-not-shown', SOURCE_MARK]);
const PLACING = new Set(['position', 'inset', 'top', 'right', 'bottom', 'left', 'width', 'height', 'box-sizing', 'align-self', 'justify-self', 'transform', 'translate', 'z-index', 'aspect-ratio']);

function placesElement(property: string): boolean {
  return PLACING.has(property) || ['min-', 'max-', 'flex', 'margin', 'grid-column', 'grid-row'].some((start) => property.startsWith(start));
}

function declarations(el: HtmlElement, placing: boolean): string {
  const style = el.attrs.find(({ name }) => name.toLowerCase() === 'style')?.value ?? '';
  return splitDeclarations(style).filter(([name]) => placesElement(name.trim().toLowerCase()) === placing).map(([name, value]) => `${name.trim()}:${value.trim()}`).join(';');
}

/** The element as the tag of its stand-in, with the attributes the stand-in takes over. */
export function asStandIn(el: HtmlElement, standIn: Exclude<StandInKind, 'none'>): HtmlElement {
  const attrs = el.attrs.filter(({ name }) => name.toLowerCase() !== 'alt' && TAKEN_OVER.has(name.toLowerCase()));
  if (standIn !== 'picture') return { ...el, tag: standIn === 'box' ? 'div' : 'p', attrs };
  const { width, height, alt } = placeholderDimensions(el) ?? {};
  const placing = declarations(el, true);
  const given = new Set(splitDeclarations(placing).map(([name]) => name.toLowerCase()));
  const size = [['width', width], ['height', height]] as const;
  const style = [placing, ...size.flatMap(([name, px]) => (px === undefined || given.has(name) ? [] : [`${name}:${px}px`]))].filter(Boolean).join(';');
  const place = { start: el.start, end: el.start };
  const rest = attrs.filter(({ name }) => name.toLowerCase() !== 'style');
  if (style) rest.push({ name: 'style', value: style, ...place });
  if (alt !== undefined) rest.push({ name: 'alt', value: alt, ...place });
  return { ...el, tag: 'img', attrs: rest, children: [] };
}

/** What to keep of an element that is not shown at all. A script that only carries kept markup gives that markup. */
export function keptWhole(el: HtmlElement, source: string): string {
  const carried = el.tag === 'script' && el.children.length === 0 ? el.attrs.find(({ name }) => name.toLowerCase() === 'data-not-shown') : undefined;
  return carried ? carried.value ?? '' : source.slice(el.start, el.end);
}

/** An element's markup without what its stand-in has: the start tag, and the inside unless the stand-in shows it. */
export function keptMarkup(el: HtmlElement, source: string, standIn: StandInKind): string {
  if (standIn === 'none') return keptWhole(el, source);
  const look = standIn === 'picture' ? declarations(el, false) : '';
  const attrs = el.attrs.filter(({ name }) => !TAKEN_OVER.has(name.toLowerCase()));
  if (look) attrs.push({ name: 'style', value: look, start: el.start, end: el.start });
  const open = buildStartTag({ ...el, attrs });
  if (VOID_ELEMENTS.has(el.tag) || el.selfClosing) return open;
  const inside = standIn === 'picture' && el.closeStart >= 0 ? source.slice(el.openEnd, el.closeStart) : '';
  return `${open}${inside}</${el.rawTag || el.tag}>`;
}

/** The tag of an element whose words stay in the text around it. */
export function keptTag(el: HtmlElement): string {
  return `${buildStartTag({ ...el, attrs: el.attrs.filter(({ name }) => name.toLowerCase() !== SOURCE_MARK) })}</${el.rawTag || el.tag}>`;
}

/** Encodes a `data-not-shown` attribute value so HTML parsers never execute or misread it. */
export function formatNotShownAttr(value: string | undefined): string {
  if (!value) return '';
  const encoded = value.replace(/[&<>"'\x00-\x1f\ufffc-\uffff]/g, (ch) => `&#${ch.charCodeAt(0)};`);
  return ` data-not-shown="${encoded}"`;
}

const FRAMED_TAGS = new Set(['iframe', 'canvas', 'object', 'embed', 'audio', 'video', 'svg', 'x-embed']);

/** The size and description of an element's empty frame; undefined for one that shows nothing to anyone. */
export function placeholderDimensions(el: HtmlElement): { width?: number; height?: number; alt?: string } | undefined {
  const tag = el.tag.toLowerCase();
  const map = new Map(el.attrs.map((a) => [a.name.toLowerCase(), a.value ?? '']));
  if (map.has('hidden') || map.get('type') === 'hidden') return undefined;
  if (
    ['script', 'style', 'template', 'noscript', 'noembed', 'noframes', 'title', 'link', 'meta', 'base', 'datalist', 'map', 'area', 'param', 'source', 'track'].includes(tag)
  ) {
    return undefined;
  }
  if ((tag === 'audio' && !map.has('controls')) || (tag === 'dialog' && !map.has('open'))) return undefined;
  const parsePx = (raw: string | undefined): number | undefined => {
    const m = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/i.exec(raw ?? '');
    return m ? Math.round(Number(m[1])) : undefined;
  };
  const framed = FRAMED_TAGS.has(tag);
  const width = parsePx(map.get('width')) ?? (framed ? 300 : undefined);
  const height = parsePx(map.get('height')) ?? (framed ? (tag === 'audio' ? 54 : 150) : undefined);
  const alt = map.get('alt') || map.get('aria-label') || map.get('title') || undefined;
  return {
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(alt !== undefined ? { alt } : {}),
  };
}

/** Lists every inert `data-not-shown` payload carried by a slide and its nodes. */
export function slideNotShownParts(slide: Slide): string[] {
  const parts: string[] = slide.notShown ? [slide.notShown] : [];
  const visit = (node: SlideNode): void => {
    if (node.notShown) parts.push(node.notShown);
    if (node.kind === 'image' && node.unloaded) parts.push(`<img src="${escapeAttribute(node.unloaded)}">`);
    if (node.kind === 'box') {
      for (const child of node.children) visit(child);
    }
  };
  for (const child of slide.children) visit(child);
  return parts;
}

/** True when a node exists solely as an undisplayed placeholder with no visible paint or media. */
export function hasNoVisibleContent(node: SlideNode): boolean {
  if (node.kind === 'image') {
    return node.notShown !== undefined && !node.src && !node.video;
  }
  if (node.kind === 'box') {
    return node.children.length > 0 && !boxPaints(node.style) && node.children.every(hasNoVisibleContent);
  }
  return false;
}
