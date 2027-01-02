/**
 * Diagrams people edit by their steps (`<div data-group data-diagram="<kind>">`): one is changed in the drawing it has,
 * and drawn again from its steps when that cannot be done.
 */

import type { Rgba } from '../css/color.ts';
import { plainPx } from '../off-slide.ts';
import { pxValue, uniqueId } from '../edit.ts';
import { nodeText, type BoxNode, type SlideNode } from '../model.ts';
import { keptStarter, saysStarter } from '../starter.ts';
import { drawDiagram, type DrawingRules } from './draw.ts';
import { fitDiagramWords, type RoomLeft } from './fit-words.ts';
import { keepDrawing } from './keep.ts';
import type { DiagramKind } from './kinds.ts';
import { everyStep, readOutline, stepAt, wordsOf, type DiagramOutline, type DrawnSizes, type OutlineStep } from './outline.ts';
import { paintOfDiagram } from './paint.ts';
import type { StepPlace } from './part-mark.ts';
import { keepsPlan, planEdit, planOf, type PlanStep, type StepMove } from './plan.ts';
import { leftovers, mayRedraw, mayStay, withoutStep } from './redraw.ts';
import { inOneLine, retyped, withLinesChanged, withWordedNodes, type StepLine } from './step-lines.ts';

export type DiagramEdit =
  | { do: StepMove; step: StepPlace }
  | { do: 'say'; step: StepPlace; words: string }
  | { do: 'draw as'; kind: DiagramKind };

/** What an edit has to know of the slide the diagram is on. */
export interface DiagramSetting {
  /** The ids of everything on the slide that is not in the diagram. */
  taken: ReadonlySet<string>;
  background: Rgba;
  /** The color of a step in a diagram without any. */
  accent: string;
  /** What an added step says until someone types in it. */
  starter: string;
  drawn?: DrawnSizes;
  /** Measures the words, which then get smaller where they no longer fit. */
  roomLeft?: RoomLeft;
}

export interface EditedDiagram {
  diagram: BoxNode;
  /** The step the edit was about, or the one before it when that is gone. */
  step: StepPlace;
  /** Whether a locked element is other than it was. */
  touchesLocked: boolean;
}

const idsIn = (nodes: readonly SlideNode[]): string[] => nodes.flatMap((node) => [...(node.id ? [node.id] : []), ...(node.kind === 'box' ? idsIn(node.children) : [])]);

const isLocked = (node: SlideNode): boolean => node.locked === true || (node.kind === 'box' && node.children.some(isLocked));

function touchesLocked(before: BoxNode, after: BoxNode): boolean {
  const bare = (node: SlideNode): string => JSON.stringify(withoutStep(node));
  const now = new Set(after.children.map(bare));
  return before.children.some((child) => isLocked(child) && !now.has(bare(child)));
}

/** Whether every length the drawing needs came out as a number. */
const isDrawable = (nodes: readonly SlideNode[]): boolean => !nodes.some((node) => /NaN|Infinity/.test(`${Object.values(node.style).join()}${node.kind === 'connector' ? JSON.stringify(Object.values(node.points ?? {}).map(({ value }) => String(value))) : ''}`));

/** The diagram with `edit` done, or null when it cannot be. */
export function editDiagram(diagram: BoxNode, edit: DiagramEdit, setting: DiagramSetting): EditedDiagram | null {
  const outline = readOutline(diagram, setting.drawn);
  const done = (next: BoxNode, step: StepPlace, from: BoxNode = diagram): EditedDiagram => ({
    diagram: setting.roomLeft ? fitDiagramWords(next, from, setting.roomLeft) : next,
    step,
    touchesLocked: touchesLocked(diagram, next),
  });
  if (edit.do === 'say') {
    const next = withWords(diagram, outline, edit.step, edit.words);
    return next && done(next, edit.step);
  }
  const plan = edit.do === 'draw as' ? { steps: planOf(outline.steps), at: [0] } : planEdit(outline.steps, edit.do, edit.step);
  if (!plan) return null;
  if (edit.do !== 'draw as') {
    const rules: DrawingRules = { starter: setting.starter, taken: setting.taken };
    const children = keepDrawing(outline, plan.steps, diagram.children, rules);
    const next = children && { ...diagram, children };
    if (next && isDrawable(next.children) && keepsPlan(readOutline(next, setting.drawn).steps, plan.steps, setting.starter)) return done(next, plan.at);
    if (!mayRedraw(outline)) return null;
  }
  if (!outline.sized || !plan.steps.length) return null;
  const next = drawnAgain(diagram, outline, edit.do === 'draw as' ? edit.kind : outline.kind, plan.steps, setting);
  return done(next, plan.at, { ...next, children: [] });
}

function drawnAgain(diagram: BoxNode, outline: DiagramOutline, kind: DiagramKind, steps: readonly PlanStep[], { taken, background, accent, starter }: DiagramSetting): BoxNode {
  const { room } = outline;
  const [behind, over] = [outline.behind, outline.over].map((parts) => parts.filter((part) => mayStay(part, room)).map(({ node }) => node)) as [SlideNode[], SlideNode[]];
  const paint = paintOfDiagram(diagram, outline, background, accent);
  const inUse = new Set([...taken, ...idsIn([...behind, ...over])]);
  const { parts, used } = drawDiagram(kind, steps, room, paint, { starter, taken: inUse });
  const planned = new Set<OutlineStep>();
  const note = (list: readonly PlanStep[]): void => {
    for (const { was, steps: under } of list) {
      if (was) planned.add(was);
      note(under);
    }
  };
  note(steps);
  const given = new Set([...inUse, ...idsIn(parts)]);
  const kept = leftovers(outline, used, (step) => !planned.has(step)).map((node) => withFreeIds(node, given));
  const { style } = diagram;
  return {
    ...diagram,
    diagram: kind,
    style: {
      ...style,
      ...(plainPx(style.width) === undefined ? { width: pxValue(room.w) } : {}),
      ...(plainPx(style.height) === undefined ? { height: pxValue(room.h) } : {}),
    },
    children: [...behind, ...parts, ...over, ...kept],
  };
}

function withFreeIds(node: SlideNode, given: Set<string>): SlideNode {
  const next = { ...node };
  if (next.id) {
    next.id = uniqueId(next.id, given);
    given.add(next.id);
  }
  if (next.kind === 'box') next.children = next.children.map((child) => withFreeIds(child, given));
  return next;
}

/** The words of a step changed to `words`, each line and letter that stays the same keeping its look. */
function withWords(diagram: BoxNode, { steps }: DiagramOutline, place: StepPlace, words: string): BoxNode | null {
  const step = stepAt(steps, place);
  const part = step?.card ?? step?.on?.part;
  if (!step || !part) return null;
  const [from, count] = step.on ? [step.on.line, 1] : [0, step.lines.length];
  const typed = step.on ? inOneLine(words) : words;
  const said = withLinesChanged(part.node, (lines) => {
    const [first, ...rest] = lines.slice(from, from + count);
    const own = first ? retyped([first, ...rest], typed) : [{ runs: [{ text: typed }], look: null, block: 0, text: 0 } satisfies StepLine & { text: number }];
    return [...lines.slice(0, from), ...own, ...lines.slice(from + count)];
  });
  if (nodeText(said) === nodeText(part.node)) return diagram;
  const node = withWordedNodes(said, (text) => {
    if (text.kind === 'textbox' || text.starter === undefined || keptStarter(text) !== undefined) return text;
    const { starter: _starter, ...rest } = text;
    return rest;
  });
  return { ...diagram, children: diagram.children.map((child, i) => (i === part.index ? node : child)) };
}

export interface ReadStep {
  place: StepPlace;
  /** Its words, lines and all. */
  words: string;
  /** Whether nobody has typed in it since it was added. */
  untouched: boolean;
  /** The child of the diagram its words are in. */
  index: number | undefined;
  /** How many steps are under it. */
  under: number;
}

/** The steps of a diagram in the order they are read. */
export function readSteps(diagram: BoxNode, starter?: string): ReadStep[] {
  return everyStep(readOutline(diagram).steps).map(({ step, place }) => {
    const words = wordsOf(step);
    const label = step.card?.node;
    let sample = false;
    if (label) withWordedNodes(label, (text) => ((sample ||= text.kind !== 'textbox' && saysStarter(text, text.starter)), text));
    return {
      place,
      words,
      untouched: step.on ? words === starter : sample,
      index: step.card?.index ?? step.shown[0]?.index ?? step.on?.part.index,
      under: step.steps.length,
    };
  });
}

/** The step the child at `index` of the diagram belongs to. */
export function stepOfChild(diagram: BoxNode, index: number): StepPlace | null {
  const own = everyStep(readOutline(diagram).steps).find(({ step }) =>
    [...step.shown, ...step.onward, ...step.inward, ...(step.said ? [step.said] : [])].some((part) => part.index === index),
  );
  return own?.place ?? null;
}

/** The step an added one goes after when none is chosen: the last around the middle of a hub or under the root of a tree, else the last of all. */
export function lastStep(diagram: BoxNode): StepPlace {
  const { kind, steps } = readOutline(diagram);
  const [root] = steps;
  if ((kind === 'hub' || kind === 'tree') && steps.length === 1 && root?.steps.length) return [0, root.steps.length - 1];
  return [Math.max(0, steps.length - 1)];
}
