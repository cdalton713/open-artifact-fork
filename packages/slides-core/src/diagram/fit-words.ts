/** Sizing the words in the steps of a diagram: those of one level keep looking alike, and the fullest step holds its own. */

import { TEXT_DEFAULTS } from '../limits.ts';
import type { LineLook } from '../line-looks.ts';
import { editTextSubject, nodeText, type BoxNode, type Run, type SlideNode, type StyleMap, type TextBlock, type TextBoxNode } from '../model.ts';
import { everyStep, readOutline } from './outline.ts';

const SMALLEST_SIZE = 8;
const SMALLEST_FACTOR = 0.2;
/** How close to the largest factor that fits the search comes. */
const PRECISION = 0.02;
/** Words that ran over before the edit may go on doing so by this part of the step's height. */
const MOST_OVERFLOW = 0.1;
/** How much smaller than usual the words of the others get to go with one very full step. */
const NEAR_USUAL = 0.85;

/** The height in px a step has left with its words in it, below 0 when they run over. */
export type RoomLeft = (step: SlideNode) => number;

const lengthOf = (value: string | undefined): number | null => (value && /^-?[\d.]+px$/.test(value) ? Number.parseFloat(value) : null);
const tenths = (value: number): number => Math.round(value * 10) / 10;

/** A font size `factor` times as large, rounded down to a tenth; no smaller than 8 px, unless it was. */
export function fittedSize(size: number, factor: number): number {
  return Math.max(Math.min(size, SMALLEST_SIZE), Math.floor(size * factor * 10) / 10);
}

function scaledStyle<T extends StyleMap>(style: T, factor: number): T {
  const next = { ...style };
  const size = lengthOf(style['font-size']);
  if (size !== null) next['font-size'] = `${fittedSize(size, factor)}px`;
  for (const property of ['line-height', 'letter-spacing', 'text-indent'] as const) {
    const length = lengthOf(style[property]);
    if (length !== null) next[property] = `${tenths(length * factor)}px`;
  }
  return next;
}

const scaledRuns = (runs: readonly Run[], factor: number): Run[] =>
  runs.map((run) => (run.marks?.look ? { ...run, marks: { ...run.marks, look: scaledStyle(run.marks.look, factor) } } : run));

function scaledLook(look: LineLook | null, factor: number): LineLook | null {
  if (!look) return null;
  const next = { ...look };
  for (const side of ['shift', 'end', 'first'] as const) {
    if (look[side] !== undefined) next[side] = tenths(look[side] * factor);
  }
  return next;
}

/** `style` with its size written out as `size` where it has none. */
const withSize = (style: StyleMap, size: number | null): StyleMap => (size === null || style['font-size'] ? style : { ...style, 'font-size': `${size}px` });

/** `size` is what the words stand in, null when the element around them already says it. */
function scaledText(node: SlideNode, factor: number, size: number | null): SlideNode {
  switch (node.kind) {
    case 'text':
    case 'list': {
      const own = node.kind === 'text' && node.tag !== 'p' ? TEXT_DEFAULTS[node.tag].fontSize : size;
      const next: TextBlock = { ...node, style: scaledStyle(withSize(node.style, own), factor) };
      if (next.kind === 'text') next.runs = scaledRuns(next.runs, factor);
      else next.items = next.items.map((item) => ({ ...item, runs: scaledRuns(item.runs, factor) }));
      return scaledLines(next, factor);
    }
    case 'textbox': {
      const next: TextBoxNode = { ...node, style: scaledStyle(withSize(node.style, size), factor) };
      next.blocks = next.blocks.map((block) => scaledText(block, factor, null) as TextBlock);
      return scaledLines(next, factor);
    }
    case 'box': {
      const style = scaledStyle(withSize(node.style, size), factor);
      return { ...node, style, children: node.children.map((child) => scaledText(child, factor, null)) };
    }
    case 'shape':
      return editTextSubject(node, (label) => scaledText(label, factor, size));
    default:
      return node;
  }
}

function scaledLines<T extends TextBlock | TextBoxNode>(text: T, factor: number): T {
  if (text.lineSpaces) text.lineSpaces = text.lineSpaces.map((space) => tenths(space * factor));
  if (text.lineLooks) text.lineLooks = text.lineLooks.map((look) => scaledLook(look, factor));
  return text;
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** The largest factor up to 1 at which `fits` says yes. */
function largestFactor(fits: (factor: number) => boolean): number {
  if (fits(1)) return 1;
  let [small, large] = [SMALLEST_FACTOR, 1];
  while (large - small > PRECISION) {
    const between = (small + large) / 2;
    if (fits(between)) small = between;
    else large = between;
  }
  return small;
}

/** How much larger the words of a card are than those of the steps it lists, at most. */
const DETAIL_SIZE = 0.8;

interface WordedPart {
  node: SlideNode;
  id: string | undefined;
  /** What the words of one group look alike to: those of a level, in the cards or in the lists beside them. */
  group: string;
  card?: SlideNode;
}

/** The diagram, after an edit of its words, with these sized to its steps again. A locked step stays as it is. */
export function fitDiagramWords(diagram: BoxNode, before: BoxNode, roomLeft: RoomLeft): BoxNode {
  const heightOf = (step: SlideNode): number => lengthOf(step.style.height) ?? 0;
  const scaled = (step: SlideNode, factor: number, around: BoxNode): SlideNode => {
    if (factor === 1) return step;
    return scaledText(step, factor, lengthOf(around.style['font-size']) ?? TEXT_DEFAULTS.p.fontSize);
  };
  const worded = (from: BoxNode): WordedPart[] =>
    everyStep(readOutline(from).steps)
      .flatMap(({ step: { card, said }, place }): WordedPart[] => [
        ...(card ? [{ node: card.node, id: card.node.id, group: `${place.length}` }] : []),
        ...(said && said !== card ? [{ node: said.node, id: said.node.id, group: `${place.length} list`, ...(card ? { card: card.node } : {}) }] : []),
      ])
      .filter(({ node }) => !node.locked && nodeText(node).trim() && lengthOf(node.style.width) && heightOf(node) > 0);
  const steps = worded(diagram).sort((a, b) => Number(Boolean(a.card)) - Number(Boolean(b.card)));
  const old = worded(before);
  const factors = new Map<SlideNode, number>();
  for (const group of new Set(steps.map((step) => step.group))) {
    const peers = old.filter((step) => step.group === group);
    const overflow = Math.min(MOST_OVERFLOW, Math.max(0, ...peers.map(({ node }) => -roomLeft(node) / heightOf(node))));
    const fit = (node: SlideNode, around: BoxNode): number =>
      largestFactor((factor) => roomLeft(scaled(node, factor, around)) > -1 - overflow * heightOf(node));
    const fitted = steps.filter((step) => step.group === group).map(({ node, id, card }) => {
      const was = peers.find((step) => nodeText(step.node) === nodeText(node)) ?? peers.find((step) => id !== undefined && step.id === id);
      const factor = fit(node, diagram);
      const most = card ? Math.min(1, (factors.get(card) ?? 1) / DETAIL_SIZE) : 1;
      return { node, factor: Math.min(most, was ? factor / fit(was.node, before) : factor) };
    });
    const all = fitted.map((step) => step.factor);
    const alike = Math.max(Math.min(...all), median(all) * NEAR_USUAL);
    for (const { node, factor } of fitted) factors.set(node, Math.min(factor, alike));
  }
  if ([...factors.values()].every((factor) => factor === 1)) return diagram;
  return { ...diagram, children: diagram.children.map((child) => scaled(child, factors.get(child) ?? 1, diagram)) };
}
