/** Lining selected objects up and spacing them out, by the boxes the stage draws. */

import {
  boxPaints, nodeAt, nudgeLayer, parseTransform, pinnedRectIn, round2, shiftNode, SLIDE_HEIGHT, SLIDE_WIDTH, translateConnector, updateNodeAt, isPinned,
  type BoxNode, type NodePath, type Rect, type Slide, type SlideNode, type StyleMap,
} from '@openartifactsai/slides-core';
import { unionRect } from '../components/stage/geometry.ts';
import { memberBounds, type ResizeMember } from './multi-resize.ts';

/** An edge or center line objects align on. */
export type AlignEdge = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

type Axis = 'x' | 'y';

const page = (): Rect => ({ x: 0, y: 0, w: SLIDE_WIDTH, h: SLIDE_HEIGHT });
/** Closer than this counts as there already. */
const NEAR = 0.05;

const axisOf = (edge: AlignEdge): Axis => (edge === 'left' || edge === 'center' || edge === 'right' ? 'x' : 'y');
const lengthOf = (box: Rect, axis: Axis): number => (axis === 'x' ? box.w : box.h);
const step = (distance: number): number => (Math.abs(distance) < NEAR ? 0 : round2(distance));

/** How far each box goes to line up on `edge`: with the slide for one alone, else with the box around all of them. */
export function alignSteps(boxes: readonly Rect[], edge: AlignEdge): number[] {
  const axis = axisOf(edge);
  const within = boxes.length > 1 ? unionRect(boxes)! : page();
  const part = edge === 'left' || edge === 'top' ? 0 : edge === 'center' || edge === 'middle' ? 0.5 : 1;
  return boxes.map((box) => step(within[axis] - box[axis] + (lengthOf(within, axis) - lengthOf(box, axis)) * part));
}

/** How far each box goes for equal gaps along `axis`: the outermost two, by their centers, stay. */
export function distributeSteps(boxes: readonly Rect[], axis: Axis): number[] {
  const steps = boxes.map(() => 0);
  if (boxes.length < 3) return steps;
  const middle = (box: Rect): number => box[axis] + lengthOf(box, axis) / 2;
  const order = boxes.map((_, i) => i).sort((a, b) => middle(boxes[a]!) - middle(boxes[b]!));
  const first = boxes[order[0]!]!;
  const last = boxes[order.at(-1)!]!;
  const taken = boxes.reduce((sum, box) => sum + lengthOf(box, axis), 0);
  const gap = (last[axis] + lengthOf(last, axis) - first[axis] - taken) / (boxes.length - 1);
  let at = first[axis] + lengthOf(first, axis) + gap;
  for (const i of order.slice(1, -1)) {
    steps[i] = step(at - boxes[i]![axis]);
    at += lengthOf(boxes[i]!, axis) + gap;
  }
  return steps;
}

const attached = (node: SlideNode): boolean => node.kind === 'connector' && Boolean(node.startTarget || node.endTarget);

function upright(style: StyleMap): boolean {
  const read = parseTransform(style.transform ?? 'none');
  return read.ok && !read.value.rotate && (read.value.scale ?? 1) === 1 && !read.value.skewX && !read.value.skewY;
}

/** True for an object that stretches from one side of the slide to the other along `axis`, whatever the slide's size. */
function stretches(node: SlideNode, axis: Axis): boolean {
  const { left, right, width, top, bottom, height } = node.style;
  const [start, end, size] = axis === 'x' ? [left, right, width] : [top, bottom, height];
  const none = (offset: string | undefined): boolean => parseFloat(offset ?? '') === 0;
  return size === '100%' ? none(start) || none(end) : !size && none(start) && none(end);
}

function coversSlide(node: SlideNode): boolean {
  const rect = pinnedRectIn(node, SLIDE_WIDTH, SLIDE_HEIGHT);
  const whole = page();
  return rect !== null && (['x', 'y', 'w', 'h'] as const).every((key) => Math.abs(rect[key] - whole[key]) < NEAR);
}

/**
 * Whether the objects at `paths` have somewhere to go when aligned. One alone
 * may sit in containers that are not seen; several have to be placed freely.
 */
export function canAlign(slide: Slide, paths: readonly NodePath[]): boolean {
  const alone = paths.length === 1;
  return paths.length > 0 && paths.every((path) => {
    const node = nodeAt(slide, path);
    const around = path.slice(1).map((_, i) => nodeAt(slide, path.slice(0, i + 1)) as BoxNode);
    if (!node || !around.every((box) => upright(box.style))) return false;
    if (!alone) return isPinned(node);
    if (around.some((box) => box.group || box.artifact || box.style.position === 'relative' || boxPaints(box.style))) return false;
    return node.kind === 'connector' ? node.points !== undefined && !attached(node) : !(path.length === 1 && coversSlide(node));
  });
}

/** One object `dx`, `dy` further on, still held by the side of its container that held it. */
export function moveObject(slide: Slide, { path, rect, host = page() }: ResizeMember, dx: number, dy: number): Slide {
  if (!dx && !dy) return slide;
  return updateNodeAt(slide, path, (node) => {
    if (node.kind === 'connector') return translateConnector(node, dx, dy, host.w, host.h);
    return isPinned(node) ? nudgeLayer(node, dx, dy, { x: rect.x - host.x, y: rect.y - host.y }) : shiftNode(node, dx, dy, rect);
  });
}

/** The slide with `members` moved along `axis` as `steps` works out from their drawn bounds. */
function moved(slide: Slide, members: readonly ResizeMember[], axis: Axis, steps: (boxes: Rect[]) => number[]): Slide {
  const taking = members.flatMap((member) => {
    const node = nodeAt(slide, member.path);
    const left = !node || (members.length > 1 && (attached(node) || (member.path.length === 1 && stretches(node, axis))));
    return left ? [] : [{ member, box: memberBounds(node, member) }];
  });
  if (!taking.length || (taking.length === 1 && members.length > 1)) return slide;
  const by = steps(taking.map(({ box }) => box));
  return taking.reduce((next, { member }, i) => moveObject(next, member, axis === 'x' ? by[i]! : 0, axis === 'y' ? by[i]! : 0), slide);
}

export function alignObjects(slide: Slide, members: readonly ResizeMember[], edge: AlignEdge): Slide {
  return moved(slide, members, axisOf(edge), (boxes) => alignSteps(boxes, edge));
}

export function distributeObjects(slide: Slide, members: readonly ResizeMember[], axis: Axis): Slide {
  return moved(slide, members, axis, (boxes) => distributeSteps(boxes, axis));
}
