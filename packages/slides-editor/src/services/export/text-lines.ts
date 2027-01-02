/**
 * Where a PowerPoint file puts the lines of a text so that they come out
 * where the browser drew them. Pure, in px of the text's own element.
 */

import type { Rect } from './css.ts';
import { MOST_SPACING, type Box, type Paragraph, type TextBody } from './ooxml.ts';

/** How far each side of a text moves inward; a negative side reaches out. */
export type Edges = TextBody['inset'];

export const NO_EDGES: Edges = { l: 0, t: 0, r: 0, b: 0 };
const SIDES = ['l', 't', 'r', 'b'] as const;

export function addEdges(edges: Edges, more: Partial<Edges>): Edges {
  const sum = { ...edges };
  for (const side of SIDES) sum[side] += more[side] ?? 0;
  return sum;
}

/** Edges that never reach out: what a shape can keep around its label. */
export function withinEdges(edges: Edges): Edges {
  const kept = { ...edges };
  for (const side of SIDES) if (kept[side] < 0) kept[side] = 0;
  return kept;
}

/** The line height of a font that names none, as a multiple of its size: what 100% line spacing stands for. */
const NATURAL_LINE = 1.2;
/** The browser sets letters around the middle of a line, with their baseline this far below it, in font sizes. */
const BASELINE_DROP = 0.3465;
/** PowerPoint sets the baseline of a line of exact height at this share of it. */
const OFFICE_BASELINE = 0.8;
/** The line height, in font sizes, at which both put the baseline in the same place. */
export const LEVEL_LINE = 1.155;
/** Font sizes a baseline may be off by before the text is moved. */
const UNSEEN = 0.02;

export interface SeatedLines {
  lineHeight: number;
  /** What the top and bottom of the text move by. */
  t: number;
  b: number;
}

/**
 * The line height and place that keep the first baseline of a text where the browser has it. `room` is what is free
 * above and below, all of it unless set. A text of one line takes the height at which nothing is off, where that fits.
 */
export function seatLines(lineHeight: number, size: number, oneLine: boolean, room: { t: number; b: number } = { t: Infinity, b: Infinity }): SeatedLines {
  const lines = Math.min(lineHeight, MOST_SPACING) / size;
  const drop = (lineHeight / size / 2 + BASELINE_DROP - OFFICE_BASELINE * lines) * size;
  if (Math.abs(drop) <= UNSEEN * size) return { lineHeight, t: 0, b: 0 };
  const level = LEVEL_LINE * size;
  const spare = (lineHeight - level) / 2;
  if (oneLine && (spare < 0 || room.t < -drop) && spare + Math.min(room.t, room.b) >= 0) return { lineHeight: level, t: spare, b: spare };
  const moved = Math.min(room.b, Math.max(-room.t, drop));
  return { lineHeight, t: moved, b: -moved };
}

/**
 * A text with its first line seated, and what the sides of its box move by for that. `oneLine` is a text whose only
 * line has room in its box. Spacing in multiples is left to the fonts, and a line that runs down has its middle kept.
 */
export function seatText(body: TextBody, oneLine: boolean, room?: { t: number; b: number }): { body: TextBody; edges: Edges } {
  const [first, ...others] = body.paragraphs;
  if (!first?.lineHeight || first.lineSpacing) return { body, edges: NO_EDGES };
  if (body.vert) {
    if (!oneLine) return { body, edges: NO_EDGES };
    const level = LEVEL_LINE * first.endSize;
    const spare = (first.lineHeight - level) / 2;
    return { body: { ...body, paragraphs: [{ ...first, lineHeight: level }] }, edges: { ...NO_EDGES, l: spare, r: spare } };
  }
  const { lineHeight, t, b } = seatLines(first.lineHeight, first.endSize, oneLine, room);
  return { body: lineHeight === first.lineHeight ? body : { ...body, paragraphs: [{ ...first, lineHeight }, ...others] }, edges: { ...NO_EDGES, t, b } };
}

/** Line spacing in multiples of the font's own, so that a line with larger words in it grows with them. */
export function inMultiples(paragraph: Paragraph): Paragraph {
  const { lineHeight, endSize } = paragraph;
  return lineHeight ? { ...paragraph, lineSpacing: lineHeight / endSize / NATURAL_LINE } : paragraph;
}

/** A paragraph of a text box: one with words of another size than its own, or a formula, takes its spacing in multiples. */
export function ownSpacing(paragraph: Paragraph): Paragraph {
  const mixed = paragraph.runs.some((run) => run.math || (!run.lineBreak && !run.aside && Math.abs(run.size - paragraph.endSize) > 0.01));
  return mixed ? inMultiples(paragraph) : paragraph;
}

/** The paragraphs of a table cell: spacing goes in multiples throughout once any words are larger than the cell's. */
export function cellSpacing(paragraphs: Paragraph[], size: number): Paragraph[] {
  return paragraphs.some(({ runs }) => runs.some((run) => !run.aside && run.size > size + 0.01)) ? paragraphs.map(inMultiples) : paragraphs;
}

/** Where the lines of a text start whose `text-indent` moves its first one, or with `hanging` all the others. */
export function firstLine(textIndent: string, width: number): Pick<Paragraph, 'marginLeft' | 'hanging'> {
  const value = Number.parseFloat(textIndent) || 0;
  const indent = textIndent.includes('%') ? (value * width) / 100 : value;
  if (!indent) return {};
  return textIndent.includes('hanging') ? { marginLeft: indent, hanging: indent } : { hanging: -indent };
}

/**
 * Lets first lines and markers that hang out past the start of the text stand inside it, as PowerPoint has no room
 * for them there: the words move in, and `out` is how far the start of the text must reach out to put them back.
 */
export function holdHanging(paragraphs: Paragraph[]): { paragraphs: Paragraph[]; out: number } {
  const out = Math.max(0, ...paragraphs.map(({ hanging = 0, marginLeft = 0 }) => hanging - marginLeft));
  if (!out) return { paragraphs, out };
  return {
    out,
    paragraphs: paragraphs.map((p) => ({ ...p, marginLeft: (p.marginLeft ?? 0) + out, tabs: p.tabs?.map((stop) => ({ ...stop, at: stop.at + out })) })),
  };
}

/** The tab stops a file can keep: those of words that start at the left and run across, within their column. */
export function keptTabs({ tabs, align = 'l' }: Paragraph, column: number, vertical: boolean): Paragraph['tabs'] {
  if (vertical || align === 'ctr' || align === 'r') return undefined;
  const kept = tabs?.filter(({ at }) => at <= column);
  return kept?.length ? kept : undefined;
}

/** The columns of a text; the gap gives up what the markers of a list hang into. An unnamed gap is the font size. */
export function textColumns({ columnCount, columnGap, fontSize }: Pick<CSSStyleDeclaration, 'columnCount' | 'columnGap' | 'fontSize'>, hanging: number): TextBody['columns'] {
  const count = Number.parseInt(columnCount, 10);
  const gap = Number.parseFloat(columnGap === 'normal' ? fontSize : columnGap) || 0;
  return count > 1 ? { count, gap: Math.max(0, gap - hanging) } : undefined;
}

/** The side the lines of a text stand to; undefined when they differ. */
export function commonSide(paragraphs: readonly Paragraph[]): 'l' | 'ctr' | 'r' | undefined {
  const sides = new Set(paragraphs.map(({ align }) => (align === 'ctr' || align === 'r' ? align : 'l')));
  return sides.size === 1 ? [...sides][0] : undefined;
}

/** Room to spare at the sides, as office letters run wider than the browser's: on the side the lines do not start from. */
export function sideRoom(side: 'l' | 'ctr' | 'r', extra: number): Pick<Edges, 'l' | 'r'> {
  if (side === 'ctr') return { l: -extra / 2, r: -extra / 2 };
  return side === 'r' ? { l: -extra, r: 0 } : { l: 0, r: -extra };
}

/** A box with its sides moved, turned as it was. */
export function moveEdges(box: Box, { l, t, r, b }: Edges): Box {
  const turn = ((box.rot ?? 0) * Math.PI) / 180;
  const across = (l - r) / 2;
  const down = (t - b) / 2;
  const w = Math.max(0, box.w - l - r);
  const h = Math.max(0, box.h - t - b);
  const cx = box.x + box.w / 2 + across * Math.cos(turn) - down * Math.sin(turn);
  const cy = box.y + box.h / 2 + across * Math.sin(turn) + down * Math.cos(turn);
  return { ...box, x: cx - w / 2, y: cy - h / 2, w, h };
}

const times = <T extends number | undefined>(value: T, by: number): T => (value === undefined ? value : value * by) as T;

export const scaleEdges = ({ l, t, r, b }: Edges, across: number, down: number): Edges => ({ l: l * across, t: t * down, r: r * across, b: b * down });

const scaleParagraph = (p: Paragraph, by: number): Paragraph => ({
  ...p,
  runs: p.runs.map((run) => ({ ...run, size: run.size * by, spacing: times(run.spacing, by), outline: run.outline && { ...run.outline, width: run.outline.width * by } })),
  lineHeight: times(p.lineHeight, by),
  spaceBefore: times(p.spaceBefore, by),
  spaceAfter: times(p.spaceAfter, by),
  marginLeft: times(p.marginLeft, by),
  marginRight: times(p.marginRight, by),
  hanging: times(p.hanging, by),
  tabs: p.tabs?.map((stop) => ({ ...stop, at: stop.at * by })),
  endSize: p.endSize * by,
});

/** The words of an element drawn at another scale. */
export function scaleText(body: TextBody, across: number, down: number): TextBody {
  if (across === 1 && down === 1) return body;
  return {
    ...body,
    paragraphs: body.paragraphs.map((p) => scaleParagraph(p, across)),
    inset: scaleEdges(body.inset, across, down),
    columns: body.columns && { ...body.columns, gap: body.columns.gap * across },
  };
}

/** How a text runs: across the page, or down it from the right or the left. */
export type Flow = TextBody['vert'];

export function flowOf(writingMode: string): Flow {
  if (writingMode === 'vertical-rl') return 'eaVert';
  return writingMode === 'vertical-lr' ? 'mongolianVert' : undefined;
}

/** The side the lines of a text start from. */
export function startSide(flow: Flow, rtl: boolean): keyof Edges {
  if (flow) return 't';
  return rtl ? 'r' : 'l';
}

/**
 * How many lines a text takes: its boxes, given by their middles, counted along the way its lines follow each other
 * however far it is turned. A box starts a new line when it is more than `half` a line past the one before.
 */
export function countRows(middles: ReadonlyArray<readonly [x: number, y: number]>, degrees: number, flow: Flow, half: number): number {
  const quarter = flow === 'eaVert' ? 90 : flow ? -90 : 0;
  const turn = ((degrees + quarter) * Math.PI) / 180;
  const depths = middles.map(([x, y]) => y * Math.cos(turn) - x * Math.sin(turn)).sort((a, b) => a - b);
  return depths.filter((depth, i) => i === 0 || depth - depths[i - 1]! > half).length;
}

/** Where a text stands in its element: along `align-content`, or in a flex box along the axis its lines follow. */
export function anchorOf(style: Pick<CSSStyleDeclaration, 'display' | 'flexDirection' | 'alignItems' | 'justifyContent' | 'alignContent'>): TextBody['anchor'] {
  const flex = style.display.includes('flex');
  const value = !flex ? style.alignContent : style.flexDirection.startsWith('row') ? style.alignItems : style.justifyContent;
  if (value.endsWith('end')) return 'b';
  if (!value || value.endsWith('start') || value === 'normal' || value === 'stretch' || (flex && value === 'space-between')) return 't';
  return 'ctr';
}

/**
 * The room around the words of a cell that stand beside a picture, `words` being where they were drawn in it. They stay
 * clear of the picture on the side they start from, and keep `free` on the others, as office letters run wider.
 */
export function besidePicture(cell: { w: number; h: number }, words: Rect, free: Edges, side: 'l' | 'ctr' | 'r' | undefined, stacked: boolean): Edges {
  if (stacked) return { ...free, t: words.y, b: cell.h - words.y - words.h };
  const l = words.x;
  const r = cell.w - words.x - words.w;
  if (side === 'ctr') {
    const reach = Math.max(0, Math.min(l - free.l, r - free.r));
    const spare = Math.min(reach, words.w * 0.05);
    return { ...free, l: l - spare, r: r - spare };
  }
  return side === 'r' ? { ...free, r } : { ...free, l };
}

/** Px past the right edge where a table waits that stood off the slide. */
const ASIDE = 128;

/**
 * PowerPoint shows no table that starts above or left of the slide where it belongs. One partly out there moves to the
 * edge, `moved`; one entirely off the slide goes past the right edge instead, out of sight as before.
 */
export function tablePlace({ x, y, w, h }: Box, slide: { w: number; h: number }): { x: number; y: number; moved: boolean } {
  const outside = x + w <= 0 || y + h <= 0 || x >= slide.w || y >= slide.h;
  const aside = outside && x < slide.w && y < slide.h;
  return { x: Math.max(0, aside ? slide.w + ASIDE : x), y: Math.max(0, y), moved: !outside && (x < 0 || y < 0) };
}
