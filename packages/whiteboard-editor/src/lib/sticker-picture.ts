/**
 * A drawn sticker as marks in a 100 × 100 box, the same for the page (SVG)
 * and for exports (canvas). The look is cut paper: flat shapes of colour
 * with no line round them, and under the picture a darker edge that shows
 * below it, the thickness of the paper.
 *
 * - lines with fills (a pictogram): first the darker edges of its shapes,
 *   then each shape in the order written, in its colour. A bare line that
 *   lies on a shape is a detail in dark indigo; one on its own is a thick
 *   line in the drawing's colour, with an edge like a shape;
 * - lines without fills (a doodle): thick lines in its colour over their
 *   edge, its largest closed loop filled pale; dark indigo lines when it
 *   has no colour;
 * - pixels: fuse beads, a round bead a cell with a small hole.
 *
 * A drawing with eyes that can be told (two dark dots side by side, or one
 * near the top) also says which marks are the eyes, so they can look at the
 * pointer (`services/sticker-gaze.ts`).
 */

import { readPathRuns, pixelGridSide, PIXEL_TINT_ORDER, type StickerDrawing, type StickerHue } from '@openartifactsai/whiteboard-core';
import type { Eye, StickerEyes } from './sticker-eyes.ts';

/** A stroked polyline, `[x0, y0, x1, y1, …]`. */
export interface LineMark {
  kind: 'line';
  points: number[];
  color: string;
  width: number;
}

/** A filled outline, nonzero; each ring `[x0, y0, …]`. */
export interface AreaMark {
  kind: 'area';
  rings: number[][];
  color: string;
}

/** Discs of one colour and radius, `[cx, cy]` each. */
export interface DotsMark {
  kind: 'dots';
  dots: [number, number][];
  r: number;
  color: string;
}

export type PictureMark = LineMark | AreaMark | DotsMark;

/** A picture taken apart so its eyes can move: together the two paint what `marks` does, the eyes last. */
export interface PictureGaze {
  /** The picture without its eyes (and what shows where they were). */
  rest: PictureMark[];
  eyes: PictureMark[];
  /** Where the eyes are and how far they go, in the picture's box. */
  where: StickerEyes;
}

/** What a drawn sticker paints. */
export interface StickerPicture {
  kind: 'pictogram' | 'doodle' | 'pixels';
  marks: PictureMark[];
  /** A pixel sticker's second frame, shown while it moves. */
  pose?: PictureMark[];
  /** Its eyes, when it has some that can be told. */
  gaze?: PictureGaze;
}

/** Side of the box marks are in. */
export const PICTURE_BOX = 100;
/** Share of the box a drawing spans, so the rim and the paper's edge fit. */
const DRAWING_SPAN = 0.8;
const PIXEL_MARGIN = 5;

/** How thick the paper is: how far the darker edge shows below a shape. */
export const PAPER_DEPTH = 3.4;
/** Line widths: round a pictogram's shapes (in their own colour) and its bare lines, a detail on a shape, and a doodle's. */
const PICTOGRAM_LINE = 3.6;
const DETAIL_LINE = 3;
const DOODLE_LINE = 3.4;
/** A bare line lies on a shape when this share of its points is inside it. */
const ON_SHAPE_SHARE = 0.6;
/** A bead's radius and its hole's, in cells: beads overlap a little, as fused ones do. */
const BEAD_RADIUS = 0.56;
const BEAD_HOLE = 0.14;

/** Shades of each hue: the colour, its pale tint, and the darker tone of its paper's edge. */
export interface HueShades {
  base: string;
  pale: string;
  dark: string;
}
export const STICKER_HUE_SHADES: Readonly<Record<StickerHue, HueShades>> = {
  vermilion: { base: '#F2683C', pale: '#FFCBB5', dark: '#CF4718' },
  red: { base: '#F2555A', pale: '#FFC2C0', dark: '#CB3039' },
  rose: { base: '#EE5C9A', pale: '#FFC4DC', dark: '#CC3577' },
  ochre: { base: '#FFB224', pale: '#FFE3A2', dark: '#E88A00' },
  green: { base: '#2FB37A', pale: '#B4EBCF', dark: '#118A57' },
  blue: { base: '#3D8BFD', pale: '#BBD9FF', dark: '#1D5FD8' },
  plum: { base: '#8E6BEA', pale: '#D9CCFB', dark: '#6843CF' },
  brown: { base: '#B97A4B', pale: '#EBCDB2', dark: '#93582C' },
  grey: { base: '#8B93A7', pale: '#D5DAE5', dark: '#687089' },
};
/** Eyes and details, and black wherever a drawing names it. */
export const STICKER_INK = '#1F2F6B';
const PAPER = '#FFFFFF';
/** White paper that would be lost on the rim (a shape on nothing, beads at the edge), and its edge. */
const WHITE_PLATE = '#E3E9F5';
const WHITE_EDGE = '#BFCBE2';
const BEAD_HOLE_COLOR = '#FFFFFF80';

/** Pixel letters to hues (the tint digits count {@link PIXEL_TINT_ORDER}). */
const PIXEL_HUES: Readonly<Record<string, StickerHue>> = { v: 'vermilion', r: 'red', p: 'rose', o: 'ochre', g: 'green', b: 'blue', m: 'plum', n: 'brown', y: 'grey' };

function bounds(runs: readonly (readonly number[])[]): [number, number, number, number] {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const run of runs) {
    for (let i = 0; i + 1 < run.length; i += 2) {
      left = Math.min(left, run[i]!);
      right = Math.max(right, run[i]!);
      top = Math.min(top, run[i + 1]!);
      bottom = Math.max(bottom, run[i + 1]!);
    }
  }
  return [left, top, right, bottom];
}

/**
 * Each stroke's runs in the box: scaled and centred (`fit`), or, for a sketch
 * still being drawn in a 100 box, shrunk in place so it does not jump. The
 * shapes sit half the paper's depth up, so they and their edge together are centred.
 */
function fittedStrokes(strokes: readonly string[], fit: boolean): number[][][] {
  const read = strokes.map((stroke) => readPathRuns(stroke, Infinity)?.runs ?? []);
  const centre = (i: number): number => PICTURE_BOX / 2 - (i % 2 === 0 ? 0 : PAPER_DEPTH / 2);
  if (!fit) return read.map((runs) => runs.map((run) => run.map((value, i) => centre(i) + (value - PICTURE_BOX / 2) * DRAWING_SPAN)));
  const [left, top, right, bottom] = bounds(read.flat());
  if (!Number.isFinite(left)) return read;
  const scale = (PICTURE_BOX * DRAWING_SPAN) / Math.max(right - left, bottom - top, 1);
  const [mx, my] = [(left + right) / 2, (top + bottom) / 2];
  return read.map((runs) => runs.map((run) => run.map((value, i) => centre(i) + (value - (i % 2 === 0 ? mx : my)) * scale)));
}

const round1 = (value: number): number => Math.round(value * 10) / 10;
const rounded = (points: readonly number[]): number[] => points.map(round1);
/** A run where the edge of its paper shows: straight below it. */
export const lowered = (points: readonly number[]): number[] => points.map((value, i) => round1(i % 2 === 0 ? value : value + PAPER_DEPTH));

/** Whether a point is inside a ring (even-odd). */
export function insideRing(x: number, y: number, ring: readonly number[]): boolean {
  let within = false;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    const j = (i + 2) % ring.length;
    const [ax, ay, bx, by] = [ring[i]!, ring[i + 1]!, ring[j]!, ring[j + 1]!];
    if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) within = !within;
  }
  return within;
}

/** The share of a run's points that are inside a ring. */
export function shareInside(run: readonly number[], ring: readonly number[]): number {
  let within = 0;
  for (let i = 0; i + 1 < run.length; i += 2) if (insideRing(run[i]!, run[i + 1]!, ring)) within++;
  return run.length < 2 ? 0 : within / (run.length / 2);
}

/** A flat piece of paper: an area and, round it in the same colour, a line that rounds its corners. */
export function paperShape(rings: readonly (readonly number[])[], color: string, width: number): PictureMark[] {
  const placed = rings.map(rounded);
  return [{ kind: 'area', rings: placed, color }, ...placed.map((points): LineMark => ({ kind: 'line', points, color, width }))];
}

/** Twice the signed area of a ring. */
function ringArea(ring: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    const j = (i + 2) % ring.length;
    sum += ring[i]! * ring[j + 1]! - ring[j]! * ring[i + 1]!;
  }
  return Math.abs(sum) / 2;
}

function runLength(run: readonly number[]): number {
  let total = 0;
  for (let i = 2; i + 1 < run.length; i += 2) total += Math.hypot(run[i]! - run[i - 2]!, run[i + 1]! - run[i - 1]!);
  return total;
}

const gap = (run: readonly number[]): number => Math.hypot(run[0]! - run.at(-2)!, run[1]! - run.at(-1)!);

/** Smallest loop worth colouring in, box units squared. */
const MIN_FILL_AREA = 60;

/** The loop a doodle's colour fills: its largest closed one, else its largest nearly closed one. */
export function fillLoop(runs: readonly number[][]): number[] | undefined {
  const largest = (keep: (run: number[]) => boolean): number[] | undefined =>
    runs.filter(keep).sort((a, b) => ringArea(b) - ringArea(a))[0];
  const big = (run: number[] | undefined): run is number[] => run !== undefined && ringArea(run) > MIN_FILL_AREA;
  const closed = largest((run) => run.length >= 8 && gap(run) < 2.5);
  if (big(closed)) return closed;
  const nearly = largest((run) => run.length >= 12 && gap(run) < runLength(run) * 0.3);
  return big(nearly) ? nearly : undefined;
}

/** Something that may be an eye: where its middle is and how large it is. */
interface EyeDot {
  x: number;
  y: number;
  size: number;
}

/**
 * The eyes among dark dots: the two side by side that are highest (about
 * the same size, level with one another), or a dot alone in the upper part
 * of the picture (an animal seen from the side).
 */
export function pickEyes<T extends EyeDot>(dots: readonly T[], top: number, bottom: number): T[] {
  let pair: [T, T] | undefined;
  for (let i = 0; i < dots.length; i++) {
    for (let j = i + 1; j < dots.length; j++) {
      const [a, b] = [dots[i]!, dots[j]!];
      const [across, down] = [Math.abs(a.x - b.x), Math.abs(a.y - b.y)];
      const [large, small] = [Math.max(a.size, b.size), Math.min(a.size, b.size)];
      if (across < large * 1.2 || down > across * 0.3 || large > small * 1.7) continue;
      if (pair === undefined || a.y + b.y < pair[0].y + pair[1].y) pair = [a, b];
    }
  }
  if (pair !== undefined) return pair;
  return dots.length === 1 && dots[0]!.y < top + (bottom - top) * 0.6 ? [dots[0]!] : [];
}

/** The largest and smallest a dark dot that reads as an eye is across, in box units. */
const EYE_DOT_MOST = 12;
const EYE_DOT_LEAST = 1.5;

/** The longest a bare dash that reads as an eye is, in box units. */
const EYE_DASH_MOST = 9;

/**
 * The strokes of a pictogram that are its eyes (their indexes) and where
 * they are: dark dots, or when it has none that pair up, two short bare
 * dashes side by side.
 */
function pictogramEyes(strokes: readonly number[][][], fills: string): { indexes: Set<number>; where: StickerEyes } | undefined {
  const [, top, , bottom] = bounds(strokes.flat());
  const small = (mark: string, most: number, least: number) =>
    strokes.flatMap((runs, index) => {
      if (fills[index] !== mark || runs.length === 0) return [];
      const [left, up, right, down] = bounds(runs);
      const [wide, tall] = [right - left, down - up];
      return Math.max(wide, tall) <= most && Math.min(wide, tall) >= least ? [{ index, x: (left + right) / 2, y: (up + down) / 2, size: Math.max(wide, tall), box: [left, up, right, down] as const }] : [];
    });
  let eyes = pickEyes(small('K', EYE_DOT_MOST, EYE_DOT_LEAST), top, bottom);
  if (eyes.length === 0) eyes = pickEyes(small('-', EYE_DASH_MOST, 0), top, bottom).filter((_, __, pair) => pair.length === 2);
  if (eyes.length === 0) return undefined;
  const size = Math.max(...eyes.map((eye) => eye.size));
  const across = round1(Math.min(6, Math.max(2.5, size * 0.8)));
  return { indexes: new Set(eyes.map((eye) => eye.index)), where: { eyes: eyes.map((eye): Eye => eye.box), box: PICTURE_BOX, reach: [across, round1(across * 0.8)] } };
}

function linesPicture(drawing: Extract<StickerDrawing, { kind: 'lines' }>, fit: boolean): StickerPicture {
  const strokes = fittedStrokes(drawing.strokes, fit);
  const line = (run: readonly number[], width: number, color: string): LineMark => ({ kind: 'line', points: rounded(run), color, width });
  if (drawing.fills !== undefined) {
    const shades = STICKER_HUE_SHADES[drawing.hue ?? 'grey'];
    const found = fit ? pictogramEyes(strokes, drawing.fills) : undefined;
    const paints = strokes.map((_, index) => strokePaint(drawing.fills![index]!, shades));
    /** Whether a run lies on a shape written before it. */
    const onShape = (run: readonly number[], index: number): boolean =>
      strokes.some((runs, other) => other < index && paints[other] !== undefined && runs.some((ring) => shareInside(run, ring) > ON_SHAPE_SHARE));
    const [edges, shapes, rest, eyes]: PictureMark[][] = [[], [], [], []];
    strokes.forEach((runs, index) => {
      const paint = paints[index];
      const own: PictureMark[] = [];
      if (paint === undefined) {
        for (const run of runs) {
          if (onShape(run, index)) own.push(line(run, DETAIL_LINE, STICKER_INK));
          else {
            edges!.push(line(lowered(run), PICTOGRAM_LINE, shades.dark));
            own.push(line(run, PICTOGRAM_LINE, shades.base));
          }
        }
      } else {
        // White paper shows on the white rim only when something is under it.
        const lone = paint.color === PAPER && !runs.some((run) => onShape(run, index));
        if (paint.edge !== undefined) edges!.push(...paperShape(runs.map(lowered), lone ? WHITE_EDGE : paint.edge, PICTOGRAM_LINE));
        own.push(...paperShape(runs, lone ? WHITE_PLATE : paint.color, PICTOGRAM_LINE));
      }
      shapes!.push(...own);
      (found?.indexes.has(index) ? eyes : rest)!.push(...own);
    });
    return { kind: 'pictogram', marks: [...edges!, ...shapes!], ...(found !== undefined ? { gaze: { rest: [...edges!, ...rest!], eyes: eyes!, where: found.where } } : {}) };
  }
  const runs = strokes.flat();
  if (drawing.hue === undefined) return { kind: 'doodle', marks: runs.map((run) => line(run, DOODLE_LINE, STICKER_INK)) };
  const { base, pale, dark } = STICKER_HUE_SHADES[drawing.hue];
  const loop = fillLoop(runs);
  return {
    kind: 'doodle',
    marks: [
      ...runs.map((run) => line(lowered(run), DOODLE_LINE, dark)),
      ...(loop !== undefined ? [{ kind: 'area' as const, rings: [rounded(loop)], color: pale }] : []),
      ...runs.map((run) => line(run, DOODLE_LINE, base)),
    ],
  };
}

/**
 * What one pictogram stroke is cut from: the drawing's own colour or pale
 * tint, or a colour the stroke names, with the tone of its edge (none under
 * dark indigo). `undefined`: a bare line.
 */
function strokePaint(mark: string, shades: HueShades): { color: string; edge?: string } | undefined {
  if (mark === 'f') return { color: shades.base, edge: shades.dark };
  if (mark === 'p') return { color: shades.pale, edge: shades.base };
  if (mark === 'K') return { color: STICKER_INK };
  if (mark === 'W') return { color: PAPER, edge: WHITE_EDGE };
  if (mark >= '2' && mark <= '9') {
    const tint = STICKER_HUE_SHADES[PIXEL_HUES[PIXEL_TINT_ORDER[Number(mark) - 1]!]!];
    return { color: tint.pale, edge: tint.base };
  }
  const hue = PIXEL_HUES[mark.toLowerCase()];
  if (hue === undefined || mark === mark.toLowerCase()) return undefined;
  return { color: STICKER_HUE_SHADES[hue].base, edge: STICKER_HUE_SHADES[hue].dark };
}

/** The colour of one pixel letter (`undefined` for an empty cell). */
function pixelColor(cell: string, tintWhite: boolean): string | undefined {
  if (cell === '.') return undefined;
  if (cell === '#' || cell === 'k') return STICKER_INK;
  if (cell === 'W') return WHITE_PLATE;
  if (cell === 'w') return tintWhite ? WHITE_PLATE : PAPER;
  if (cell >= '1' && cell <= '9') return STICKER_HUE_SHADES[PIXEL_HUES[PIXEL_TINT_ORDER[Number(cell) - 1]!]!].pale;
  const hue = PIXEL_HUES[cell];
  return hue === undefined ? undefined : STICKER_HUE_SHADES[hue].base;
}

/** White beads are tinted when any of them borders empty space, so the shape shows on the white rim. */
function whiteMeetsEmpty(grid: string, side: number): boolean {
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] !== 'w') continue;
    const [x, y] = [i % side, Math.floor(i / side)];
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const [nx, ny] = [x + dx, y + dy];
      if (nx < 0 || ny < 0 || nx >= side || ny >= side || grid[ny * side + nx] === '.') return true;
    }
  }
  return false;
}

/** A grid as beads: one mark a colour, then the holes of them all. */
export function pixelMarks(grid: string): DotsMark[] {
  const side = pixelGridSide(grid) ?? Math.round(Math.sqrt(grid.length));
  const cell = (PICTURE_BOX - 2 * PIXEL_MARGIN) / side;
  const tintWhite = whiteMeetsEmpty(grid, side);
  const byColor = new Map<string, [number, number][]>();
  const holes: [number, number][] = [];
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const color = pixelColor(grid[y * side + x]!, tintWhite);
      if (color === undefined) continue;
      const dot: [number, number] = [round1(PIXEL_MARGIN + (x + 0.5) * cell), round1(PIXEL_MARGIN + (y + 0.5) * cell)];
      const dots = byColor.get(color) ?? [];
      dots.push(dot);
      byColor.set(color, dots);
      holes.push(dot);
    }
  }
  const beads: DotsMark[] = [...byColor].map(([color, dots]) => ({ kind: 'dots', dots, r: round1(cell * BEAD_RADIUS), color }));
  return holes.length === 0 ? beads : [...beads, { kind: 'dots', dots: holes, r: round1(cell * BEAD_HOLE), color: BEAD_HOLE_COLOR }];
}

/** Most cells of an eye, and the widest and tallest it is. */
const EYE_CELLS_MOST = 4;
const EYE_SIDE_MOST = 2;

const isInkCell = (cell: string | undefined): boolean => cell === '#' || cell === 'k';

/**
 * The eyes of a bead picture: small groups of outline beads with beads of
 * other colours all around them. The picture is taken apart into the grid
 * with the colour around each eye in its place, and the eyes, which go from
 * peg to peg.
 */
export function pixelGaze(grid: string): PictureGaze | undefined {
  const side = pixelGridSide(grid) ?? Math.round(Math.sqrt(grid.length));
  const cell = (PICTURE_BOX - 2 * PIXEL_MARGIN) / side;
  const seen = new Set<number>();
  const around = (at: number): number[] => {
    const [x, y] = [at % side, Math.floor(at / side)];
    return [x > 0 ? at - 1 : -1, x < side - 1 ? at + 1 : -1, y > 0 ? at - side : -1, y < side - 1 ? at + side : -1];
  };
  const groups: (EyeDot & { cells: number[]; under: string })[] = [];
  for (let start = 0; start < grid.length; start++) {
    if (!isInkCell(grid[start]) || seen.has(start)) continue;
    const cells = [start];
    seen.add(start);
    for (let i = 0; i < cells.length; i++) for (const next of around(cells[i]!)) if (next >= 0 && isInkCell(grid[next]) && !seen.has(next)) (seen.add(next), cells.push(next));
    const xs = cells.map((at) => at % side);
    const ys = cells.map((at) => Math.floor(at / side));
    const [wide, tall] = [Math.max(...xs) - Math.min(...xs) + 1, Math.max(...ys) - Math.min(...ys) + 1];
    if (cells.length > EYE_CELLS_MOST || wide > EYE_SIDE_MOST || tall > EYE_SIDE_MOST) continue;
    // Beads of another colour on every side: an eye is inside the figure, not part of its outline.
    const beside = cells.flatMap(around).filter((at) => !cells.includes(at));
    if (beside.some((at) => at < 0 || grid[at] === '.')) continue;
    const counts = new Map<string, number>();
    for (const at of beside) counts.set(grid[at]!, (counts.get(grid[at]!) ?? 0) + 1);
    const under = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
    groups.push({ cells, under, x: (Math.min(...xs) + Math.max(...xs) + 1) / 2, y: (Math.min(...ys) + Math.max(...ys) + 1) / 2, size: Math.max(wide, tall) });
  }
  const filled = [...grid].flatMap((letter, at) => (letter === '.' ? [] : [Math.floor(at / side)]));
  const eyes = pickEyes(groups, Math.min(...filled), Math.max(...filled) + 1);
  if (eyes.length === 0) return undefined;
  const letters = [...grid];
  for (const eye of eyes) for (const at of eye.cells) letters[at] = eye.under;
  const dots = eyes.flatMap((eye) => eye.cells).map((at): [number, number] => [round1(PIXEL_MARGIN + ((at % side) + 0.5) * cell), round1(PIXEL_MARGIN + (Math.floor(at / side) + 0.5) * cell)]);
  const box = (eye: (typeof eyes)[number]): Eye => {
    const xs = eye.cells.map((at) => at % side);
    const ys = eye.cells.map((at) => Math.floor(at / side));
    return [PIXEL_MARGIN + Math.min(...xs) * cell, PIXEL_MARGIN + Math.min(...ys) * cell, PIXEL_MARGIN + (Math.max(...xs) + 1) * cell, PIXEL_MARGIN + (Math.max(...ys) + 1) * cell];
  };
  return {
    rest: pixelMarks(letters.join('')),
    eyes: [
      { kind: 'dots', dots, r: round1(cell * BEAD_RADIUS), color: STICKER_INK },
      { kind: 'dots', dots, r: round1(cell * BEAD_HOLE), color: BEAD_HOLE_COLOR },
    ],
    // One peg each way; a bead on a peg has no lid to shut.
    where: { eyes: eyes.map(box), box: PICTURE_BOX, reach: [cell, cell], step: cell, pupils: true },
  };
}

function pixelsPicture(drawing: Extract<StickerDrawing, { kind: 'pixels' }>): StickerPicture {
  const gaze = pixelGaze(drawing.grid);
  return { kind: 'pixels', marks: pixelMarks(drawing.grid), ...(drawing.pose !== undefined ? { pose: pixelMarks(drawing.pose) } : {}), ...(gaze !== undefined ? { gaze } : {}) };
}

/** Pictures by drawing key: each drawing is worked out once. */
const pictures = new Map<string, StickerPicture>();

/**
 * How a drawn sticker moves when it plays: as its drawing says, else a hop;
 * pixels named `still` (or nothing) flip to their pose when they have one,
 * and hop when they have none.
 */
export function drawnStickerMove(drawing: StickerDrawing): string {
  if (drawing.kind === 'lines') return drawing.move ?? 'hop';
  if (drawing.move !== undefined && drawing.move !== 'still') return drawing.move;
  return drawing.pose !== undefined ? 'still' : 'hop';
}

/**
 * The marks of a drawn sticker. `fit: false` keeps lines where a 100 box
 * puts them (a sketch still coming).
 */
export function stickerPicture(drawing: StickerDrawing, fit = true): StickerPicture {
  const key = `${fit ? 'fit' : 'box'}\n${JSON.stringify(drawing)}`;
  const known = pictures.get(key);
  if (known !== undefined) return known;
  const picture: StickerPicture =
    drawing.kind === 'pixels'
      ? pixelsPicture(drawing)
      : linesPicture(drawing, fit);
  if (pictures.size > 400) pictures.clear();
  pictures.set(key, picture);
  return picture;
}

/** SVG path data of a mark. */
export function markPathData(mark: PictureMark): string {
  const polyline = (points: readonly number[], close: boolean): string => {
    let d = '';
    for (let i = 0; i + 1 < points.length; i += 2) d += `${i === 0 ? 'M' : 'L'}${points[i]} ${points[i + 1]}`;
    return close ? `${d}Z` : d;
  };
  if (mark.kind === 'line') return polyline(mark.points, false);
  if (mark.kind === 'area') return mark.rings.map((ring) => polyline(ring, true)).join('');
  const { r } = mark;
  return mark.dots.map(([cx, cy]) => `M${round1(cx - r)} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`).join('');
}

/** What {@link paintPictureMarks} draws with: a 2D canvas context. */
export type PictureCanvas = Pick<
  CanvasRenderingContext2D,
  'save' | 'restore' | 'beginPath' | 'moveTo' | 'lineTo' | 'closePath' | 'arc' | 'stroke' | 'fill' | 'lineCap' | 'lineJoin' | 'strokeStyle' | 'fillStyle' | 'lineWidth'
>;

/** Paints marks into a 2D context, the box scaled to `size` at (`x`, `y`). */
export function paintPictureMarks(ctx: PictureCanvas, marks: readonly PictureMark[], x: number, y: number, size: number): void {
  const scale = size / PICTURE_BOX;
  const at = (value: number, offset: number): number => offset + value * scale;
  const trace = (points: readonly number[], close: boolean): void => {
    for (let i = 0; i + 1 < points.length; i += 2) {
      if (i === 0) ctx.moveTo(at(points[i]!, x), at(points[i + 1]!, y));
      else ctx.lineTo(at(points[i]!, x), at(points[i + 1]!, y));
    }
    if (close) ctx.closePath();
  };
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const mark of marks) {
    ctx.beginPath();
    if (mark.kind === 'line') {
      trace(mark.points, false);
      ctx.strokeStyle = mark.color;
      ctx.lineWidth = mark.width * scale;
      ctx.stroke();
    } else if (mark.kind === 'area') {
      for (const ring of mark.rings) trace(ring, true);
      ctx.fillStyle = mark.color;
      ctx.fill('nonzero');
    } else {
      for (const [cx, cy] of mark.dots) {
        ctx.moveTo(at(cx, x) + mark.r * scale, at(cy, y));
        ctx.arc(at(cx, x), at(cy, y), mark.r * scale, 0, 2 * Math.PI);
      }
      ctx.fillStyle = mark.color;
      ctx.fill();
    }
  }
  ctx.restore();
}
