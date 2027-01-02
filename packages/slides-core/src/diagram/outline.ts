/** What a diagram says and what it is drawn with: its steps, the elements each has, and those that belong to none. */

import { SIDE_CENTERS, connectorBounds, nearestPorts } from '../connectors.ts';
import { pinnedRectIn, pxValue, rotationOf, type Rect } from '../edit.ts';
import { plainPx, type Room } from '../off-slide.ts';
import type { BoxNode, ConnectorTarget, SlideNode, StyleMap } from '../model.ts';
import { guessMarks, saysAnything, type PlacedNode, type Point } from './guess-marks.ts';
import type { DiagramKind } from './kinds.ts';
import { parsePartMark, type PartMark, type PartRole, type StepPlace } from './part-mark.ts';
import { lineText, linesOf, linesText, wordedNodes, type StepLine } from './step-lines.ts';

/** What a step without a size of its own takes: the whole width, and this height in px. */
const USUAL_HEIGHT = 64;
/** The size of a diagram that has none, as far as its elements do not say. */
const USUAL_ROOM: Room = { w: 1520, h: 640 };

export interface DiagramPart extends PlacedNode {
  /** Its place among the children of the diagram. */
  index: number;
  /** Undefined for an element of no step. */
  role?: PartRole;
}

export interface OutlineStep {
  /** The element with the words of the step. A step without one is a line of another's. */
  card?: DiagramPart;
  /** Every element that shows the step itself: its card, a badge, a picture. */
  shown: DiagramPart[];
  onward: DiagramPart[];
  inward: DiagramPart[];
  lines: StepLine[];
  /** The element that says the steps under this one, a line each. */
  said?: DiagramPart;
  /** For a step on a line: the element it is in, and which of its lines. */
  on?: { part: DiagramPart; line: number };
  steps: OutlineStep[];
}

export interface DiagramOutline {
  kind: DiagramKind;
  steps: OutlineStep[];
  /** The elements of no step painted before the first of one, such as a panel around them all. */
  behind: DiagramPart[];
  over: DiagramPart[];
  room: Room;
  /** Whether the diagram has a size. One without cannot be laid out. */
  sized: boolean;
  /** Whether its file says what belongs to which step. */
  marked: boolean;
}

/** What only the page knows: how large what stands in the flow is drawn. */
export interface DrawnSizes {
  room?: Room | null;
  boxOf?: (child: SlideNode) => Rect | null;
}

export function roomOfDiagram(diagram: BoxNode, drawn: DrawnSizes = {}): Room | null {
  const [w, h] = [plainPx(diagram.style.width), plainPx(diagram.style.height)];
  if (w !== undefined && h !== undefined) return { w, h };
  return drawn.room ?? null;
}

const lengthIn = (coord: { value: number; unit: 'px' | '%' }, of: number): number => (coord.unit === '%' ? (coord.value * of) / 100 : coord.value);

function endsOf(node: SlideNode, room: Room): readonly [Point, Point] | undefined {
  if (node.kind !== 'connector' || !node.points) return undefined;
  const { x1, y1, x2, y2 } = node.points;
  return [[lengthIn(x1, room.w), lengthIn(y1, room.h)], [lengthIn(x2, room.w), lengthIn(y2, room.h)]];
}

/** The ends of a line where it is painted: at the elements it is attached to, wherever those have got to. */
function paintedEnds(node: SlideNode, room: Room, boxes: ReadonlyMap<string, Rect>): readonly [Point, Point] | undefined {
  const ends = endsOf(node, room);
  if (!ends || node.kind !== 'connector' || !(node.startTarget || node.endTarget)) return ends;
  const ports = (target: ConnectorTarget | undefined, end: Point): readonly Point[] => {
    const box = target && boxes.get(target.id);
    return box ? (target.position ? [target.position] : SIDE_CENTERS).map(([x, y]): Point => [box.x + (box.w * x) / 100, box.y + (box.h * y) / 100]) : [end];
  };
  return nearestPorts(ports(node.startTarget, ends[0]), ports(node.endTarget, ends[1]));
}

/** The box of a part in the diagram. What it leaves out is filled in; a size of 0 is one. */
function boxFrom(node: SlideNode, room: Room, drawn: DrawnSizes): Rect {
  if (node.kind === 'connector') return connectorBounds(node, room.w, room.h) ?? drawn.boxOf?.(node) ?? { x: 0, y: 0, ...room };
  const style: StyleMap = { ...node.style };
  const pair = (near: 'left' | 'top', far: 'right' | 'bottom', size: 'width' | 'height', usual: number): void => {
    const known = style[size] !== undefined || (style[near] !== undefined && style[far] !== undefined);
    if (!known) style[size] = pxValue(usual);
    if (style[near] === undefined && style[far] === undefined) style[near] = '0';
  };
  const measured = known(node.style) ? null : drawn.boxOf?.(node);
  if (measured) return measured;
  pair('left', 'right', 'width', room.w);
  pair('top', 'bottom', 'height', USUAL_HEIGHT);
  const box = pinnedRectIn({ ...node, style }, room.w, room.h) ?? { x: 0, y: 0, w: room.w, h: USUAL_HEIGHT };
  if (Math.abs(rotationOf(node)) % 180 !== 90) return box;
  return { x: box.x + (box.w - box.h) / 2, y: box.y + (box.h - box.w) / 2, w: box.h, h: box.w };
}

const known = ({ position, left, right, top, bottom, width, height }: StyleMap): boolean =>
  position === 'absolute' && [[left, right, width], [top, bottom, height]].every((axis) => axis.filter((value) => value !== undefined).length >= 2);

interface Slot {
  parts: DiagramPart[];
  under: Map<number, Slot>;
}

/** Whether a line of a card says a step under the card's own. */
const isPoint = (line: StepLine): boolean => line.look?.type !== undefined || line.item !== undefined;

/** The depth of each line, by how far in it starts: 0 for those furthest out. */
function depths(lines: readonly StepLine[]): number[] {
  const ins = lines.map((line) => (line.item ? line.item.level ?? 0 : line.look?.shift ?? 0));
  const levels = [...new Set(ins)].sort((a, b) => a - b);
  return ins.map((value) => levels.indexOf(value));
}

function stepsOnLines(part: DiagramPart, lines: readonly StepLine[], from: number): OutlineStep[] {
  const top: OutlineStep[] = [];
  const open: OutlineStep[] = [];
  for (const [i, depth] of depths(lines).entries()) {
    const step: OutlineStep = { shown: [], onward: [], inward: [], lines: [lines[i]!], on: { part, line: from + i }, steps: [] };
    open.length = Math.min(depth, open.length);
    (open.at(-1)?.steps ?? top).push(step);
    open.push(step);
  }
  return top;
}

export const linesIn = (node: SlideNode): StepLine[] => wordedNodes(node).flatMap(linesOf);

/** Steps the file numbers apart, or leaves without an element, close up. */
function stepsIn(slots: ReadonlyMap<number, Slot>): OutlineStep[] {
  return [...slots].sort(([a], [b]) => a - b).flatMap(([, { parts, under }]) => {
    const of = (...roles: PartRole[]): DiagramPart[] => parts.filter(({ role }) => role !== undefined && roles.includes(role));
    const shown = of('card', 'whole', 'art');
    const worded = shown.filter(({ node, role }) => role !== 'art' && wordedNodes(node).length);
    const card =
      worded.find(({ role }) => role === 'whole') ??
      worded.find(({ node }) => /\p{L}/u.test(linesText(linesIn(node)))) ??
      worded.find(({ node }) => saysAnything(node)) ??
      worded[0];
    const step: OutlineStep = { shown, onward: of('onward'), inward: of('inward'), lines: card ? linesIn(card.node) : [], steps: [] };
    if (card) step.card = card;
    const box = of('substeps').find(({ node }) => wordedNodes(node).length);
    if (card?.role === 'whole') {
      const marked = step.lines.findIndex((line, i) => i > 0 && isPoint(line));
      const own = marked > 0 ? marked : 1;
      step.said = card;
      step.steps = stepsOnLines(card, step.lines.slice(own), own);
      step.lines = step.lines.slice(0, own);
    } else if (box) {
      step.said = box;
      const lines = linesIn(box.node);
      step.steps = lines.length === 1 && !lineText(lines[0]!) ? [] : stepsOnLines(box, lines, 0);
    }
    step.steps.push(...stepsIn(under));
    return shown.length || step.steps.length ? [step] : [];
  });
}

/** The elements of a diagram and where each is in it. */
export function readParts(diagram: BoxNode, drawn: DrawnSizes = {}): { parts: DiagramPart[]; room: Room; sized: boolean } {
  const size = roomOfDiagram(diagram, drawn);
  const room = size ?? USUAL_ROOM;
  const boxed = diagram.children.map((node, index): DiagramPart => ({ node, index, box: boxFrom(node, room, drawn) }));
  const attachable = new Map(boxed.flatMap(({ node, box }): Array<[string, Rect]> => (node.id && node.kind !== 'connector' && rotationOf(node) % 180 === 0 ? [[node.id, box]] : [])));
  const parts = boxed.map((part): DiagramPart => {
    const ends = paintedEnds(part.node, room, attachable);
    return ends ? { ...part, ends } : part;
  });
  return { parts, room, sized: size !== null };
}

export function readOutline(diagram: BoxNode, drawn: DrawnSizes = {}): DiagramOutline {
  const { parts, room, sized } = readParts(diagram, drawn);
  const kind = diagram.diagram ?? 'steps';
  const marked = parts.some(({ node }) => node.diagramPart !== undefined);
  const guessed = marked ? null : guessMarks(parts, kind);
  const root = new Map<number, Slot>();
  const shared: DiagramPart[] = [];
  let first = Infinity;
  for (const part of parts) {
    const mark: PartMark | null = guessed ? guessed.get(part.node) ?? null : parsePartMark(part.node.diagramPart);
    if (!mark) {
      shared.push(part);
      continue;
    }
    first = Math.min(first, part.index);
    let slots = root;
    let slot: Slot | undefined;
    for (const n of mark.step) {
      slot = slots.get(n);
      if (!slot) slots.set(n, (slot = { parts: [], under: new Map() }));
      slots = slot.under;
    }
    slot!.parts.push({ ...part, role: mark.role });
  }
  return {
    kind,
    steps: stepsIn(root),
    behind: shared.filter(({ index }) => index < first),
    over: shared.filter(({ index }) => index >= first),
    room,
    sized,
    marked,
  };
}

export const wordsOf = (step: OutlineStep): string => linesText(step.lines).trim();

export function stepAt(steps: readonly OutlineStep[], place: StepPlace): OutlineStep | undefined {
  const [n, ...rest] = place;
  const step = n === undefined ? undefined : steps[n];
  return rest.length ? step && stepAt(step.steps, rest) : step;
}

/** Every step with its place, the way they are read. */
export function everyStep(steps: readonly OutlineStep[], around: StepPlace = []): Array<{ step: OutlineStep; place: StepPlace }> {
  return steps.flatMap((step, i) => [{ step, place: [...around, i] }, ...everyStep(step.steps, [...around, i])]);
}

/** The box around everything that shows a step. */
export function refBox(step: OutlineStep): Rect {
  const boxes = step.shown.map(({ box }) => box);
  const [x, y] = [Math.min(...boxes.map((box) => box.x)), Math.min(...boxes.map((box) => box.y))];
  return { x, y, w: Math.max(...boxes.map((box) => box.x + box.w)) - x, h: Math.max(...boxes.map((box) => box.y + box.h)) - y };
}
