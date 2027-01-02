/**
 * The small view of a board shown inside another artifact: the open page (or the one place the address names) fitted
 * into a frame as tall as its shape asks for, on a page that scrolls past it. Everything here is pure;
 * `services/inline-view.ts` applies it.
 */

import {
  arrowEndIds,
  boardPageAnchorId,
  boardPages,
  pageAtAddress,
  elementAnchorId,
  elementsWithinBox,
  groupAnchorId,
  isElementLocked,
  pageOf,
  stickerHostPairs,
  type ArrowEnd,
  type BoardContent,
  type BoardElement,
  type ElementId,
  type PageId,
} from '@openartifactsai/whiteboard-core';
import { MAX_ZOOM, MIN_ZOOM, boardToScreen, clampZoom, fitRect, panBy, screenToBoard, zoomAround, type Camera, type Point, type Rect } from './camera.ts';

/* -------------------------------------------------------------------------- */
/* The frame                                                                  */
/* -------------------------------------------------------------------------- */

/** Room left around the content, screen pixels. */
export const INLINE_MARGIN = 48;
/** The fitted view may enlarge a small board up to this. */
export const INLINE_FIT_ZOOM = 2;

/** A whole board's frame is neither flatter nor taller than this, as height over width. */
const FLATTEST = 0.45;
const TALLEST = 0.75;

/**
 * The shape (height over width) a frame takes for its content; `undefined` when there is nothing to go by.
 * `place`: the content is one place on the board, shown in its own shape.
 */
export function frameShape(content: Rect | undefined, place: boolean): number | undefined {
  if (content === undefined || content.w <= 0) return undefined;
  const shape = content.h / content.w;
  return place ? shape : Math.min(TALLEST, Math.max(FLATTEST, shape));
}

/** A tall selection can fit a narrower card. Express the clearance in frame widths so it survives scaling. */
export function tallPart(shape: number, width: number, height: number) {
  if (shape <= TALLEST || width <= 1 || height <= 1) return;
  const margin = INLINE_MARGIN * 2;
  return { shape, across: margin / width, room: (height - margin) / width };
}

/** The view that shows all of the content, centered. */
export function fitInline(content: Rect, width: number, height: number): Camera {
  return fitRect(content, width, height, { padding: INLINE_MARGIN, maxZoom: INLINE_FIT_ZOOM });
}

/** The share of the view that keeps showing the board, however far it is moved. */
const KEPT_SHARE = 0.5;

/** Moves a view back until the content fills half of it, or shows whole when it is smaller; the same object when it already does. */
export function holdInFrame(camera: Camera, content: Rect, width: number, height: number): Camera {
  const hold = (at: number, start: number, size: number, span: number): number => {
    const kept = Math.min(size, span * KEPT_SHARE);
    const first = start - (span - kept);
    const last = start + (size - kept);
    if (at < first) return first;
    return at > last ? last : at;
  };
  const x = hold(camera.x, content.x, content.w, width / camera.zoom);
  const y = hold(camera.y, content.y, content.h, height / camera.zoom);
  return x === camera.x && y === camera.y ? camera : { x, y, zoom: camera.zoom };
}

/* -------------------------------------------------------------------------- */
/* Whose gesture it is                                                        */
/* -------------------------------------------------------------------------- */

/** How much a press of a zoom button or key zooms. */
export const INLINE_ZOOM_STEP = 1.25;
/** How far an arrow key moves the view, screen pixels. */
const KEY_PAN = 96;
/** A press that ends within this many pixels of where it began is a click. */
const CLICK_SLOP = 4;

/** Whether turning the wheel zooms the board; otherwise it scrolls the page around it, zoomed in or not. */
export function wheelZoomsBoard(event: { ctrlKey: boolean; metaKey: boolean }): boolean {
  return event.ctrlKey || event.metaKey;
}

/** Whether a drag that starts with this button moves the view. `moved`: the view is not the fitted one. */
export function dragPansBoard(button: number, moved: boolean): boolean {
  return button === 1 || (button === 0 && moved);
}

/** Whether a press let go here is a click, not a drag. */
export function isClick(down: Point, up: Point): boolean {
  return Math.hypot(up.x - down.x, up.y - down.y) <= CLICK_SLOP;
}

/** What a key does to the view. */
export type InlineKeyAction = { kind: 'pan'; dx: number; dy: number } | { kind: 'zoom'; factor: number } | { kind: 'reset' };

const KEY_ACTIONS: Readonly<Record<string, InlineKeyAction>> = {
  ArrowLeft: { kind: 'pan', dx: KEY_PAN, dy: 0 },
  ArrowRight: { kind: 'pan', dx: -KEY_PAN, dy: 0 },
  ArrowUp: { kind: 'pan', dx: 0, dy: KEY_PAN },
  ArrowDown: { kind: 'pan', dx: 0, dy: -KEY_PAN },
  '+': { kind: 'zoom', factor: INLINE_ZOOM_STEP },
  '=': { kind: 'zoom', factor: INLINE_ZOOM_STEP },
  '-': { kind: 'zoom', factor: 1 / INLINE_ZOOM_STEP },
  '0': { kind: 'reset' },
};

/** What a key pressed on the board does; `undefined` leaves it to the page. The arrows scroll the page until the view has moved. */
export function inlineKeyAction(event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean }, moved: boolean): InlineKeyAction | undefined {
  if (event.altKey || event.ctrlKey || event.metaKey || !Object.hasOwn(KEY_ACTIONS, event.key)) return undefined;
  const action = KEY_ACTIONS[event.key]!;
  return action.kind === 'pan' && !moved ? undefined : action;
}

/* -------------------------------------------------------------------------- */
/* Typing in place                                                            */
/* -------------------------------------------------------------------------- */

/** Words drawn smaller than this on screen are zoomed in on to type in them, px. */
const LEGIBLE_TEXT = 10;
/** The size they are typed in at, px. */
const TYPING_TEXT = 15;
/** Room kept around the field being typed in, screen pixels. */
const TYPING_ROOM = 16;

/** Which items a double-click types into: ones with words of their own. */
const WORDED: ReadonlySet<BoardElement['type']> = new Set(['note', 'shape', 'text', 'container', 'table']);

/** Whether a double-click on an item changes its words. */
export function takesTyping(element: BoardElement): boolean {
  if (isElementLocked(element)) return false;
  return WORDED.has(element.type) || (element.type === 'arrow' && element.label !== undefined && element.label !== '');
}

/** How much to zoom in to type words drawn this large on screen; `undefined` when they can be read as they are. */
export function typingZoom(drawnSize: number): number | undefined {
  return drawnSize > 0 && drawnSize < LEGIBLE_TEXT ? TYPING_TEXT / drawnSize : undefined;
}

/** How far to slide what runs from `start` to `end` to clear both edges of a view this long; not at all when it has no room there. */
function slideClear(start: number, end: number, view: number): number {
  const last = view - TYPING_ROOM;
  if (end - start > last - TYPING_ROOM) return 0;
  if (start < TYPING_ROOM) return TYPING_ROOM - start;
  return end > last ? last - end : 0;
}

/** Zooms by `factor` with the screen point `at` staying put, then moves the field (screen pixels, before) clear of the view's edges where it fits. */
export function zoomToField(camera: Camera, factor: number, at: Point, field: Rect, width: number, height: number): Camera {
  const zoomed = zoomAround(camera, clampZoom(camera.zoom * factor, MIN_ZOOM, MAX_ZOOM), at);
  const now = (x: number, y: number): Point => boardToScreen(zoomed, screenToBoard(camera, { x, y }));
  const start = now(field.x, field.y);
  const end = now(field.x + field.w, field.y + field.h);
  return panBy(zoomed, slideClear(start.x, end.x, width), slideClear(start.y, end.y, height));
}

/* -------------------------------------------------------------------------- */
/* What the address shows                                                     */
/* -------------------------------------------------------------------------- */

/** Whether an address shows the whole board or one of its pages, so its other pages can be opened from it. */
export function showsWholePage(hash: string): boolean {
  return hash === '' || hash === '#' || boardPageAnchorId(hash) !== undefined;
}

/** The page of the board an address opens: the one it names, or the one its item or group is on. */
export function pageShownAt(hash: string, whole: Pick<BoardContent, 'elements' | 'paged' | 'pages'>): PageId | undefined {
  const [item] = namedBy(hash, whole.elements);
  if (item) return pageOf(whole, item.id);
  const token = boardPageAnchorId(hash);
  return token === undefined ? undefined : pageAtAddress(token, boardPages(whole), true);
}

/** The items an address names itself: one item, or everything in a group. */
function namedBy(hash: string, elements: readonly BoardElement[]): BoardElement[] {
  const id = elementAnchorId(hash);
  if (id !== undefined) return elements.filter((element) => element.id === id);
  const group = groupAnchorId(hash);
  return group === undefined ? [] : elements.filter((element) => element.groups?.includes(group) === true);
}

/**
 * The items a view of an address shows: what it names with whatever belongs to it (a section's contents, what an arrow
 * joins, the stickers on them, the arrows among them), or `elements` itself when it names nothing there.
 */
export function itemsShownAt(hash: string, elements: readonly BoardElement[]): readonly BoardElement[] {
  const named = namedBy(hash, elements);
  if (named.length === 0) return elements;
  const shown = new Set<ElementId>();
  const areas: Rect[] = [];
  for (const element of named) {
    shown.add(element.id);
    if (element.type === 'arrow') arrowEndIds(element).forEach((end) => shown.add(end));
    if (element.type !== 'container') continue;
    areas.push(element);
    elementsWithinBox(element, elements, undefined, element.id).forEach((id) => shown.add(id));
  }
  const hosts = elements.filter((element) => shown.has(element.id));
  for (const rider of stickerHostPairs(hosts, elements).keys()) shown.add(rider.id);
  const reaches = (end: ArrowEnd): boolean =>
    typeof end === 'string' ? shown.has(end) : areas.some(({ x, y, w, h }) => end[0] >= x && end[0] <= x + w && end[1] >= y && end[1] <= y + h);
  return elements.filter((element) => shown.has(element.id) || (element.type === 'arrow' && reaches(element.from) && reaches(element.to)));
}
