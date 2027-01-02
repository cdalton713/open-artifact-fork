/** A diagram drawn from its steps alone, in the usual look of its kind. */

import { toRgba } from '../css/color.ts';
import { pxValue, round2, type Rect } from '../edit.ts';
import type { ConnectorNode, Run, ShapeNode, SlideNode, StyleMap, TextNode } from '../model.ts';
import type { Room } from '../off-slide.ts';
import { normalizeShapeOutline, type ShapeTextInset } from '../shape-geometry.ts';
import { keptStarter } from '../starter.ts';
import type { DiagramKind } from './kinds.ts';
import { layOut, usualGap, type Cell, type Wire } from './layout.ts';
import type { DiagramPart, OutlineStep } from './outline.ts';
import { wordsColor, type Paint } from './paint.ts';
import { formatPartMark, sameStep, type PartRole, type StepPlace } from './part-mark.ts';
import type { PlanStep } from './plan.ts';
import { wordedNodes, withLines, type StepLine } from './step-lines.ts';

const LABEL_PX = 40;
const DETAIL_PX = 32;
const TINT = '26';
const SHEER = '99';

export interface DrawingRules {
  /** The words of an added step. */
  starter: string;
  /** Ids the diagram cannot use, since something else on the slide has them. */
  taken: ReadonlySet<string>;
}

export interface Drawing {
  /** In the order they are painted. */
  parts: SlideNode[];
  /** What it took over from the diagram before. */
  used: ReadonlySet<SlideNode>;
}

/** Hands out ids: the first to ask for one gets it, the next a free one that counts on and that none is to ask for. */
export function idGiver(taken: ReadonlySet<string>, wantedLater: ReadonlySet<string> = new Set()): (wanted: string | undefined, number: number) => string {
  const given = new Set(taken);
  return (wanted, number) => {
    let id = wanted && !given.has(wanted) ? wanted : undefined;
    for (let n = number; !id || (id !== wanted && (given.has(id) || wantedLater.has(id))); n += 1) id = `step-${n}`;
    given.add(id);
    return id;
  };
}

export function placed({ x, y, w, h }: Rect): StyleMap {
  return { position: 'absolute', left: pxValue(x), top: pxValue(y), width: pxValue(w), height: pxValue(h) };
}

/** What is said of an element rather than how it looks, which stays with the step. */
export function identityOf(node: SlideNode | undefined): Pick<SlideNode, 'id' | 'link' | 'timing' | 'buildIn' | 'buildOut' | 'locked'> {
  if (!node) return {};
  const { id, link, timing, buildIn, buildOut, locked } = node;
  return {
    ...(id ? { id } : {}), ...(link ? { link } : {}), ...(timing ? { timing } : {}),
    ...(buildIn ? { buildIn } : {}), ...(buildOut ? { buildOut } : {}), ...(locked ? { locked } : {}),
  };
}

/** The runs in the size of the text they come to stand in. */
function inUsualSize(runs: readonly Run[], size?: number): Run[] {
  return runs.map((run) => {
    const { 'font-size': _size, 'line-height': _line, ...look } = run.marks?.look ?? {};
    const sized = size === undefined ? look : { ...look, 'font-size': `${size}px` };
    const { look: _look, ...marks } = run.marks ?? {};
    return { ...run, marks: { ...marks, ...(Object.keys(sized).length ? { look: sized } : {}) } };
  });
}

export const starterLine = (starter: string): StepLine => ({ runs: [{ text: starter }], look: null, block: 0 });

/** The words of a step on one line. */
export function oneLineOf(step: PlanStep, starter: string): StepLine {
  const [first, ...rest] = step.was?.lines ?? [starterLine(starter)];
  if (!first) return starterLine(starter);
  return { ...first, runs: [first, ...rest].flatMap(({ runs }, i) => (i ? [{ text: ' ' }, ...runs] : runs)) };
}

const under = (steps: readonly PlanStep[], depth = 0): Array<{ step: PlanStep; depth: number }> =>
  steps.flatMap((step) => [{ step, depth }, ...under(step.steps, depth + 1)]);

function detailLines(steps: readonly PlanStep[], starter: string, size?: number): StepLine[] {
  return under(steps).map(({ step, depth }) => {
    const { runs } = oneLineOf(step, starter);
    return { runs: inUsualSize(runs, size), look: { type: 'disc', inside: true, ...(depth ? { shift: depth * DETAIL_PX } : {}) }, block: 0 };
  });
}

const idsOf = ({ shown, said, onward, inward }: OutlineStep): string[] =>
  [...shown, ...(said ? [said] : []), ...onward, ...inward].flatMap(({ node }) => (node.id ? [node.id] : []));

const isPicture = ({ node }: DiagramPart): boolean => node.kind === 'icon' || node.kind === 'image' || node.kind === 'svg';

/** Where a step's picture goes in its card, and the room it leaves the words. */
function pictureIn(box: Rect, inset: ShapeTextInset): { at: Rect; inset: ShapeTextInset } {
  const size = Math.min(box.h * 0.6, box.w * 0.3);
  const beside = box.w > box.h * 2;
  const [x, y] = beside ? [box.x + (box.w * (inset.left + 3)) / 100, box.y + (box.h - size) / 2] : [box.x + (box.w - size) / 2, box.y + (box.h * (inset.top + 4)) / 100];
  return {
    at: { x, y, w: size, h: size },
    inset: beside ? { ...inset, left: inset.left + 6 + (size / box.w) * 100 } : { ...inset, top: inset.top + 6 + (size / box.h) * 100 },
  };
}

const rounded = ({ top, right, bottom, left }: ShapeTextInset): ShapeTextInset => {
  const within = (value: number): number => round2(Math.min(90, Math.max(0, value)));
  return { top: within(top), right: within(right), bottom: within(bottom), left: within(left) };
};

const planAt = (steps: readonly PlanStep[], [n, ...rest]: StepPlace): PlanStep => (rest.length ? planAt(steps[n!]!.steps, rest) : steps[n!]!);

export function drawDiagram(kind: DiagramKind, steps: readonly PlanStep[], room: Room, paint: Paint, { starter, taken }: DrawingRules): Drawing {
  const { cells, wires } = layOut(kind, steps, room);
  const gap = usualGap(room);
  const used = new Set<SlideNode>();
  const giveId = idGiver(taken, new Set(under(steps).flatMap(({ step: { was } }) => (was ? idsOf(was) : []))));
  const face: StyleMap = { 'line-height': '1.2', ...(paint.font ? { 'font-family': paint.font } : {}) };
  const mark = (step: StepPlace, role: PartRole): { diagramPart: string } => ({ diagramPart: formatPartMark({ step, role }) });
  const cards: Array<{ cell: Cell; id: string }> = [];

  const card = (cell: Cell, step: PlanStep): SlideNode[] => {
    const { was } = step;
    const old = was?.card;
    const fill = paint.fillOf(was);
    const picture = was?.shown.find((part) => part.role === 'art' && isPicture(part));
    const usual = cell.inset ?? { top: 0, right: 0, bottom: 0, left: 0 };
    const { at, inset } = picture ? pictureIn(cell.box, usual) : { at: undefined, inset: usual };
    const said = old && wordedNodes(old.node)[0];
    const own = (was?.lines ?? [starterLine(starter)]).map((line) => ({ ...line, runs: inUsualSize(line.runs), look: was?.on ? null : line.look }));
    const inside = cell.details === 'inside' ? detailLines(step.steps, starter, DETAIL_PX) : [];
    const label: TextNode = {
      kind: 'text',
      tag: 'p',
      style: {
        'font-size': `${LABEL_PX}px`,
        ...face,
        'text-align': cell.fromEdge || (inside.length && cell.outline === 'rect') ? 'left' : 'center',
        ...(cell.sheer ? { color: paint.words } : {}),
      },
      runs: [],
      ...(said?.lang ? { lang: said.lang } : {}),
      ...(said && 'dir' in said && said.dir ? { dir: said.dir } : {}),
    };
    const words = withLines(label, [...own, ...inside]);
    if (!was && !inside.length) words.starter = starter;
    else if (said?.kind === 'text' && said.starter) {
      const kept = keptStarter({ ...words, starter: said.starter });
      if (kept) words.starter = kept;
    }
    const identity = identityOf(old?.node ?? was?.shown[0]?.node);
    const id = giveId(identity.id, cards.length + 1);
    cards.push({ cell, id });
    const outline = cell.outline === 'rect' || cell.outline === 'ellipse' ? undefined : normalizeShapeOutline(cell.outline);
    const node: ShapeNode = {
      ...identity,
      kind: 'shape',
      shape: cell.outline === 'ellipse' ? 'ellipse' : 'rect',
      id,
      ...mark(cell.place, cell.details === 'inside' ? 'whole' : 'card'),
      style: { ...placed(cell.box), background: cell.sheer ? fill + SHEER : fill, ...(cell.outline === 'rect' ? { 'border-radius': pxValue(gap / 2) } : {}) },
      ...(outline ? { outline } : {}),
      textInset: rounded(inset),
      ...(old?.node.kind === 'shape' && old.node.ariaLabel ? { ariaLabel: old.node.ariaLabel } : {}),
      label: words,
    };
    if (old) used.add(old.node);
    if (!picture || !at) return [node];
    used.add(picture.node);
    const { right: _right, bottom: _bottom, ...style } = picture.node.style;
    const color = picture.node.kind === 'icon' ? { color: wordsColor([], toRgba(fill) ?? paint.background) } : {};
    return [node, { ...picture.node, ...mark(cell.place, 'art'), style: { ...style, ...placed(at), ...color } }];
  };

  const details = (cell: Cell, step: PlanStep): SlideNode[] => {
    if (typeof cell.details !== 'object') return [];
    const { box, tinted, middle } = cell.details;
    const old = step.was?.said?.role === 'substeps' ? step.was.said.node : undefined;
    const { id, ...identity } = identityOf(old);
    const lines = detailLines(step.steps, starter);
    const node: TextNode = {
      ...identity,
      kind: 'text',
      tag: 'p',
      ...mark(cell.place, 'substeps'),
      style: {
        ...placed(box),
        'font-size': `${DETAIL_PX}px`,
        ...face,
        color: paint.words,
        padding: pxValue(tinted ? gap : 0),
        'align-content': middle ? 'center' : 'start',
        ...(tinted ? { background: paint.fillOf(step.was) + TINT, 'border-radius': pxValue(gap / 2) } : {}),
      },
      runs: [],
      ...(id ? { id: giveId(id, cards.length) } : {}),
    };
    if (old) used.add(old);
    const words = withLines(node, lines);
    if (step.steps.length === 1 && !step.steps[0]!.was) words.starter = starter;
    return [words];
  };

  const line = (wire: Wire): ConnectorNode => {
    const from = planAt(steps, wire.between[0]);
    const own = planAt(steps, wire.place).was?.[wire.role].find(({ node }) => node.kind === 'connector')?.node;
    const { id, ...identity } = identityOf(own);
    if (own) used.add(own);
    const target = (place: StepPlace, [x, y]: readonly [number, number]): ConnectorNode['startTarget'] => {
      const joined = cards.find(({ cell }) => sameStep(cell.place, place))!;
      const { box } = joined.cell;
      const part = (offset: number, of: number): number => round2(Math.min(100, Math.max(0, (offset / of) * 100)));
      return { id: joined.id, position: [part(x - box.x, box.w), part(y - box.y, box.h)] };
    };
    const [start, end] = wire.ends;
    const px = (value: number): { value: number; unit: 'px' } => ({ value: round2(value), unit: 'px' });
    return {
      ...identity,
      kind: 'connector',
      ...(id ? { id: giveId(id, cards.length) } : {}),
      ...mark(wire.place, wire.role),
      style: { color: paint.fillOf(from.was), 'border-width': '3px' },
      points: { x1: px(start[0]), y1: px(start[1]), x2: px(end[0]), y2: px(end[1]) },
      startTarget: target(wire.between[0], start),
      endTarget: target(wire.between[1], end),
      headStart: 'none',
      headEnd: wire.arrow ? 'filled' : 'none',
      route: wire.turn ? 'elbow' : 'straight',
      ...(wire.turn ? { turn: { first: wire.turn, at: 50 } } : {}),
      ...(wire.bend ? { bend: { along: wire.bend.along, across: Math.round(wire.bend.across * 1000) / 1000 } } : {}),
    };
  };

  const shown = cells.flatMap((cell) => {
    const step = planAt(steps, cell.place);
    return [...card(cell, step), ...details(cell, step)];
  });
  return { parts: [...wires.map(line), ...shown], used };
}
