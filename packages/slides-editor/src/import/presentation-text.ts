/** How PowerPoint sets the words of a shape where neither the words nor their paragraph say. */

import { collapseSides, px, type ShapeKind, type ShapeTextInset, type StyleMap } from '@openartifactsai/slides-core';
import { allByLocal, firstByLocal, localChildren } from './presentation-xml.ts';

/** The room a list keeps for its markers, in em of its text. */
const LIST_MARKER_EM = 1.25;
/** The height of a line, in em of its text. */
const LINE_EM = 1.2;

/** A shape, then the placeholders of the layout and the master it takes after. */
export type ShapeChain = ReadonlyArray<Element | null | undefined | false>;

const bodyOf = (shape: ShapeChain[number]): Element | undefined => (shape ? localChildren(shape, 'txBody')[0] : undefined);

/** The master's list of styles for a placeholder of this type. Other text has none of its own there. */
function masterStyle(master: Document | undefined, role: string | undefined): Element | null {
  if (!master || !role) return null;
  if (role === 'title' || role === 'ctrTitle') return firstByLocal(master, 'titleStyle');
  return ['body', 'subTitle', 'obj'].includes(role) ? firstByLocal(master, 'bodyStyle') : null;
}

/** What the first level of a shape's text looks like, the nearest description first. `role` is the type of its placeholder. */
export function firstLevels(shapes: ShapeChain, master: Document | undefined, role: string | undefined): Element[] {
  const lists = shapes.map((shape) => {
    const body = bodyOf(shape);
    return body && localChildren(body, 'lstStyle')[0];
  });
  return [...lists, masterStyle(master, role)].flatMap((list) => (list ? localChildren(list, 'lvl1pPr') : []));
}

/** Whether the words of a shape are bold where they do not say so themselves. */
export function boldByDefault(shape: Element, levels: readonly Element[]): boolean {
  const words = bodyOf(shape);
  if (words && allByLocal(words, 'rPr').some((run) => /^(0|false)$/.test(run.getAttribute('b') ?? ''))) return false;
  for (const level of levels) {
    const said = firstByLocal(level, 'defRPr')?.getAttribute('b');
    if (said) return said === '1' || said === 'true';
  }
  return false;
}

export type Side = 'left' | 'center' | 'right' | 'justify';

const SIDES: Readonly<Record<string, Side>> = { l: 'left', ctr: 'center', r: 'right', just: 'justify', dist: 'justify' };

/** The side `algn` of a paragraph, or of a level of a list, puts the words at. */
export function sideOf(paragraph: Element | null | undefined): Side | undefined {
  return SIDES[paragraph?.getAttribute('algn') ?? ''];
}

/** Where the words of a shape stand in the rectangle that holds them. */
export interface TextSeat {
  anchor: 'start' | 'center' | 'end';
  /** What stays free around them, in px: top, right, bottom, left. */
  margins: [number, number, number, number];
  side: Side;
  /** Lines break only where the author broke them. */
  unbroken: boolean;
  /** Words that do not fit keep their size and run over the box, as in PowerPoint. */
  runsOver: boolean;
}

/** PowerPoint's own margins, a tenth of an inch at the sides and half as much above and below. */
const MARGINS = { tIns: 45720, rIns: 91440, bIns: 45720, lIns: 91440 };

/** Reads the seat of a shape's words, each part of it from the nearest shape that states it. `side` is the one their paragraph names. */
export function textSeat(shapes: ShapeChain, levels: readonly Element[], side: Side | undefined, scale: number): TextSeat {
  const props = shapes.flatMap((shape) => {
    const body = bodyOf(shape);
    return body ? localChildren(body, 'bodyPr') : [];
  });
  const said = (name: string): string | undefined => props.map((body) => body.getAttribute(name)).find((value) => value !== null && value !== '') ?? undefined;
  const margin = (name: keyof typeof MARGINS): number => {
    const own = Number(said(name) ?? MARGINS[name]);
    return Math.max(0, Math.round((Number.isFinite(own) ? own : MARGINS[name]) * scale));
  };
  const anchor = said('anchor');
  const fit = props.flatMap((body) => localChildren(body)).find((child) => ['noAutofit', 'normAutofit', 'spAutoFit'].includes(child.localName))?.localName;
  const words = bodyOf(shapes[0]);
  const single = !words || localChildren(words, 'p').length < 2;
  const named = side ?? levels.map(sideOf).find(Boolean) ?? 'left';
  return {
    anchor: anchor === 'ctr' ? 'center' : anchor === 'b' ? 'end' : 'start',
    margins: [margin('tIns'), margin('rIns'), margin('bIns'), margin('lIns')],
    side: named === 'left' && single && /^(?:1|true)$/.test(said('anchorCtr') ?? '') ? 'center' : named,
    unbroken: said('wrap') === 'none',
    // PowerPoint lets words that stand lower run over the top as well. Here they would only run over the bottom, so they
    // shrink, except in a box made to their height: that one is off by a hair at most.
    runsOver: fit === 'spAutoFit' || (fit !== 'normAutofit' && anchor !== 'ctr' && anchor !== 'b'),
  };
}

/** The part of a shape that holds its words, as the free share of its box in %: top, right, bottom, left. */
const WORD_AREAS: Partial<Record<ShapeKind, [number, number, number, number]>> = {
  ellipse: [14.65, 14.65, 14.65, 14.65], diamond: [25, 25, 25, 25],
  'arrow-right': [25, 20, 25, 0], 'arrow-left': [25, 0, 25, 20], 'arrow-up': [20, 25, 0, 25], 'arrow-down': [0, 25, 20, 25],
};

type Box = { w: number; h: number };

/** `margins` brought down where they would leave no room for a line of `size` px or for one of its letters. */
function marginsWithin([top, right, bottom, left]: TextSeat['margins'], room: Box, size: number): TextSeat['margins'] {
  const across = Math.min(1, Math.max(0, room.w - size) / (left + right || 1));
  const down = Math.min(1, Math.max(0, room.h - LINE_EM * size) / (top + bottom || 1));
  return [Math.floor(top * down), Math.floor(right * across), Math.floor(bottom * down), Math.floor(left * across)];
}

/** The place of words written straight into a box with a `border` and round corners of `radius` px. */
export function boxSeatStyle(seat: TextSeat, box: Box, look: { size: number; border: number; radius: number; list: boolean }): StyleMap {
  // The words keep clear of the round corners, and PowerPoint measures from the edge its line runs along.
  const corner = Math.round(look.radius * (1 - Math.SQRT1_2));
  const [top, right, bottom, left] = seat.margins.map((margin) => Math.max(0, margin + corner - look.border)) as TextSeat['margins'];
  // A line that never breaks may run over the margin it does not start from.
  const [near, far] = !seat.unbroken ? [left, right]
    : seat.side === 'right' ? [0, right] : seat.side === 'center' ? [Math.max(0, left - right), Math.max(0, right - left)] : [left, 0];
  const inside = { w: box.w - 2 * look.border, h: box.h - 2 * look.border };
  const sides = marginsWithin([top, far, bottom, near], inside, look.size);
  if (look.list) sides[3] += Math.round(LIST_MARKER_EM * look.size);
  return {
    ...(sides.some(Boolean) ? { padding: collapseSides(sides.map(px) as [string, string, string, string]) } : {}),
    ...(seat.anchor === 'start' ? {} : { 'align-content': seat.anchor }),
    ...(seat.side === 'left' ? {} : { 'text-align': seat.side }),
    ...(seat.unbroken ? { 'white-space': 'nowrap' } : {}),
  };
}

/** The place of the words of a shape that is not a box: a rectangle inside it, in % of its size. */
export function shapeSeat(seat: TextSeat, kind: ShapeKind, box: Box, size: number): { textInset: ShapeTextInset; style: StyleMap } {
  const area = WORD_AREAS[kind] ?? [0, 0, 0, 0];
  const free = seat.margins.map((margin, i) => area[i]! / 100 * (i % 2 ? box.w : box.h) + margin) as TextSeat['margins'];
  const [top, right, bottom, left] = marginsWithin(free, box, size)
    .map((side, i) => Math.round(1e4 * side / (i % 2 ? box.w : box.h)) / 100) as TextSeat['margins'];
  return {
    textInset: { top, right, bottom, left },
    // Words in a shape are centered both ways unless told otherwise.
    style: {
      ...(seat.anchor === 'center' ? {} : { 'align-content': seat.anchor }),
      'text-align': seat.side,
      ...(seat.unbroken ? { 'white-space': 'nowrap' } : {}),
    },
  };
}
