/**
 * The JSON a slide comment is anchored with, read and described without the
 * stores: what the thread list shows and what the agent is handed.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { commentElementId, contextId, elementPrint, findCommented, isElementPrint, nodeAt, nodeLabel, resolveContextId, runsText, samePath, type ElementPrint, type FoundElement, type ListItem, type NodePath, type Rect, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import type { JsonRecord } from '@openartifactsai/runtime';
import { isShare, shareOf, type Share } from './comment-place.ts';

/** Where a thread sits. */
export interface SlideAnchor {
  slide?: string;
  el?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  /** Where the point is in the element's box, across and down (0 to 1): the pin goes along with the element. */
  at?: Share;
  /** The list item the comment was dropped on, from 0 (a text box counts across its lists). */
  item?: number;
  /** The table cell the comment was dropped on: `[row, column]`, from 0. */
  cell?: [number, number];
  /** What the element held and stood between, when `el` is only its place: the comment finds it again by this. */
  print?: ElementPrint;
}

/** The part of an element a comment lands on. */
export type AnchorPart = { item: number } | { cell: [number, number] };

const LABEL_TEXT = 40;
/** The longest label, in UTF-8 bytes. */
const LABEL_BYTES = 128;

const utf8 = new TextEncoder();

/** `label` cut by code points to {@link LABEL_BYTES} UTF-8 bytes, the ellipsis counted. */
function withinLabelBytes(label: string): string {
  if (utf8.encode(label).length <= LABEL_BYTES) return label;
  const points = Array.from(label);
  while (points.length > 0 && utf8.encode(`${points.join('')}…`).length > LABEL_BYTES) points.pop();
  return `${points.join('').trimEnd()}…`;
}

/** The words of an item or cell on one line, cut to {@link LABEL_TEXT} code points, the ellipsis counted. */
function shortText(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const points = Array.from(line);
  return points.length <= LABEL_TEXT ? line : `${points.slice(0, LABEL_TEXT - 1).join('')}…`;
}

const isIndex = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** Reads a stored anchor; anything unreadable is the whole deck, and a malformed share, item, cell or print is left out. */
export function readAnchor(text: string): SlideAnchor {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return {};
  }
  if (!value || typeof value !== 'object') return {};
  const anchor = value as SlideAnchor;
  const badItem = 'item' in anchor && !isIndex(anchor.item);
  const badCell = 'cell' in anchor && !(Array.isArray(anchor.cell) && anchor.cell.length === 2 && anchor.cell.every(isIndex));
  const badShare = 'at' in anchor && !isShare(anchor.at);
  const badPrint = 'print' in anchor && !isElementPrint(anchor.print);
  if (!badItem && !badCell && !badShare && !badPrint) return anchor;
  const kept: SlideAnchor = { ...anchor };
  if (badItem) delete kept.item;
  if (badCell) delete kept.cell;
  if (badShare) delete kept.at;
  if (badPrint) delete kept.print;
  return kept;
}

/**
 * The part a rendered element marks: its `data-open-artifacts-item` (`"2"`) or
 * `data-open-artifacts-cell` (`"1:3"`) attribute; undefined when neither reads.
 */
export function partFromMarks(item: string | null, cell: string | null): AnchorPart | undefined {
  if (item !== null && /^\d{1,4}$/.test(item)) return { item: Number(item) };
  const match = cell === null ? null : /^(\d{1,4}):(\d{1,4})$/.exec(cell);
  return match ? { cell: [Number(match[1]), Number(match[2])] } : undefined;
}

/** A list or text box's items, in reading order; undefined for other elements. */
export function listItemsOf(node: SlideNode): readonly ListItem[] | undefined {
  if (node.kind === 'list') return node.items;
  if (node.kind === 'textbox') return node.blocks.flatMap((block) => (block.kind === 'list' ? block.items : []));
  return undefined;
}

const plain = (text: string): string => text.replace(/\s+/g, ' ').trim();

interface PartInfo {
  /** `List item 2`, `Row 1, column 3`. */
  name: string;
  text: string;
  location: JsonRecord;
}

/** What an anchor's item or cell names on `node`, or null when it no longer exists there. */
function partOf(node: SlideNode, anchor: SlideAnchor): PartInfo | null {
  if (anchor.item !== undefined) {
    const item = listItemsOf(node)?.[anchor.item];
    if (!item) return null;
    return { name: uiFormat`List item ${anchor.item + 1}`, text: plain(runsText(item.runs)), location: { listItem: anchor.item + 1 } };
  }
  if (anchor.cell !== undefined && node.kind === 'table') {
    const [row, col] = anchor.cell;
    const cell = node.rows[row]?.cells[col];
    if (!cell) return null;
    return { name: uiFormat`Row ${row + 1}, column ${col + 1}`, text: plain(runsText(cell.runs)), location: { cell: { row: row + 1, column: col + 1 } } };
  }
  return null;
}

/** Where the element of an anchor is on its slide now; an anchor on no element is on the slide. */
export function anchoredElement(slide: Slide, anchor: SlideAnchor): FoundElement {
  return anchor.el ? findCommented(slide, anchor.el, anchor.print) : { state: 'slide', path: null };
}

/** The path of the element an anchor is on, if it is still on the slide. */
export const anchoredPath = (slide: Slide, anchor: SlideAnchor): NodePath | null => anchoredElement(slide, anchor).path;

/**
 * A short label of an anchor: `Slide 3 › Text "Q3 revenue"`, or with its item
 * or cell `Slide 3 › List item 2 › Ship the beta`. `number` is the slide's place
 * in the deck from 1, or 0 when the slide is gone.
 */
export function describeAnchor(anchor: SlideAnchor, slide: Slide | undefined, number: number): string {
  if (!anchor.slide) return uiText('Whole deck');
  const head = number > 0 ? uiFormat`Slide ${number}` : uiText('Deleted slide');
  if (!slide) return head;
  const path = anchoredPath(slide, anchor);
  const node = path ? nodeAt(slide, path) : undefined;
  if (node) {
    const part = partOf(node, anchor);
    if (part) return part.text ? withinLabelBytes(`${head} › ${part.name} › ${shortText(part.text)}`) : `${head} › ${part.name}`;
    return withinLabelBytes(`${head} › ${nodeLabel(node, LABEL_TEXT)}`);
  }
  if (anchor.w !== undefined) return uiFormat`${head} \u203a Area`;
  return head;
}

/** Location details the agent reads alongside the label (`slideIndex` from 1, or 0 when the slide is gone). */
export function anchorLocation(anchor: SlideAnchor, slide: Slide | undefined, slideIndex: number): JsonRecord {
  const location: JsonRecord = {};
  if (anchor.slide) {
    location.slideId = anchor.slide;
    location.slideIndex = slideIndex;
  }
  const path = slide ? anchoredPath(slide, anchor) : null;
  // By the name it has now; one that is gone has none (its old place may be another element's).
  const element = slide ? path && contextId(slide, path) : anchor.el;
  if (element) location.element = element;
  if (anchor.x !== undefined && anchor.y !== undefined) location.point = { x: anchor.x, y: anchor.y };
  if (anchor.w !== undefined && anchor.h !== undefined) location.size = { w: anchor.w, h: anchor.h };
  const node = slide && path ? nodeAt(slide, path) : undefined;
  const part = node ? partOf(node, anchor) : null;
  if (part) Object.assign(location, part.location, part.text ? { text: shortText(part.text) } : {});
  return location;
}

/**
 * The anchor of an element, with an optional point, area, and the item or cell
 * the point lands on. The item or cell is kept only when the element has a
 * name of its own that leads back to it and the part exists there. With the
 * element's box as drawn, the point is also kept as its share of it. An element
 * without an id is kept with its print, by which it is found on a slide that
 * was written anew.
 */
export function makeAnchor(slide: Slide, path: NodePath | null, point?: { x: number; y: number }, area?: { w: number; h: number }, part?: AnchorPart, box?: Rect): SlideAnchor {
  const anchor: SlideAnchor = { slide: slide.id };
  const el = path ? commentElementId(slide, path) : null;
  const named = el ? resolveContextId(slide, el) : null;
  if (el) anchor.el = el;
  const print = named && elementPrint(slide, named.path);
  if (print) anchor.print = print;
  if (point) {
    anchor.x = Math.round(point.x);
    anchor.y = Math.round(point.y);
    if (el && box) anchor.at = shareOf(box, point);
  }
  if (area) {
    anchor.w = Math.round(area.w);
    anchor.h = Math.round(area.h);
  }
  if (part && path) {
    const node = nodeAt(slide, path);
    const exact = named !== null && !named.cell && samePath(named.path, path);
    const candidate: SlideAnchor = 'item' in part ? { item: part.item } : { cell: [part.cell[0], part.cell[1]] };
    if (exact && node && partOf(node, candidate)) Object.assign(anchor, candidate);
  }
  return anchor;
}
