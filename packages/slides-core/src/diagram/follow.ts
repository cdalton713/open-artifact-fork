/** What an element that was moved or resized inside a group takes along: the lines of a diagram, and the frame around them all. */

import { pinnedRectOf, replaceNodeAt, round2, type Rect } from '../edit.ts';
import { memberRect, refitAround, type DrawnRect } from '../group-frame.ts';
import { nodeAt, pathKey, samePath, type NodePath } from '../ids.ts';
import type { BoxNode, ConnectorNode, Slide, SlideNode } from '../model.ts';
import type { Room } from '../off-slide.ts';
import { saysAnything, type Point } from './guess-marks.ts';
import { readOutline, readParts, refBox, roomOfDiagram, type DiagramPart, type DrawnSizes, type OutlineStep } from './outline.ts';
import { joins, moveLine, moveMark, type Pair } from './rewire.ts';

/** A step that moved less than this, in px, stands where it was. */
const STILL = 0.25;

const isMoved = (a: Rect, b: Rect): boolean => (['x', 'y', 'w', 'h'] as const).some((side) => Math.abs(a[side] - b[side]) > STILL);

function withEnds(node: ConnectorNode, [a, b]: readonly [Point, Point]): ConnectorNode {
  const px = (value: number): { value: number; unit: 'px' } => ({ value: round2(value), unit: 'px' });
  return { ...node, points: { x1: px(a[0]), y1: px(a[1]), x2: px(b[0]), y2: px(b[1]) } };
}

/** Where the words of a step are, among `parts`, the elements of the diagram at one time. */
function standsAt(step: OutlineStep, parts: readonly DiagramPart[]): Rect | null {
  if (step.card) return parts[step.card.index]!.box;
  return step.shown.length ? refBox({ ...step, shown: step.shown.map(({ index }) => parts[index]!) }) : null;
}

function shifted(part: DiagramPart, x: number, y: number): DiagramPart {
  const by = ([a, b]: Point): Point => [a + x, b + y];
  return { ...part, box: { ...part.box, x: part.box.x + x, y: part.box.y + y }, ...(part.ends ? { ends: [by(part.ends[0]), by(part.ends[1])] } : {}) };
}

/** `after` with the lines and arrows between two steps of the diagram kept on them, but for those at `moved`. */
function keepJoined(before: BoxNode, after: BoxNode, moved: ReadonlySet<number>, drawn: (diagram: BoxNode) => DrawnSizes): BoxNode {
  const { steps, kind } = readOutline(before, drawn(before));
  // Elements count from the corner of the frame, which may have moved with one of them.
  const [from, to] = [pinnedRectOf(before), pinnedRectOf(after)];
  const was = readParts(before, drawn(before)).parts.map((part) => (from && to ? shifted(part, from.x - to.x, from.y - to.y) : part));
  const { parts: now, room } = readParts(after, drawn(after));
  const next: SlideNode[] = [...after.children];

  const follow = ({ index }: DiagramPart, one: OutlineStep, other: OutlineStep): void => {
    const node = after.children[index]!;
    if (moved.has(index) || node.locked) return;
    const [a, b, c, d] = [standsAt(one, was), standsAt(other, was), standsAt(one, now), standsAt(other, now)];
    const part = { ...was[index]!, node };
    if (!a || !b || !c || !d || !(isMoved(a, c) || isMoved(b, d))) return;
    const [old, pair]: [Pair, Pair] = [{ from: a, to: b }, { from: c, to: d }];
    const hold = kind === 'cycle' || kind === 'hub' ? 'way' : 'sides';
    if (node.kind !== 'connector') {
      if (!saysAnything(node)) next[part.index] = moveMark(part, room, old, pair, hold);
    } else if (node.startTarget && node.endTarget) next[part.index] = withEnds(node, now[part.index]!.ends!);
    else if (part.ends && joins(part, old)) next[part.index] = moveLine(node, part.ends, old, pair, hold);
  };
  const walk = (list: readonly OutlineStep[], over: OutlineStep | undefined): void => {
    for (const [i, step] of list.entries()) {
      const onto = list[i + 1] ?? (kind === 'cycle' || kind === 'hub' ? list[0] : undefined);
      if (onto && onto !== step) for (const part of step.onward) follow(part, step, onto);
      if (over) for (const part of step.inward) follow(part, over, step);
      walk(step.steps, step);
    }
  };
  walk(steps, undefined);
  return next.some((node, i) => node !== after.children[i]) ? { ...after, children: next } : after;
}

/**
 * Settles the groups that hold the elements at `paths`, which moved or changed size since `before`: the lines between
 * the steps of a diagram stay on them, and every frame is just around its members again.
 */
export function settleMoved(before: Slide, after: Slide, paths: readonly NodePath[], drawn?: DrawnRect): Slide {
  const groups = new Map(paths.map((path) => [pathKey(path.slice(0, -1)), path.slice(0, -1)]));
  let next = after;
  for (const group of groups.values()) {
    const [old, now] = [nodeAt(before, group), nodeAt(next, group)];
    if (!group.length || old?.kind !== 'box' || now?.kind !== 'box' || !old.diagram || old.children.length !== now.children.length) continue;
    const frame = drawn?.(group);
    const sizes = (diagram: BoxNode): DrawnSizes => {
      const room: Room | null = roomOfDiagram(diagram, { room: frame ?? null });
      return {
        room,
        boxOf: (child) => {
          const seen = (): Rect | null => drawn?.([...group, diagram.children.indexOf(child)]) ?? null;
          return room ? memberRect(child, room, seen) : seen();
        },
      };
    };
    const moved = new Set(paths.filter((path) => samePath(path.slice(0, -1), group)).map((path) => path.at(-1)!));
    const joined = keepJoined(old, now, moved, sizes);
    if (joined !== now) next = replaceNodeAt(next, group, joined);
  }
  return refitAround(next, paths, drawn);
}
