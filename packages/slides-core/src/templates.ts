/**
 * Starter layouts for new slides, and the neutral text styles.
 *
 * Layouts are written in the slide format itself and compiled, so a new
 * slide is exactly what an agent would have written by hand and round-trips
 * through the serializer unchanged. Their sample words are marked as starter
 * words (`starter.ts`): what a person never typed over is not presented.
 */

import { escapeAttribute, escapeText } from '@openartifactsai/dc/html';
import { compileSlide } from './compile.ts';
import { formatStyle } from './css/properties.ts';
import { setListKind } from './edit.ts';
import { SLIDE_WIDTH } from './limits.ts';
import { nodeText, type ListNode, type Slide, type SlideNode, type StyleMap, type TextNode, type TextTag } from './model.ts';
import { saysStarter, starterItems } from './starter.ts';

/** Ids of the starter layouts, in picker order. */
export const LAYOUT_IDS = ['blank', 'title', 'section', 'title-body', 'bullets', 'two-col', 'table', 'quote', 'image-caption', 'closing'] as const;
export type LayoutId = (typeof LAYOUT_IDS)[number];

/** Picker names of the layouts. */
export const LAYOUT_NAMES: Record<LayoutId, string> = {
  blank: 'Blank',
  title: 'Title',
  section: 'Section',
  'title-body': 'Title + body',
  bullets: 'Bullets',
  'two-col': 'Two columns',
  table: 'Table',
  quote: 'Quote',
  'image-caption': 'Image + caption',
  closing: 'Closing',
};

/** The sample words of the layouts. */
export const LAYOUT_WORDS = {
  title: 'Presentation title',
  subtitle: 'A one-line subtitle for the presentation.',
  sectionNumber: 'Section 01',
  sectionTitle: 'Section title',
  heading: 'Heading',
  body: 'Body copy goes here. Double-click any text to edit it in place.',
  firstPoint: 'First point',
  secondPoint: 'Second point',
  thirdPoint: 'Third point',
  leftCopy: 'Left column copy.',
  rightCopy: 'Right column copy.',
  item: 'Item',
  status: 'Status',
  owner: 'Owner',
  quote: '\u201cA memorable line worth a whole slide.\u201d',
  attribution: '\u2014 Attribution',
  caption: 'Caption for the image.',
  thanks: 'Thank you',
} as const;
type LayoutWord = keyof typeof LAYOUT_WORDS;

/** Puts sample words in the reader's language. */
export type Translate = (words: string) => string;
const inEnglish: Translate = (words) => words;

/** The text style presets of the Text style menu. */
export const TEXT_STYLE_IDS = ['display', 'h1', 'h2', 'h3', 'lead', 'eyebrow', 'body', 'caption'] as const;
export type TextStyleId = (typeof TEXT_STYLE_IDS)[number];

/** Menu names of the text styles. */
export const TEXT_STYLE_NAMES: Record<TextStyleId, string> = {
  display: 'Display',
  h1: 'Heading 1',
  h2: 'Heading 2',
  h3: 'Heading 3',
  lead: 'Lead',
  eyebrow: 'Eyebrow',
  body: 'Body',
  caption: 'Caption',
};

/** One text style: the tag it writes and its type settings. */
export interface TextStyle {
  tag: 'h1' | 'h2' | 'h3' | 'p';
  fontSize: number;
  fontWeight: number;
  lineHeight: number;
  /** Eyebrows are spaced capitals. */
  uppercase?: boolean;
  letterSpacing?: number;
}

/** The neutral type scale. */
export const TEXT_STYLES: Record<TextStyleId, TextStyle> = {
  display: { tag: 'h1', fontSize: 128, fontWeight: 600, lineHeight: 1.05 },
  h1: { tag: 'h1', fontSize: 96, fontWeight: 600, lineHeight: 1.1 },
  h2: { tag: 'h2', fontSize: 64, fontWeight: 600, lineHeight: 1.15 },
  h3: { tag: 'h3', fontSize: 44, fontWeight: 600, lineHeight: 1.2 },
  lead: { tag: 'p', fontSize: 40, fontWeight: 400, lineHeight: 1.35 },
  eyebrow: { tag: 'p', fontSize: 24, fontWeight: 600, lineHeight: 1.2, uppercase: true, letterSpacing: 2 },
  body: { tag: 'p', fontSize: 32, fontWeight: 400, lineHeight: 1.4 },
  caption: { tag: 'p', fontSize: 24, fontWeight: 400, lineHeight: 1.4 },
};

/** The tag defaults each text tag already carries (so a style only writes what differs). */
const TAG_DEFAULTS: Record<TextStyle['tag'], { fontSize: number; fontWeight: number; lineHeight: number }> = {
  h1: { fontSize: 96, fontWeight: 600, lineHeight: 1.1 },
  h2: { fontSize: 64, fontWeight: 600, lineHeight: 1.15 },
  h3: { fontSize: 44, fontWeight: 600, lineHeight: 1.2 },
  p: { fontSize: 32, fontWeight: 400, lineHeight: 1.4 },
};

/** The declarations a text style sets on its tag (only those differing from the tag defaults). */
export function textStyleDeclarations(id: TextStyleId): StyleMap {
  const style = TEXT_STYLES[id];
  const base = TAG_DEFAULTS[style.tag];
  const out: StyleMap = {};
  if (style.fontSize !== base.fontSize) out['font-size'] = `${style.fontSize}px`;
  if (style.fontWeight !== base.fontWeight) out['font-weight'] = String(style.fontWeight);
  if (style.lineHeight !== base.lineHeight) out['line-height'] = String(style.lineHeight);
  if (style.uppercase) out['text-transform'] = 'uppercase';
  if (style.letterSpacing) out['letter-spacing'] = `${style.letterSpacing}px`;
  return out;
}

/** The text style a text element matches, if any. */
export function matchTextStyle(tag: string, style: StyleMap): TextStyleId | undefined {
  for (const id of TEXT_STYLE_IDS) {
    const preset = TEXT_STYLES[id];
    if (preset.tag !== tag) continue;
    const want = textStyleDeclarations(id);
    const keys = ['font-size', 'font-weight', 'line-height', 'text-transform', 'letter-spacing'] as const;
    if (keys.every((key) => (style[key] ?? undefined) === want[key])) return id;
  }
  return undefined;
}

/** The section style every layout starts from. */
const SECTION = 'background:#ffffff;color:#1a1a1a;padding:128px;display:flex;flex-direction:column;gap:48px';
const MUTED = '#5c5c5c';
const FAINT = '#8a8a8a';

/** The slide width the layouts' own widths are for. */
const LAYOUT_WIDTH = 1920;

function css(style: StyleMap): string {
  return Object.entries(style)
    .map(([k, v]) => `${k}:${v}`)
    .join(';');
}

/** The source of a layout for slides `slideWidth` px wide, with the slide id filled in. */
export function layoutHtml(layout: LayoutId, id: string, translate = inEnglish, slideWidth = SLIDE_WIDTH): string {
  const wide = (width: number): string => `${Math.round((width * slideWidth) / LAYOUT_WIDTH)}px`;
  const words = (key: LayoutWord): string => escapeText(translate(LAYOUT_WORDS[key]));
  const starter = (tag: TextTag, key: LayoutWord, style = ''): string =>
    `<${tag} data-starter="${escapeAttribute(translate(LAYOUT_WORDS[key]))}"${style && ` style="${style}"`}>${words(key)}</${tag}>`;
  const display = css(textStyleDeclarations('display'));
  const lead = css(textStyleDeclarations('lead'));
  const eyebrow = css(textStyleDeclarations('eyebrow'));
  const caption = css(textStyleDeclarations('caption'));
  const body = (): string => {
    switch (layout) {
      case 'blank':
        return '';
      case 'title':
        return [
          starter('h1', 'title', `${display};max-width:${wide(1500)}`),
          starter('p', 'subtitle', `${lead};color:${MUTED};max-width:${wide(1500)}`),
        ].join('\n');
      case 'section':
        return [`<p style="${eyebrow};color:${FAINT}">${words('sectionNumber')}</p>`, starter('h1', 'sectionTitle', `max-width:${wide(1500)}`)].join('\n');
      case 'title-body':
        return [starter('h2', 'heading'), starter('p', 'body', `max-width:${wide(1200)}`)].join('\n');
      case 'bullets': {
        const points = (['firstPoint', 'secondPoint', 'thirdPoint'] as const).map((key) => translate(LAYOUT_WORDS[key]));
        return [
          starter('h2', 'heading'),
          `<ul data-starter="${escapeAttribute(points.join('|'))}" style="${lead};max-width:${wide(1400)}">`,
          ...points.map((point) => `<li>${escapeText(point)}</li>`),
          '</ul>',
        ].join('\n');
      }
      case 'two-col':
        return [
          starter('h2', 'heading'),
          '<div style="display:flex;flex-direction:row;gap:144px">',
          `<div style="flex:1;gap:24px">${starter('h3', 'heading')}${starter('p', 'leftCopy')}</div>`,
          `<div style="flex:1;gap:24px">${starter('h3', 'heading')}${starter('p', 'rightCopy')}</div>`,
          '</div>',
        ].join('\n');
      case 'table':
        return [
          starter('h2', 'heading'),
          '<table>',
          `<tr><th>${words('item')}</th><th>${words('status')}</th><th>${words('owner')}</th></tr>`,
          '<tr><td></td><td></td><td></td></tr>',
          '<tr><td></td><td></td><td></td></tr>',
          '<tr><td></td><td></td><td></td></tr>',
          '</table>',
        ].join('\n');
      case 'quote':
        return [
          starter('h2', 'quote', `text-align:center;max-width:${wide(1500)}`),
          starter('p', 'attribution', `${caption};text-align:center;color:${MUTED}`),
        ].join('\n');
      case 'image-caption':
        return [
          `<img alt="" style="width:${wide(1100)};height:${wide(700)};border-radius:16px;object-fit:cover">`,
          starter('p', 'caption', `${caption};text-align:center;color:${FAINT};width:${wide(1100)}`),
        ].join('\n');
      case 'closing':
        return `<h1 style="${display}">${words('thanks')}</h1>`;
    }
  };
  const align =
    layout === 'title' || layout === 'section' || layout === 'closing'
      ? ';justify-content:center'
      : layout === 'quote' || layout === 'image-caption'
        ? ';justify-content:center;align-items:center'
        : '';
  return `<section id="${id}" style="${SECTION}${align}">\n${body()}\n</section>\n`;
}

/** A new slide of a layout, its sample words in the language of `translate`. */
export function makeLayout(layout: LayoutId, id: string, translate = inEnglish, slideWidth = SLIDE_WIDTH): Slide {
  return compileSlide(layoutHtml(layout, id, translate, slideWidth), { id, lints: false }).slide;
}

function boxKey(node: TextNode | ListNode): string {
  return `${node.tag} ${formatStyle(node.style)}`;
}

let layoutBoxes: ReadonlyMap<string, string> | undefined;

/** The starter words of a box as a layout makes it, for decks whose boxes do not name theirs. */
function layoutStarter(node: TextNode | ListNode): string | undefined {
  if (!layoutBoxes) {
    const boxes = new Map<string, string>();
    const collect = (nodes: readonly SlideNode[]): void => {
      for (const made of nodes) {
        if (made.kind === 'box') collect(made.children);
        else if ((made.kind === 'text' || made.kind === 'list') && made.starter !== undefined) boxes.set(`${boxKey(made)} ${made.kind === 'list' ? '' : made.starter}`, made.starter);
      }
    };
    for (const layout of LAYOUT_IDS) collect(makeLayout(layout, 's', inEnglish, LAYOUT_WIDTH).children);
    layoutBoxes = boxes;
  }
  return layoutBoxes.get(`${boxKey(node)} ${node.kind === 'list' ? '' : nodeText(node)}`);
}

/** What is still sample words in a box: all of it, or some of a list's items (those with nothing nested under them). */
export function starterLeft(node: TextNode | ListNode): 'all' | readonly boolean[] | null {
  const words = node.starter ?? layoutStarter(node);
  if (words === undefined) return null;
  if (saysStarter(node, words)) return 'all';
  if (node.kind === 'text') return null;
  const { items } = node;
  const left = starterItems(node, words).map((sample, i) => sample && (items[i + 1]?.level ?? 0) <= (items[i]!.level ?? 0));
  return left.includes(true) ? left : null;
}

/** The box as a paragraph that holds its place and shows nothing. */
function emptied(node: TextNode | ListNode): TextNode | ListNode {
  const runs = [{ text: '\u00a0' }];
  const { starter: _starter, lineLooks: _looks, lineSpaces: _spaces, ...box } = setListKind(node.kind === 'list' ? { ...node, items: [{ runs }] } : { ...node, runs }, null);
  return box;
}

function presented(node: SlideNode): SlideNode {
  if (node.kind === 'box') {
    const children = node.children.map(presented);
    return children.every((child, i) => child === node.children[i]) ? node : { ...node, children };
  }
  if (node.kind !== 'text' && node.kind !== 'list') return node;
  const left = starterLeft(node);
  if (left === 'all' || (node.kind === 'list' && nodeText(node).trim() === '')) return emptied(node);
  if (left === null || node.kind !== 'list') return node;
  const typed = <T>(_: T, i: number): boolean => !left[i];
  const items = node.items.filter(typed);
  if (nodeText({ ...node, items }).trim() === '') return emptied(node);
  return {
    ...node,
    items,
    ...(node.lineSpaces ? { lineSpaces: node.lineSpaces.filter(typed) } : {}),
    ...(node.lineLooks ? { lineLooks: node.lineLooks.filter(typed) } : {}),
  };
}

const presentedSlides = new WeakMap<Slide, Slide>();

/** The slide as an audience sees it: without the sample words nobody typed over. The same slide when there are none. */
export function withoutStarterWords(slide: Slide): Slide {
  let out = presentedSlides.get(slide);
  if (!out) {
    const children = slide.children.map(presented);
    out = children.every((child, i) => child === slide.children[i]) ? slide : { ...slide, children };
    presentedSlides.set(slide, out);
  }
  return out;
}

/** The text a new text box starts with. */
export const DEFAULT_TEXT = 'Text';
/** The header label of a new table column. */
export const DEFAULT_COLUMN_LABEL = 'Column';
