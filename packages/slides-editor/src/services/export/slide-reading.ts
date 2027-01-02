/**
 * What a drawn slide says, read off the page for a PDF's text layer: its words and links, and the pictures,
 * charts and icons among them, each with the block of the document it belongs to.
 */

import { groupLines, isWebLink, levelScripts, measureTagged, type DrawnItem, type LinkArea, type LinkReading, type PictureReading, type TaggedBlock, type TaggedOptions, type TextLine, type Word } from '@openartifactsai/export-kit';
import { isDecorative, isUndescribed, nodeAt, parsePathKey, SLIDE_HEIGHT, SLIDE_WIDTH, slideTitle, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { uiText } from '../../i18n/locale.ts';
import { boxBlocks } from '../../lib/text-lines.ts';
import { drawnFormulaText } from './formula-text.ts';
import type { ExportSlide } from './job.ts';
import { jumpTitle, linkedPage } from './pdf-page.ts';

/** The slide being read, among those going into the file. */
export interface ReadingPlace {
  slides: readonly ExportSlide[];
  index: number;
  /** The slide of the deck an address leads to. */
  localSlide: (href: string) => string | null;
}

export interface SlideReading {
  lines: TextLine[];
  links: LinkArea[];
  blocks: TaggedBlock[];
  /** The numbers the next slide starts from. */
  nextBlock: number;
  nextLink: number;
}

/** How much of a slide's text may come from its formulas. */
const FORMULA_TEXT = 50_000;
const LINK_TITLE = 1000;

const squash = (text: string | null): string => (text ?? '').replace(/\s+/g, ' ').trim();

/** What an image or drawing shows; null when it is there for its looks, undefined when its own words are read instead. */
export function describedPicture(node: Extract<SlideNode, { kind: 'image' | 'svg' }>, holds: { picture: boolean; words: boolean }): PictureReading | null | undefined {
  if (isDecorative(node)) return null;
  if (node.kind === 'svg') {
    if (holds.words) return undefined;
    return node.alt || node.missingAlt ? { alt: node.alt ?? '' } : null;
  }
  if (isUndescribed(node)) return holds.picture ? { alt: '' } : null;
  return node.alt ? { alt: node.alt } : null;
}

/** Whether a description has a text in it, and not only as a part of a longer number. */
function mentions(description: string, text: string): boolean {
  for (let at = description.indexOf(text); text && at >= 0; at = description.indexOf(text, at + 1)) {
    const around = `${description.slice(0, at)}|${description.slice(at + text.length)}`;
    if (!/\p{N}[.,]?\||\|[.,]?\p{N}/u.test(around)) return true;
  }
  return false;
}

/** Whether a label of a chart is read after the chart's description: the words, and the values of its marks, that the description leaves out. */
export function readsAlone(label: string, description: string, ofMark: boolean): boolean {
  const text = label.replace(/\u2026$/, '').trim();
  return (ofMark || /\p{L}{2}/u.test(text)) && !mentions(description, text);
}

/** Whether a chart's label is the value written beside a mark: it is drawn right after the mark. */
function labelsMark(label: Element): boolean {
  let before: Element | null = label;
  while (before?.localName === 'text' && !before.hasAttribute('data-chart-part')) before = before.previousElementSibling;
  return before !== label && before?.hasAttribute('data-chart-series') === true;
}

const nameOf = (element: Element): string => squash(element.getAttribute('aria-label'));

function pictureOf(element: Element, node: SlideNode): PictureReading | null | undefined {
  switch (node.kind) {
    case 'image':
    case 'svg':
      return describedPicture(node, { picture: element.querySelector('img') !== null, words: Boolean(element.querySelector('text')?.textContent?.trim()) });
    case 'icon': {
      const glyph = element.querySelector('[role="img"]');
      const alt = nameOf(element) || (glyph ? nameOf(glyph) : '');
      return alt ? { alt } : null;
    }
    case 'chart': {
      const alt = nameOf(element);
      return { alt, reads: (part) => part.localName === 'text' && readsAlone(part.textContent ?? '', alt, labelsMark(part)) };
    }
    default:
      return undefined;
  }
}

/** The marker drawn at the start of a line that has a look of its own. */
function drawnMarkerIn(line: Element): Element | undefined {
  const first = line.hasAttribute('data-open-artifacts-line') ? line.firstElementChild : null;
  return first?.hasAttribute('aria-hidden') ? first : undefined;
}

/** The kind of marker a line of a text has; `block` is the block of a text box the line is in. */
export function lineMarkerType(node: SlideNode | undefined, line: number, block?: number): string | undefined {
  const text = node?.kind === 'shape' ? node.label : node;
  const holder = text?.kind === 'textbox' && block !== undefined ? boxBlocks(text)[block]?.block : text;
  return holder?.kind === 'text' ? holder.lineLooks?.[line]?.type : undefined;
}

/** What the deck knows of the elements of a drawn slide. */
function knownParts(slide: Slide, { slides, index, localSlide }: ReadingPlace): Pick<TaggedOptions, 'picture' | 'link' | 'formula' | 'drawnItem'> {
  const ids = slides.map((entry) => entry.slide.id);
  let formulas = 0;
  const drawnItems = new Map<Element, DrawnItem>();
  const nodeOf = (element: Element): SlideNode | undefined => {
    const path = element.getAttribute('data-open-artifacts-path');
    const node = path === null ? undefined : nodeAt(slide, parsePathKey(path));
    // The label of a shape is drawn at the path of the shape.
    return node?.kind === element.getAttribute('data-open-artifacts-kind') ? node : undefined;
  };
  const markerStyle = (line: Element): string => {
    const path = line.closest('[data-open-artifacts-path]')?.getAttribute('data-open-artifacts-path');
    const block = line.closest('[data-open-artifacts-block]')?.getAttribute('data-open-artifacts-block');
    const node = path ? nodeAt(slide, parsePathKey(path)) : undefined;
    return lineMarkerType(node, Number(line.getAttribute('data-open-artifacts-line')), block ? Number(block) : undefined) ?? '';
  };
  const jump = (element: Element, page: number): LinkReading | null => {
    const { width, height } = element.getBoundingClientRect();
    if (width * height * 2 >= SLIDE_WIDTH * SLIDE_HEIGHT) return null;
    const to = slides[page]!;
    return { page, title: jumpTitle(squash(element.textContent) || nameOf(element) || (slideTitle(to.slide) ?? `Slide ${to.number}`)) };
  };
  const follow = (element: Element, address: string): LinkReading | null => {
    const slideId = localSlide(address);
    const page = linkedPage(slideId === null ? address : `#${slideId}`, index, ids);
    if (page !== undefined) return jump(element, page);
    return slideId === null && isWebLink(address) ? { href: address, title: (squash(element.textContent) || nameOf(element)).slice(0, LINK_TITLE) } : null;
  };
  return {
    picture: (element) => {
      const node = nodeOf(element);
      return node && pictureOf(element, node);
    },
    link: (element) => {
      if (element.localName === 'a') return follow(element, element.getAttribute('href') ?? '');
      const address = nodeOf(element)?.link;
      return address ? follow(element, address) : undefined;
    },
    formula: (element) => {
      if (element.localName !== 'math' || formulas > FORMULA_TEXT) return undefined;
      const text = drawnFormulaText(element);
      if (!text) return undefined;
      formulas += text.length;
      return formulas > FORMULA_TEXT ? undefined : text;
    },
    drawnItem: (line) => {
      const marker = drawnMarkerIn(line);
      if (!marker) return undefined;
      const style = markerStyle(line);
      const above = line.previousElementSibling ? drawnItems.get(line.previousElementSibling) : undefined;
      const item: DrawnItem = { list: above?.style === style ? above.list : line, marker, style };
      drawnItems.set(line, item);
      return item;
    },
  };
}

const onSlide = (word: Word): boolean => word.right >= 0 && word.left <= SLIDE_WIDTH && word.bottom >= 0 && word.top <= SLIDE_HEIGHT;

function measure(root: HTMLElement, slide: Slide, place: ReadingPlace, firstBlock = 0, firstLink = 0): ReturnType<typeof measureTagged> {
  return measureTagged(root, { firstBlock, firstLink, unnamedImage: uiText('Image, no alt text'), page: root, listMarkers: true, tables: true, ...knownParts(slide, place) });
}

/** Reads a drawn slide; `first` are the numbers its blocks and links start from. */
export function readSlide(root: HTMLElement, place: ReadingPlace, first: { block: number; link: number }): SlideReading {
  const { words, ...rest } = measure(root, place.slides[place.index]!.slide, place, first.block, first.link);
  return { ...rest, lines: groupLines(levelScripts(words.filter(onSlide))) };
}

/** The text of a drawn slide line by line, without the markers of its lists and what the pictures in its tables show. */
export function slideText(root: HTMLElement, place: ReadingPlace): string[] {
  const { words } = measure(root, place.slides[place.index]!.slide, place);
  const own = words.filter((word) => onSlide(word) && !word.label && !word.describes);
  return groupLines(levelScripts(own.map(({ block: _block, item: _item, link: _link, after: _after, ...word }) => word))).map((line) => line.text);
}
