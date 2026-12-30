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

/** The master's list of styles for a placeholder of this type. Text outside the placeholders has none of its own there. */
function masterStyle(master: Document | undefined, role: string | undefined): Element | null {
  if (!master || !role) return null;
  if (role === 'title' || role === 'ctrTitle') return firstByLocal(master, 'titleStyle');
  return firstByLocal(master, ['cell', 'dt', 'ftr', 'sldNum', 'hdr'].includes(role) ? 'otherStyle' : 'bodyStyle');
}

/**
 * What a level of a shape's text looks like, the nearest description first. `role` is the type of its placeholder, or
 * `cell` for the words of a table.
 */
export function textLevels(shapes: ShapeChain, master: Document | undefined, role: string | undefined, level = 1): Element[] {
  const lists = shapes.map((shape) => {
    const body = bodyOf(shape);
    return body && localChildren(body, 'lstStyle')[0];
  });
  return [...lists, masterStyle(master, role)].flatMap((list) => (list ? localChildren(list, `lvl${level}pPr`) : []));
}

/** The level of a paragraph in its outline, from 1. */
export const levelOf = (paragraph: Element | undefined): number => 1 + (Number(paragraph?.getAttribute('lvl')) || 0);

/** What the nearest of some levels says of its words, in `read`. */
export function fromLevels<T>(levels: readonly Element[], read: (words: Element) => T | null | undefined): T | undefined {
  for (const level of levels) {
    const words = firstByLocal(level, 'defRPr');
    const said = words && read(words);
    if (said) return said;
  }
  return undefined;
}

/** The size some properties of words state, in points. */
export const pointsOf = (words: Element | null | undefined): number => Math.max(0, Number(words?.getAttribute('sz')) || 0) / 100;

/** The size of words nothing states a size for, in points. */
const USUAL_POINTS = 18;

/** The size in points of words that state none: that of their level, else what `deck`, the presentation, sets all its text in. */
export function sizeByDefault(levels: readonly Element[], deck: Document, level = 1): number {
  const style = localChildren(deck.documentElement, 'defaultTextStyle')[0];
  return fromLevels([...levels, ...(style ? localChildren(style, `lvl${level}pPr`) : [])], pointsOf) ?? USUAL_POINTS;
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

/** A margin in px, or the usual one where `stated` is no number. */
const marginOf = (stated: string | null | undefined, usual: number, scale: number): number => {
  const own = Number(stated || usual);
  return Math.max(0, Math.round((Number.isFinite(own) ? own : usual) * scale));
};

/** The widest margin a table cell takes, in px. */
const CELL_MARGIN = 256;

/** The margins of a table cell as `padding`, and whether they are all as wide as the file says. A cell has those of a text box unless it states its own. */
export function cellPadding(cell: Element | undefined, scale: number): { padding: string; whole: boolean } {
  const sides = ([['marT', 'tIns'], ['marR', 'rIns'], ['marB', 'bIns'], ['marL', 'lIns']] as const)
    .map(([name, usual]) => marginOf(cell?.getAttribute(name), MARGINS[usual], scale));
  return {
    padding: collapseSides(sides.map((side) => px(Math.min(side, CELL_MARGIN))) as [string, string, string, string]),
    whole: sides.every((side) => side <= CELL_MARGIN),
  };
}

/** Reads the seat of a shape's words, each part of it from the nearest shape that states it. `side` is the one their paragraph names. */
export function textSeat(shapes: ShapeChain, levels: readonly Element[], side: Side | undefined, scale: number): TextSeat {
  const props = shapes.flatMap((shape) => {
    const body = bodyOf(shape);
    return body ? localChildren(body, 'bodyPr') : [];
  });
  const said = (name: string): string | undefined => props.map((body) => body.getAttribute(name)).find((value) => value !== null && value !== '') ?? undefined;
  const margin = (name: keyof typeof MARGINS): number => marginOf(said(name), MARGINS[name], scale);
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
