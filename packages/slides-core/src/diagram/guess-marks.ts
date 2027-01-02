/** What the elements of a diagram are to its steps, for one whose file does not say. */

import type { ConnectorNode, SlideNode } from '../model.ts';
import type { Rect } from '../edit.ts';
import type { DiagramKind } from './kinds.ts';
import type { PartMark, StepPlace } from './part-mark.ts';
import { lineText, linesOf, wordedNodes } from './step-lines.ts';

export interface PlacedNode {
  node: SlideNode;
  box: Rect;
  /** The ends of a line. */
  ends?: readonly [Point, Point];
}

export type Point = readonly [x: number, y: number];

export const middleOf = (box: Rect): Point => [box.x + box.w / 2, box.y + box.h / 2];

/** How far a point is from a box, 0 inside it. */
export function distanceTo([x, y]: Point, box: Rect): number {
  return Math.hypot(Math.max(box.x - x, 0, x - box.x - box.w), Math.max(box.y - y, 0, y - box.y - box.h));
}

export const saysAnything = (node: SlideNode): boolean => wordedNodes(node).some((words) => linesOf(words).some((line) => lineText(line).trim() !== ''));

const holdsStep = (node: SlideNode): boolean =>
  node.kind === 'text' || node.kind === 'list' || node.kind === 'textbox' || node.kind === 'box' || (node.kind === 'shape' && node.shape !== 'line' && !node.shape.startsWith('arrow-'));
const pointsOn = (node: SlideNode): boolean => node.kind === 'shape' && !holdsStep(node) && !saysAnything(node);

/** Lines end this close to what they join, as a part of its shorter side, and never less than so many px. */
const NEAR = 0.4;
const NEAR_PX = 32;

function idsIn(node: SlideNode): string[] {
  return [...(node.id ? [node.id] : []), ...(node.kind === 'box' ? node.children.flatMap(idsIn) : [])];
}

interface Guess {
  step: StepPlace;
  part: PlacedNode;
  ids: ReadonlySet<string>;
}

/** The steps by how far in each says it sits. The first of a hub or a tree is what the others are under, unless they say. */
function stepsOf(parts: readonly PlacedNode[], kind: DiagramKind): Guess[] {
  const shown = parts.filter(({ node }) => holdsStep(node));
  const worded = shown.filter(({ node }) => saysAnything(node) || node.diagramLevel !== undefined);
  const alike = ({ box }: PlacedNode): boolean => worded.some((other) => Math.abs(other.box.w - box.w) <= box.w / 20 && Math.abs(other.box.h - box.h) <= box.h / 20);
  const steps = shown.filter((part) => worded.includes(part) || worded.length === 0 || alike(part));
  const flat = steps.every(({ node }) => !node.diagramLevel);
  const rooted = flat && (kind === 'hub' || kind === 'tree');
  const place: number[] = [];
  return steps.map((part, i) => {
    const depth = Math.min(rooted ? Math.min(i, 1) : part.node.diagramLevel ?? 0, place.length);
    place.length = Math.min(place.length, depth + 1);
    place[depth] = (place[depth] ?? -1) + 1;
    return { step: [...place], part, ids: new Set(idsIn(part.node)) };
  });
}

/** The line that joins two steps, by the place of each: one leads on to the next, or in from the step around. */
function joining(a: StepPlace, b: StepPlace, inRing: (parent: StepPlace) => number): PartMark | null {
  const under = (outer: StepPlace, inner: StepPlace): boolean => inner.length === outer.length + 1 && outer.every((n, i) => n === inner[i]);
  if (under(a, b)) return { step: b, role: 'inward' };
  if (under(b, a)) return { step: a, role: 'inward' };
  const parent = a.slice(0, -1);
  if (a.length !== b.length || parent.some((n, i) => n !== b[i])) return null;
  const count = inRing(parent);
  const [from, to] = [a.at(-1)!, b.at(-1)!];
  if ((from + 1) % count === to) return { step: a, role: 'onward' };
  return (to + 1) % count === from ? { step: b, role: 'onward' } : null;
}

export function guessMarks(parts: readonly PlacedNode[], kind: DiagramKind): Map<SlideNode, PartMark> {
  const steps = stepsOf(parts, kind);
  const marks = new Map<SlideNode, PartMark>(steps.map(({ part, step }) => [part.node, { step, role: 'card' }]));
  const siblings = (parent: StepPlace): number => (kind === 'cycle' ? steps.filter(({ step }) => step.length === parent.length + 1 && parent.every((n, i) => n === step[i])).length : Infinity);

  const near = (point: Point, target: string | undefined): Guess | undefined => {
    const named = target && steps.find(({ ids }) => ids.has(target));
    if (named) return named;
    const [closest] = steps.map((guess) => ({ guess, away: distanceTo(point, guess.part.box) })).sort((a, b) => a.away - b.away);
    const { w, h } = closest?.guess.part.box ?? { w: 0, h: 0 };
    return closest && closest.away <= Math.max(NEAR_PX, Math.min(w, h) * NEAR) ? closest.guess : undefined;
  };
  const loose: PlacedNode[] = [];
  for (const part of parts) {
    if (marks.has(part.node)) continue;
    if (part.node.kind === 'connector') {
      const [start, end] = part.ends ?? [middleOf(part.box), middleOf(part.box)];
      const [a, b] = [near(start, part.node.startTarget?.id), near(end, part.node.endTarget?.id)];
      const mark = a && b && a !== b ? joining(a.step, b.step, siblings) : null;
      if (mark) marks.set(part.node, mark);
      else if (!a || !b) loose.push(part);
      continue;
    }
    const around = part.box;
    const inside = holdsStep(part.node) && !saysAnything(part.node) ? steps.filter((guess) => distanceTo(middleOf(guess.part.box), around) === 0) : [];
    if (inside.length === 1) marks.set(part.node, { step: inside[0]!.step, role: 'card' });
    else if (pointsOn(part.node)) {
      const between = steps.find((guess, i) => {
        const next = steps[i + 1];
        if (!next || joining(guess.step, next.step, siblings)?.role !== 'onward') return false;
        const [[ax, ay], [bx, by], [x, y]] = [middleOf(guess.part.box), middleOf(next.part.box), middleOf(around)];
        return Math.hypot((ax + bx) / 2 - x, (ay + by) / 2 - y) <= Math.hypot(bx - ax, by - ay) / 4;
      });
      if (between) marks.set(part.node, { step: between.step, role: 'onward' });
    }
  }
  if (kind === 'tree') for (const [node, mark] of branches(loose, steps, near)) marks.set(node, mark);
  return marks;
}

/**
 * The branches of a tree drawn as one line down, one across and one to each step: lines that reach a step or another
 * of them at both ends. They come into the first step they touch.
 */
function branches(loose: readonly PlacedNode[], steps: readonly Guess[], near: (point: Point, target?: string) => Guess | undefined): Array<[ConnectorNode, PartMark]> {
  const child = steps.find(({ step }) => step.length > 1);
  if (!child) return [];
  const touches = (point: Point, { ends }: PlacedNode): boolean => {
    const [[x1, y1], [x2, y2]] = ends!;
    return distanceTo(point, { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }) <= 2;
  };
  let joined = loose.filter(({ ends }) => ends);
  for (;;) {
    const kept = joined.filter((line) => line.ends!.every((point) => near(point) || joined.some((other) => other !== line && touches(point, other))));
    if (kept.length === joined.length) break;
    joined = kept;
  }
  return joined.flatMap(({ node, ends }) => {
    if (node.kind !== 'connector') return [];
    const reached = ends!.map((point) => near(point)).find((guess) => guess && guess.step.length > 1) ?? child;
    return [[node, { step: reached.step, role: 'inward' }]];
  });
}
