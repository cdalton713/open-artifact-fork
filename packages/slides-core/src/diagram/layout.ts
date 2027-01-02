/** Where the steps of a diagram and the lines between them stand in a room, for each kind. */

import { bendHandle } from '../connectors.ts';
import type { Rect } from '../edit.ts';
import type { ConnectorBend } from '../model.ts';
import type { Room } from '../off-slide.ts';
import type { ShapeTextInset } from '../shape-geometry.ts';
import { middleOf, type Point } from './guess-marks.ts';
import type { DiagramKind } from './kinds.ts';
import type { StepPlace } from './part-mark.ts';

export interface StepTree {
  steps: readonly StepTree[];
}

export interface Cell {
  place: StepPlace;
  box: Rect;
  /** A path in percent of the box, or one of the plain shapes. */
  outline: 'rect' | 'ellipse' | `M${string}Z`;
  /** The room around the words, in percent of the box. */
  inset?: ShapeTextInset;
  /** Whether the words start at the edge instead of standing in the middle. */
  fromEdge?: boolean;
  /** Whether what is behind the cell shows through it. */
  sheer?: boolean;
  /** Where the steps under this one are said a line each: in the cell itself, or in a box of their own. */
  details?: 'inside' | { box: Rect; tinted: boolean; middle: boolean };
}

export interface Wire {
  /** The step the line leads on from (`onward`) or into from the one around it (`inward`). */
  place: StepPlace;
  role: 'onward' | 'inward';
  between: readonly [StepPlace, StepPlace];
  ends: readonly [Point, Point];
  arrow: boolean;
  bend?: ConnectorBend;
  /** The way a line with corners sets out. */
  turn?: 'h' | 'v';
}

export interface Layout {
  cells: Cell[];
  wires: Wire[];
}

const sides = (top: number, right = top, bottom = top, left = right): ShapeTextInset => ({ top, right, bottom, left });
const range = (count: number): number[] => Array.from({ length: count }, (_, i) => i);
/** The size of `count` equal parts of a length with a gap between each two. */
const share = (length: number, count: number, gap: number): number => (length + gap) / count - gap;
export const usualGap = ({ w, h }: Room): number => Math.min(w, h) / 30;

type Arrange = (steps: readonly StepTree[], room: Room, gap: number, nested: boolean) => Layout;

const rows: Arrange = (steps, { w, h }, gap, nested) => {
  const height = Math.min(share(h, steps.length, gap), nested ? Infinity : h / 3);
  const top = (h - steps.length * (height + gap) + gap) / 2;
  const width = nested ? w * 0.3 : w;
  return {
    wires: [],
    cells: steps.map((step, i) => {
      const y = top + i * (height + gap);
      const beside = { x: width + gap / 2, y, w: w - width - gap / 2, h: height };
      return {
        place: [i],
        box: { x: 0, y, w: width, h: height },
        outline: 'rect',
        inset: nested ? sides(0, 5) : sides(0, 2),
        ...(nested ? {} : { fromEdge: true }),
        ...(step.steps.length ? { details: { box: beside, tinted: true, middle: true } } : {}),
      };
    }),
  };
};

const tiers: Arrange = (steps, { w, h }, gap, nested) => {
  const height = share(h, steps.length, gap);
  const base = Math.min(w * (nested ? 0.55 : 1), h * 1.6);
  const left = nested ? 0 : (w - base) / 2;
  const cells = steps.map((step, i): Cell => {
    const y = i * (height + gap);
    const width = (base * (y + height)) / h;
    const cut = 50 - (50 * base * y) / h / width;
    const outline = i === 0 ? 'M50 0 L100 100 L0 100 Z' : `M${cut} 0 L${100 - cut} 0 L100 100 L0 100 Z`;
    return {
      place: [i],
      box: { x: left + (base - width) / 2, y, w: width, h: height },
      outline: outline as Cell['outline'],
      inset: i === 0 ? sides(40, cut / 2, 0) : sides(0, cut / 2),
      ...(step.steps.length ? { details: { box: { x: base + gap, y, w: w - base - gap, h: height }, tinted: false, middle: true } } : {}),
    };
  });
  return { cells, wires: [] };
};

/** How tall a card of a row gets: this much of its width, and under a step this much of the room. */
const TALLEST = { pointed: { ofWidth: 0.5, under: 0.35 }, plain: { ofWidth: 0.8, under: 0.28 } };

/** Cards side by side; `pointed` ones reach into each other. */
const columns = (pointed: boolean): Arrange => (steps, { w, h }, gap, nested) => {
  const n = steps.length;
  const apart = pointed ? -0.12 * Math.min(w / n, h) : gap;
  const width = share(w, n, apart);
  const { ofWidth, under } = TALLEST[pointed ? 'pointed' : 'plain'];
  const room = nested ? h * under : h;
  const height = nested && !pointed ? room : Math.min(room, width * ofWidth);
  const point = Math.round(Math.min(30, (height / width) * 35));
  const top = nested ? 0 : (h - height) / 2;
  const cells = steps.map((step, i): Cell => {
    const x = i * (width + apart);
    const below = height + gap / 2;
    const inward = pointed ? (width * point) / 200 : 0;
    return {
      place: [i],
      box: { x, y: top, w: width, h: height },
      outline: pointed ? `M0 0 L${100 - point} 0 L100 50 L${100 - point} 100 L0 100 L${point} 50 Z` : 'rect',
      inset: pointed ? sides(0, point) : sides(6),
      ...(step.steps.length ? { details: { box: { x: x + inward, y: below, w: width - 2 * inward, h: h - below }, tinted: !pointed, middle: false } } : {}),
    };
  });
  return { cells, wires: [] };
};

const grid: Arrange = (steps, { w, h }, gap) => {
  const n = steps.length;
  const best = range(n)
    .map((i) => ({ across: i + 1, unit: Math.min((w + gap) / (5 * (i + 1)), (h + gap) / (3 * Math.ceil(n / (i + 1)))) }))
    .reduce((a, b) => (b.unit > a.unit ? b : a));
  const { across, unit } = best;
  const down = Math.ceil(n / across);
  const cells = steps.map((step, i): Cell => {
    const row = Math.floor(i / across);
    const inRow = Math.min(across, n - row * across);
    return {
      place: [i],
      box: {
        x: (w + gap - inRow * 5 * unit) / 2 + (i % across) * 5 * unit,
        y: (h + gap - down * 3 * unit) / 2 + row * 3 * unit,
        w: 5 * unit - gap,
        h: 3 * unit - gap,
      },
      outline: 'rect',
      inset: sides(6),
      ...(step.steps.length ? { details: 'inside' } : {}),
    };
  });
  return { cells, wires: [] };
};

const leaves = (step: StepTree): number => Math.max(1, step.steps.reduce((sum, child) => sum + leaves(child), 0));
const depthOf = (steps: readonly StepTree[]): number => (steps.length ? 1 + Math.max(...steps.map((step) => depthOf(step.steps))) : 0);

const tree: Arrange = (steps, { w, h }) => {
  const wide = steps.reduce((sum, step) => sum + leaves(step), 0);
  const deep = depthOf(steps);
  const cards = (down: boolean): Room => {
    const [dx, dy] = down ? [w / wide, h / deep] : [w / deep, h / wide];
    const width = Math.min(dx * (down ? 0.9 : 0.75), w / 3);
    return { w: width, h: Math.min(dy * (down ? 0.65 : 0.85), width * 0.6) };
  };
  const [down, right] = [cards(true), cards(false)];
  const downward = down.w * down.h >= right.w * right.h;
  const size = downward ? down : right;
  const cells: Cell[] = [];
  const wires: Wire[] = [];
  const put = (list: readonly StepTree[], around: StepPlace, start: number): Rect[] => {
    let from = start;
    return list.map((step, i) => {
      const place = [...around, i];
      const mine = cells.length;
      cells.push({ place, box: { x: 0, y: 0, ...size }, outline: 'rect', inset: sides(6) });
      const under = put(step.steps, place, from);
      const span = leaves(step);
      const across = under.length ? [under[0]!, under.at(-1)!].map((box) => middleOf(box)[downward ? 0 : 1]).reduce((a, b) => (a + b) / 2) : ((from + span / 2) * (downward ? w : h)) / wide;
      const along = ((around.length + 0.5) * (downward ? h : w)) / deep;
      const [x, y] = downward ? [across, along] : [along, across];
      const box = { x: x - size.w / 2, y: y - size.h / 2, ...size };
      cells[mine]!.box = box;
      for (const [k, child] of under.entries()) {
        const ends: [Point, Point] = downward
          ? [[x, box.y + box.h], [child.x + child.w / 2, child.y]]
          : [[box.x + box.w, y], [child.x, child.y + child.h / 2]];
        wires.push({ place: [...place, k], role: 'inward', between: [place, [...place, k]], ends, arrow: false, turn: downward ? 'v' : 'h' });
      }
      from += span;
      return box;
    });
  };
  put(steps, [], 0);
  return { cells, wires };
};

/** How large the circles are next to the room each has on the ring. */
const FULLNESS = { cycle: 0.72, hub: 0.88, venn: 1.3 };

function ring(kind: 'cycle' | 'hub' | 'venn', around: StepPlace, steps: readonly StepTree[], { w, h }: Room, core: number): Cell[] {
  const n = steps.length;
  // Two circles by themselves lie side by side, and may take more than the height leaves a ring.
  const across = n === 2 && !core ? h * 1.6 : h;
  const reach = Math.min(w, across) / 2;
  const apart = Math.PI / Math.max(n, 2);
  const fraction = FULLNESS[kind] * Math.sin(apart);
  const size = Math.min((2 * reach * fraction) / (1 + fraction), core ? (reach - core / 2) * 0.8 : reach * 1.25);
  const orbit = n === 1 && !core ? 0 : reach - size / 2;
  return steps.map((step, i) => {
    const turn = (i / n) * 2 * Math.PI - (n === 2 ? Math.PI : Math.PI / 2);
    const [dx, dy] = [Math.cos(turn), Math.sin(turn)];
    return {
      place: [...around, i],
      box: { x: w / 2 + orbit * dx - size / 2, y: h / 2 + orbit * dy - size / 2, w: size, h: size },
      outline: 'ellipse',
      // The words of overlapping circles keep to the part that is each one's own.
      inset: kind === 'venn' && n > 1 ? sides(18 - 12 * dy, 18 - 12 * dx, 18 + 12 * dy, 18 + 12 * dx) : sides(12, 8),
      ...(kind === 'venn' ? { sheer: true } : {}),
      ...(step.steps.length ? { details: 'inside' } : {}),
    };
  });
}

/** Where a line from the middle of a circle towards `to` crosses its edge. */
function edgeTowards(circle: Rect, to: Point): Point {
  const [x, y] = middleOf(circle);
  const length = Math.hypot(to[0] - x, to[1] - y) || 1;
  return [x + ((to[0] - x) / length) * (circle.w / 2), y + ((to[1] - y) / length) * (circle.w / 2)];
}

function around(cells: readonly Cell[], arrow: boolean): Wire[] {
  const n = cells.length;
  if (n < 2) return [];
  return cells.slice(0, n === 2 && !arrow ? 1 : n).map(({ place, box }, i) => {
    const next = cells[(i + 1) % n]!;
    const bend = { along: 0.5, across: -0.4 / n };
    const [from, to] = [middleOf(box), middleOf(next.box)];
    const height = bendHandle(from, to, bend);
    return {
      place,
      role: 'onward',
      between: [place, next.place],
      ends: [edgeTowards(box, height), edgeTowards(next.box, height)],
      arrow,
      bend,
    };
  });
}

const cycle: Arrange = (steps, room) => {
  const cells = ring('cycle', [], steps, room, 0);
  return { cells, wires: around(cells, true) };
};

const venn: Arrange = (steps, room) => ({ cells: ring('venn', [], steps, room, 0), wires: [] });

const hub: Arrange = (steps, room) => {
  const [root] = steps;
  if (steps.length > 1 || !root) {
    const cells = ring('hub', [], steps, room, 0);
    return { cells, wires: around(cells, false) };
  }
  const size = Math.min(room.w, room.h) * 0.34;
  const core: Cell = { place: [0], box: { x: (room.w - size) / 2, y: (room.h - size) / 2, w: size, h: size }, outline: 'ellipse', inset: sides(12, 8) };
  const cells = ring('hub', [0], root.steps, room, size);
  const middle = middleOf(core.box);
  return {
    cells: [core, ...cells],
    wires: cells.map(({ place, box }) => ({
      place, role: 'inward', between: [[0], place], ends: [edgeTowards(core.box, middleOf(box)), edgeTowards(box, middle)], arrow: false,
    })),
  };
};

const ARRANGE: Record<DiagramKind, Arrange> = {
  list: rows, row: columns(false), steps: columns(true), grid, cycle, hub, tree, pyramid: tiers, venn,
};

export function layOut(kind: DiagramKind, steps: readonly StepTree[], room: Room): Layout {
  return ARRANGE[kind](steps, room, usualGap(room), steps.some((step) => step.steps.length > 0));
}
