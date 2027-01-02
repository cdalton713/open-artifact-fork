/**
 * What each object of a slide does while presenting, read in one place for
 * the show, the exports and the Animate tab: the builds the page wrote
 * (`data-build-in` / `-out`), the settings laid over them (`data-timing`),
 * and the CSS animation a source deck gives the object itself.
 *
 * - Settings with an effect replace the way in, or with `exit` the way out,
 *   and take the object's own animation away.
 * - Settings without an effect only move what is there: written builds go to
 *   the step asked for, and the object's own animation waits for it. A loop
 *   runs from the start; asked to leave, it fades out on its step.
 * - Step 0 is the slide appearing: an entrance plays then, and nothing leaves.
 * - A trigger (`on:<id>`) keeps a build out of the slide's own steps until the
 *   element with that id is clicked (see click-triggers.ts). One that names
 *   nothing on the slide counts for nothing.
 */

import { findById, nodeText, type BuildPieces, type BuildSpec, type NodeTiming, type Slide, type SlideNode, type TimingEffect } from '@openartifactsai/slides-core';
import { endOpacity, parseAnimations, startingEntrance, type Animation, type Keyframes } from './motion.ts';

/** What starts a build. Without an order it takes the next number in the document. */
export interface BuildStart {
  order?: number;
  auto: boolean;
  /** Id of the element whose click plays it. */
  trigger?: string;
}

/** One way in or out. */
export interface Build extends BuildStart {
  effect: TimingEffect;
  by?: BuildPieces;
}

export interface ObjectBuilds {
  in?: Build;
  out?: Build;
  /** The object's own animation starts on this step instead of with the slide. */
  own?: BuildStart;
}

/** The settings on an object, if it has any besides `none`. */
export function timingOf(node: SlideNode): NodeTiming | undefined {
  return node.timing === 'none' ? undefined : node.timing;
}

/** Whether an object's own animation plays: not when builds or settings animate it, or turn it off. */
export function playsOwnMotion(node: SlideNode | undefined): boolean {
  return !node || !(node.buildIn || node.buildOut || node.timing === 'none' || timingOf(node)?.effect);
}

/** The animations a source deck's style sheet gives an object. Written builds replace them. */
export function ownAnimations(slide: Slide, node: SlideNode): Animation[] {
  if (!slide.motion || node.origin === undefined || node.buildIn || node.buildOut) return [];
  const declarations = slide.motion.elements[node.origin] ?? {};
  const starting = slide.motion.starting[node.origin];
  return [...parseAnimations(declarations), ...(starting ? startingEntrance('starting', starting, declarations)?.animations ?? [] : [])];
}

/** Whether a style sheet animates an object, which makes it a layer of its own for the whole show: what is stacked in it must not shift as the animation ends. */
export function keepsOwnLayer(slide: Slide, node: SlideNode): boolean {
  return node.origin !== undefined && playsOwnMotion(node) && parseAnimations(slide.motion?.elements[node.origin] ?? {}).length > 0;
}

/** The steps (0-based) an object's own animation follows: the one that starts it, and the one a loop fades away on. */
export function ownMotionSteps(slide: Slide, node: SlideNode, steps: ReadonlyArray<{ play?: number[]; exit: number[] }>): { starts?: number; leaves?: number } {
  const child = slide.children.indexOf(node);
  if (child < 0) return {};
  const starts = steps.findIndex((step) => step.play?.includes(child));
  const leaves = steps.findIndex((step) => step.exit.includes(child));
  return { ...(starts >= 0 && { starts }), ...(leaves >= 0 && { leaves }) };
}

/** An animation that never stops cannot wait for a step. */
export function isEndless(animations: readonly Animation[]): boolean {
  return animations.some((animation) => animation.iterations === Infinity);
}

/** The element whose click plays a build, if the slide has it. */
export function triggerOn(slide: Slide, { trigger }: Pick<BuildStart, 'trigger'>): string | undefined {
  return trigger && findById(slide, trigger) ? trigger : undefined;
}

const written = (spec: BuildSpec | undefined): Build | undefined => spec && { ...spec, auto: Boolean(spec.auto) };

/** The builds of an object. `own` is what {@link ownAnimations} reads for it. */
export function objectBuilds(node: SlideNode, own: readonly Animation[] = []): ObjectBuilds {
  const enter = written(node.buildIn);
  const leave = written(node.buildOut);
  if (node.timing === 'none') return {};
  const timing = timingOf(node);
  if (!timing) return { ...(enter && { in: enter }), ...(leave && { out: leave }) };

  const first = enter ?? leave;
  const order = timing.step ?? first?.order;
  const trigger = order === 0 ? undefined : timing.trigger ?? first?.trigger;
  const auto = order === 0 || (timing.auto ?? first?.auto ?? false);
  const start: BuildStart = { order, auto, ...(trigger && { trigger }) };
  if (own.length > 0 && !timing.effect) {
    if (!order && !trigger) return {};
    if (!isEndless(own)) return { own: start };
    return timing.exit ? { out: { effect: 'fade', ...start } } : {};
  }

  const effect = timing.effect ?? first?.effect ?? 'fade';
  const leaving = timing.effect || !first ? Boolean(timing.exit) : !enter;
  if (leaving) return order === 0 ? {} : { out: { effect, ...start } };
  const out = laterExit(enter && leave, timing, effect, order);
  return { in: { effect, ...start, ...(enter?.by && order !== 0 && { by: enter.by }) }, ...(out && { out }) };
}

/** The way out of an object that also comes in: after its entrance, whatever number it asks for. */
function laterExit(leave: Build | undefined, timing: NodeTiming, effect: TimingEffect, enters: number | undefined): Build | undefined {
  if (timing.leaves === 0) return undefined;
  if (!leave) return timing.leaves ? { effect, order: timing.leaves, auto: false } : undefined;
  const order = timing.leaves ?? leave.order;
  if (order === undefined || enters === undefined || order > enters) return { ...leave, order };
  return { ...leave, order: enters + 1, auto: false };
}

/**
 * Whether an object set to leave goes the way the page itself wrote: by its
 * own animation ending unseen, or by its written exit.
 */
export function leavesByItself(slide: Slide, node: SlideNode, keyframes: ReadonlyMap<string, Keyframes>): boolean {
  const timing = timingOf(node);
  if (!timing?.exit || timing.effect) return false;
  const own = ownAnimations(slide, node);
  if (own.length === 0) return node.buildOut !== undefined;
  const ends = own.map((animation) => endOpacity(animation, keyframes)).filter((opacity) => opacity !== undefined);
  return ends.at(-1) === 0;
}

/** Most steps the parts of one object take without being numbered themselves. */
const PIECES_MAX = 49;

/**
 * The parts a by-piece build brings in, each with how far after the build's
 * own number it comes: a text's lines, a list's or text box's items, a box's
 * children. Lines with a `step` of their own (`data-lines`) follow it, and
 * then the ones without stay where they are; otherwise the parts come one by
 * one before the next number. Blank lines are passed over. Null for an object
 * that comes in whole.
 */
export function buildPieces(node: SlideNode, by: BuildPieces): Array<{ piece: number; after: number }> | null {
  const parts = pieceTexts(node);
  if (!parts || (node.kind === 'box' && parts.length < 2)) return null;
  const looks = node.kind === 'text' || node.kind === 'list' || node.kind === 'textbox' ? node.lineLooks : undefined;
  const stepped = by === 'lines' && looks?.some((look) => look?.step !== undefined);
  const shown = parts.map((part, piece) => ({ ...part, piece, step: looks?.[piece]?.step }))
    .filter(({ blank, level, step }) => !blank && (stepped ? step !== undefined : by === 'lines' || level === 0));
  if (shown.length === 0) return null;
  return shown.map(({ piece, step }, i) => ({ piece, after: stepped ? step! : Math.min(i, PIECES_MAX) / shown.length }));
}

/** The parts of an object that can come in on their own, in drawing order. */
function pieceTexts(node: SlideNode): Array<{ blank: boolean; level: number }> | null {
  const line = (text: string, level = 0) => ({ blank: !text.trim(), level });
  switch (node.kind) {
    case 'text':
      return nodeText(node).split('\n').map((text) => line(text));
    case 'list':
      return node.items.map((item) => line(item.runs.map((run) => run.text).join(''), item.level));
    case 'textbox':
      return node.blocks.flatMap((block) => (block.kind === 'list' ? pieceTexts(block)! : [line(nodeText(block))]));
    case 'box':
      return node.children.map(() => ({ blank: false, level: 0 }));
    default:
      return null;
  }
}
