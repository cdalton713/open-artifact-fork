/**
 * Where a picked layer stands on the picture and how a drag on its frame changes that: moving it, scaling it from a
 * corner, stretching it from a side and turning it. All in film pixels; a layer's own move is in its own units, which
 * `per` turns into film pixels.
 */

import { MAX_RETOUCH_MOVE, TALL_BOUNDS, TEXT_ALIGNS, type RetouchProperty } from '@openartifactsai/motion-core';
import type { LayerPlace, LayerPoint, LayerRow, LayerWrap } from '@openartifactsai/motion-stage/protocol';

export interface FilmSize {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What a person can set of where a layer stands. */
export interface Stand {
  wide?: number;
  by: LayerPoint;
  size: number;
  tall: number;
  turn: number;
}

/** A layer's place as the frame draws it, and which of its handles work. */
export interface Placed extends Omit<LayerPlace, 'whole'> {
  box: Rect;
  wrap?: LayerWrap & { whole: Rect };
  wide?: number;
  moves: boolean;
  scales: boolean;
  stretches: boolean;
  turns: boolean;
}

export type Corner = 'nw' | 'ne' | 'sw' | 'se';
export type Side = 'n' | 'e' | 's' | 'w';
export type Handle = Corner | Side;
/** What a press on the frame takes hold of. */
export type Grip = 'move' | 'turn' | Handle;

export const CORNERS: readonly Corner[] = ['nw', 'ne', 'sw', 'se'];
export const SIDES: readonly Side[] = ['n', 'e', 's', 'w'];
export const isSide = (grip: Grip): grip is Side => grip.length === 1;

/** How far a scale can be set by hand. */
export const SCALE_RANGE = [0.25, 3] as const;
/** How much of a box (or of the picture, if smaller) must stay on the picture when it is moved. */
export const KEEP_ON_PICTURE = 0.1;

/** `value` kept between `low` and `high`; where `high` is under `low`, `low` wins. */
export const keepBetween = (value: number, low: number, high: number): number => Math.max(low, Math.min(value, Math.max(low, high)));

/** A move in a layer's own units, as finely as one of them shows on the picture. */
export function roundMove(value: number, per: number): number {
  const scale = Math.abs(per);
  const steps = scale >= 15 ? 100 : scale >= 1.5 ? 10 : 1;
  return keepBetween(Math.round(value * steps) / steps, -MAX_RETOUCH_MOVE, MAX_RETOUCH_MOVE) || 0;
}

export const writeMove = (by: LayerPoint): string => `${by.x} ${by.y}`;

export function readMove(text: string): LayerPoint {
  const [x = '0', y = '0'] = text.split(' ');
  return { x: Number(x), y: Number(y) };
}

/** Where the near edge of a box `length` long may go on a picture `span` long. */
export function moveRoom(length: number, span: number): [number, number] {
  const keep = KEEP_ON_PICTURE * Math.min(length, span);
  return [keep - length, span - keep];
}

/** A scale as set by hand: to the hundredth (`fine`: ten-thousandth), within the range or the scale it has now. */
export function keepScale(stand: Stand, size: number, fine = false): number {
  const steps = fine ? 1e4 : 100;
  return keepBetween(Math.round(size * steps) / steps, Math.min(SCALE_RANGE[0], stand.size), Math.max(SCALE_RANGE[1], stand.size));
}

const keepTall = (tall: number): number => keepBetween(Math.round(tall * 1000) / 1000, TALL_BOUNDS[0], TALL_BOUNDS[1]);

/** A box that runs off the picture's edge keeps the part of the whole that does. */
function reachEdges(box: Rect, whole: Rect, film: FilmSize): Rect {
  const left = box.x < 1 ? Math.min(box.x, whole.x) : box.x;
  const top = box.y < 1 ? Math.min(box.y, whole.y) : box.y;
  const right = box.x + box.w > film.width - 1 ? Math.max(box.x + box.w, whole.x + whole.w) : box.x + box.w;
  const bottom = box.y + box.h > film.height - 1 ? Math.max(box.y + box.h, whole.y + whole.h) : box.y + box.h;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** Where a row stands, for its frame; null where it can be neither moved nor scaled. */
export function placedOf(row: LayerRow, film: FilmSize): Placed | null {
  const look = row.look;
  const seen = row.wordsBox ?? row.box;
  if (look?.place === undefined || seen === null) return null;
  const { whole, ...rest } = look.place;
  const moves = (look.move ?? null) !== null;
  const scales = look.size !== null;
  if (!moves && !scales) return null;
  const [x, y, w, h] = seen;
  const wrap = look.wrap;
  let edges = whole;
  let pivot = rest.pivot;
  if (wrap) {
    const unit = whole.w / wrap.own;
    const [left, right] = wrap.inset;
    edges = { ...whole, x: whole.x + unit * left, w: whole.w - unit * (left + right) };
    if (look.each) pivot = { x: whole.x + wrap.side * whole.w, y: rest.pivot.y };
  }
  const placed: Placed = {
    ...rest,
    pivot,
    box: rest.turn !== 0 ? whole : reachEdges({ x, y, w, h }, edges, film),
    moves,
    scales,
    stretches: (look.tall ?? null) !== null,
    turns: (look.turn ?? null) !== null,
  };
  if (wrap) {
    const change = (pivot.x - rest.pivot.x) / rest.per.x * ((look.size ?? rest.size) / rest.size);
    placed.wrap = {
      ...wrap, whole,
      origin: wrap.origin + change / wrap.own,
      inset: rest.turn ? [0, 0] : wrap.inset,
    };
    if (wrap.px !== undefined) placed.wide = wrap.px;
  }
  return placed;
}

/** What a property is now: being dragged, else set by hand, else null. */
export type ReadValue = (property: 'wide' | 'move' | 'size' | 'tall' | 'turn') => string | number | null;

/** Where a row stands now, from what is dragged or set by hand, else as the film draws it. */
export function standOf(row: LayerRow, placed: Placed, read: ReadValue): Stand {
  const num = (property: 'size' | 'tall' | 'turn', fallback: number): number => {
    const value = read(property);
    return typeof value === 'number' ? value : fallback;
  };
  const move = read('move');
  const width = placed.wrap ? read('wide') : null;
  return {
    ...(typeof width === 'string' && width.includes(' ') && { wide: parseInt(width, 10) }),
    by: placed.moves ? readMove(typeof move === 'string' ? move : '0 0') : placed.by,
    size: placed.scales ? num('size', row.look?.size ?? placed.size) : placed.size,
    tall: placed.stretches ? num('tall', 1) : placed.tall,
    turn: placed.turns ? num('turn', 0) : placed.turn,
  };
}

const grownBy = (placed: Placed, stand: Stand): LayerPoint => ({
  x: stand.size / placed.size,
  y: (stand.size * stand.tall) / (placed.size * placed.tall),
});

/** Where a point drawn at the place as read stands once the layer stands at `stand`. */
export function carried(placed: Placed, stand: Stand, point: LayerPoint): LayerPoint {
  const grown = grownBy(placed, stand);
  // Scaled about the pivot by how much the layer grew, then shifted by how far it moved (in drawn units).
  const along = (axis: 'x' | 'y'): number =>
    placed.pivot[axis] + grown[axis] * (point[axis] - placed.pivot[axis]) + placed.per[axis] * (stand.by[axis] - placed.by[axis]);
  return { x: along('x'), y: along('y') };
}

// Change the frame before applying the hand scale. The pivot travels with the text's CSS transform origin.
function lineAt(placed: Placed, { wide }: Stand): Placed {
  const wrap = placed.wrap;
  if (!wrap || wide === undefined || wide === placed.wide) return placed;
  const { whole, own, inset } = wrap;
  const unit = whole.w / own;
  const x = placed.pivot.x + (wide - own) * (wrap.origin - wrap.side) * placed.per.x;
  const left = x + (whole.x - placed.pivot.x) * (wide / own);
  return {
    ...placed,
    box: { ...placed.box, x: left + inset[0] * unit, w: unit * (wide - inset[0] - inset[1]) },
    pivot: { ...placed.pivot, x },
    about: { ...placed.about, x: left + unit * wide / 2 },
  };
}

export const keepRatio = (explicit: boolean | undefined, round: boolean, width: number, height: number): boolean =>
  explicit ?? (round && Math.abs(height - width) < 0.5);

/** Shift constrains an edge. With a lock, Command or Control releases it for this drag. */
export const dragKeepsRatio = (locked: boolean, event: Pick<MouseEvent, 'shiftKey' | 'metaKey' | 'ctrlKey'>): boolean =>
  event.shiftKey || (locked && !event.metaKey && !event.ctrlKey);

export function sidesOf(placed: Placed): readonly Side[] {
  if (!placed.wrap) return placed.stretches ? SIDES : [];
  if (placed.moves || placed.wrap.side === 0.5) return ['e', 'w'];
  return [placed.wrap.side === 0 ? 'e' : 'w'];
}

/** The layer's box, not turned, at `stand`. */
export function boxAt(placement: Placed, stand: Stand): Rect {
  const placed = lineAt(placement, stand);
  const grown = grownBy(placed, stand);
  return { ...carried(placed, stand, placed.box), w: placed.box.w * grown.x, h: placed.box.h * grown.y };
}

/** The point it turns about, at `stand`. */
export function middleAt(placement: Placed, stand: Stand): LayerPoint {
  const placed = lineAt(placement, stand);
  return carried(placed, stand, placed.about);
}

/** A turn as it shows on the picture: a layer mirrored on one axis turns the other way. */
export const shownTurn = (placed: Placed, turn: number): number => (placed.per.x * placed.per.y < 0 ? -turn : turn) || 0;

export function rotate(point: LayerPoint, degrees: number): LayerPoint {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { x: point.x * cos - point.y * sin, y: point.x * sin + point.y * cos };
}

/** A drag on the picture, as it goes along the layer's own (turned) sides. */
export const alongLayer = (placed: Placed, stand: Stand, dx: number, dy: number): LayerPoint => rotate({ x: dx, y: dy }, -shownTurn(placed, stand.turn));

/** The point a fraction across and down the box, turned as the layer is. */
export function pointOnBox(placed: Placed, stand: Stand, across: number, down: number): LayerPoint {
  const box = boxAt(placed, stand);
  const middle = middleAt(placed, stand);
  const turned = rotate({ x: box.x + across * box.w - middle.x, y: box.y + down * box.h - middle.y }, shownTurn(placed, stand.turn));
  return { x: middle.x + turned.x, y: middle.y + turned.y };
}

/** The box round the layer as turned. */
export function turnedBounds(placed: Placed, stand: Stand): Rect {
  const points = [pointOnBox(placed, stand, 0, 0), pointOnBox(placed, stand, 1, 0), pointOnBox(placed, stand, 0, 1), pointOnBox(placed, stand, 1, 1)];
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Some corner of the layer (with a little room) is on the picture. */
export function showsOnPicture(placed: Placed, stand: Stand, film: FilmSize): boolean {
  const box = boxAt(placed, stand);
  const middle = middleAt(placed, stand);
  const room = film.width * 0.015;
  const turn = shownTurn(placed, stand.turn);
  for (const x of [box.x - room, box.x + box.w + room])
    for (const y of [box.y - room, box.y + box.h + room]) {
      const at = rotate({ x: x - middle.x, y: y - middle.y }, turn);
      const px = middle.x + at.x;
      const py = middle.y + at.y;
      if (px > 0 && px < film.width && py > 0 && py < film.height) return true;
    }
  return false;
}

/** The stand that puts the box's top left at (x, y), kept partly on the picture. */
export function moveTo(placed: Placed, stand: Stand, x: number, y: number, film: FilmSize): Stand {
  if (!placed.moves) return stand;
  const box = boxAt(placed, stand);
  const [left, right] = moveRoom(box.w, film.width);
  const [top, bottom] = moveRoom(box.h, film.height);
  return {
    ...stand,
    by: {
      x: roundMove(stand.by.x + (keepBetween(x, left, right) - box.x) / placed.per.x, placed.per.x),
      y: roundMove(stand.by.y + (keepBetween(y, top, bottom) - box.y) / placed.per.y, placed.per.y),
    },
  };
}

/** `next`, moved so the side or corner across from the handle stays where it was at `from`. */
export function holdOpposite(placed: Placed, from: Stand, next: Stand, handle: Handle | '', film: FilmSize): Stand {
  const across = handle.includes('w') ? 1 : handle.includes('e') ? 0 : 0.5;
  const down = handle.includes('n') ? 1 : handle.includes('s') ? 0 : 0.5;
  const was = pointOnBox(placed, from, across, down);
  const now = pointOnBox(placed, next, across, down);
  const box = boxAt(placed, next);
  return moveTo(placed, next, box.x + was.x - now.x, box.y + was.y - now.y, film);
}

/** The stand with a side pulled out to `length` (the box's width or height) from a side handle. */
export function stretchTo(placed: Placed, stand: Stand, side: Side, length: number, film: FilmSize, fine = false, uniform = false): Stand {
  if (placed.wrap) {
    const { whole, own, inset, least, side: anchor } = placed.wrap;
    const unit = whole.w / own * (stand.size / placed.size);
    // Round up to keep a word that exactly fits, allowing for a fractional CSS pixel.
    const width = Math.ceil(Math.min(2 * film.width, length) / unit + inset[0] + inset[1] - 0.01);
    const wide = keepBetween(Math.max(least, width), 1, 9999);
    return holdOpposite(placed, stand, { ...stand, wide }, anchor === 0.5 ? '' : side, film);
  }
  if (!placed.stretches) return stand;
  const box = boxAt(placed, stand);
  if (uniform) return scaleTo(placed, stand, side, stand.size * length / (side === 'n' || side === 's' ? box.h : box.w), film, fine);
  if (side === 'n' || side === 's') {
    const down = keepScale({ ...stand, size: stand.size * stand.tall }, (stand.size * stand.tall * length) / box.h, fine);
    return holdOpposite(placed, stand, { ...stand, tall: keepTall(down / stand.size) }, side, film);
  }
  const size = keepScale(stand, (stand.size * length) / box.w, fine);
  return holdOpposite(placed, stand, { ...stand, size, tall: keepTall((stand.size * stand.tall) / size) }, side, film);
}

/** The scale a corner drag of (dx, dy) along the layer's sides asks for. */
export function cornerScale(placed: Placed, stand: Stand, corner: Corner, dx: number, dy: number): number {
  const box = boxAt(placed, stand);
  const west = corner === 'nw' || corner === 'sw';
  const north = corner === 'nw' || corner === 'ne';
  const grip = { x: west ? box.x : box.x + box.w, y: north ? box.y : box.y + box.h };
  const anchor = placed.moves ? { x: west ? box.x + box.w : box.x, y: north ? box.y + box.h : box.y } : placed.pivot;
  const reach = { x: grip.x - anchor.x, y: grip.y - anchor.y };
  const length = reach.x * reach.x + reach.y * reach.y;
  return length < 1 ? stand.size : stand.size * (1 + (dx * reach.x + dy * reach.y) / length);
}

/** The stand scaled to `size` from a handle, the far side held. */
export function scaleTo(placed: Placed, stand: Stand, handle: Handle, size: number, film: FilmSize, fine = false): Stand {
  return placed.scales ? holdOpposite(placed, stand, { ...stand, size: keepScale(stand, size, fine) }, handle, film) : stand;
}

/** The stand turned to `degrees` as shown on the picture, in whole degrees within -180 and 180. */
export function turnTo(placed: Placed, stand: Stand, degrees: number): Stand {
  if (!placed.turns) return stand;
  const kept = 180 - ((((180 - Math.round(degrees)) % 360) + 360) % 360);
  return { ...stand, turn: shownTurn(placed, kept) };
}

/** A turn snapped: to 15 degrees with `coarse`, else to whole degrees caught by a right angle within 3. */
export function snapTurn(degrees: number, coarse: boolean): number {
  const right = Math.round(degrees / 90) * 90;
  let snapped = coarse ? Math.round(degrees / 15) * 15 : Math.round(degrees);
  if (!coarse && Math.abs(degrees - right) <= 3) snapped = right;
  snapped = ((snapped % 360) + 360) % 360;
  return snapped > 180 ? snapped - 360 : snapped;
}

export const wrapGrowth = (placed: Placed): number => placed.wrap?.side === 0.5 ? 2 : 1;

export function measuredBox(placed: Placed, stand: Stand, measured: Rect | undefined): Rect {
  const box = boxAt(placed, stand);
  if (stand.turn || placed.turn || !measured || stand.wide === undefined || stand.wide === placed.wide) return box;
  return { ...box, y: measured.y, h: measured.h };
}

/** A measured box is useful only where at least two pixels of the line show on each axis. */
export function visibleBox(rect: Rect, film: FilmSize): Rect | null {
  const x = Math.max(rect.x, 0);
  const y = Math.max(rect.y, 0);
  const w = Math.min(rect.w + rect.x, film.width) - x;
  const h = Math.min(rect.h + rect.y, film.height) - y;
  return w >= 2 && h >= 2 ? { x, y, w, h } : null;
}

export type PlaceChange = [RetouchProperty, string | number | null];

/** What a drag of `what` writes: a turn alone, or the scale (and stretch) with the move that keeps the far side. */
export function changesOf(placed: Placed, what: 'move' | 'size' | 'tall' | 'turn', stand: Stand): PlaceChange[] {
  if (what === 'turn') return [['turn', stand.turn]];
  const out: PlaceChange[] = [];
  if (what === 'tall' && placed.wrap) {
    if (stand.wide !== undefined) out.push(['wide', stand.wide + ' ' + TEXT_ALIGNS[2 * placed.wrap.side]]);
  } else {
    if (what === 'tall') out.push(['tall', stand.tall]);
    if (what !== 'move') out.push(['size', stand.size]);
  }
  if (placed.moves) out.push(['move', writeMove(stand.by)]);
  return out;
}

/** The property a grip writes. */
export const gripWrites = (grip: Grip, uniform = false): 'move' | 'size' | 'tall' | 'turn' => (grip === 'move' || grip === 'turn' ? grip : isSide(grip) && !uniform ? 'tall' : 'size');

/** How far a drag goes out from the box at a handle (out is positive). */
export function outward(handle: Handle, dx: number, dy: number): number {
  let out = 0;
  for (const edge of handle) {
    if (edge === 'e' || edge === 'w') out += edge === 'e' ? dx : -dx;
    else out += edge === 's' ? dy : -dy;
  }
  return out;
}
