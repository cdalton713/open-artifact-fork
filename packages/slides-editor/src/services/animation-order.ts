/**
 * The animations of a slide as the Animate tab lists and changes them.
 *
 * What an object does is read in builds.ts; here every change goes into its
 * `data-timing`, on top of what the page itself wrote. So the page's own
 * `data-build-in` / `-out` and CSS animations are still there once the
 * settings are taken away again.
 */

import {
  LIMITS,
  isPinned,
  nodeAt,
  updateNodeAt,
  walkNodes,
  type NodePath,
  type NodeTiming,
  type Slide,
  type SlideNode,
  type Timing,
  type TimingEffect,
} from '@openartifactsai/slides-core';
import { buildPieces, isEndless, leavesByItself, objectBuilds, ownAnimations, timingOf, triggerOn } from './builds.ts';
import { retimeAnimations, type Keyframes } from './motion.ts';
import { buildNumbers } from './present.ts';

/** The deck's `@keyframes`, which tell whether an object's own animation leaves it unseen. */
type KeyframeRules = ReadonlyMap<string, Keyframes>;

const NO_RULES: KeyframeRules = new Map();

export interface AnimationItem {
  path: NodePath;
  node: SlideNode;
  /** 0 plays as the slide appears. */
  step: number;
  /** Absent for an object that plays the animation its page gave it. */
  effect?: TimingEffect;
  exit: boolean;
  auto: boolean;
  withPrev: boolean;
  duration: number;
  delay: number;
  easing?: string;
  /** Id of the element whose click plays it. */
  trigger?: string;
  /** Runs for the whole slide, or waits for a click on an element: no step to move it to. */
  fixed: boolean;
}

const DURATION = 500;

/** Collects every animated object on `slide` in playback order. */
export function slideAnimations(slide: Slide, keyframes: KeyframeRules = NO_RULES): AnimationItem[] {
  const { places } = buildNumbers(slide);
  const items: AnimationItem[] = [];
  walkNodes(slide, (node, path) => {
    const item = readAnimation(slide, node, path, places, keyframes);
    if (item) items.push(item);
  });
  return items.sort((a, b) => a.step - b.step);
}

/** The animation of the object at `path`, if it has one that is not turned off. */
export function animationAt(slide: Slide, path: NodePath, keyframes: KeyframeRules = NO_RULES): AnimationItem | undefined {
  const node = nodeAt(slide, path);
  return node && readAnimation(slide, node, path, buildNumbers(slide).places, keyframes);
}

function readAnimation(slide: Slide, node: SlideNode, path: NodePath, places: ReadonlyMap<number, number>, keyframes: KeyframeRules): AnimationItem | undefined {
  if (node.timing === 'none') return undefined;
  const timing = timingOf(node);
  const own = ownAnimationsAt(slide, node, path);
  const builds = objectBuilds(node, own);
  const build = builds.in ?? builds.out;
  if (!timing && !build && own.length === 0) return undefined;

  const place = (path.length === 1 && places.get(path[0]!)) || 1;
  const trigger = triggerOn(slide, builds.own ?? build ?? {});
  const shared = { path, node, withPrev: Boolean(timing?.with), ...(trigger && { trigger }) };
  if (own.length > 0 && !timing?.effect) {
    const [first] = retimeAnimations(own, timing ?? {});
    const { order = trigger ? place : 0, auto = false } = builds.own ?? builds.out ?? {};
    return {
      ...shared,
      step: order,
      exit: builds.out !== undefined || (builds.own !== undefined && leavesByItself(slide, node, keyframes)),
      auto,
      duration: first!.duration,
      delay: first!.delay,
      easing: first!.timing,
      fixed: trigger !== undefined || (isEndless(own) && !builds.out),
    };
  }
  return {
    ...shared,
    step: timing?.step ?? build?.order ?? place,
    effect: timing?.effect ?? build?.effect ?? 'fade',
    exit: !builds.in,
    auto: build?.auto ?? Boolean(timing?.auto),
    duration: timing?.duration ?? DURATION,
    delay: timing?.delay ?? 0,
    easing: timing?.easing,
    fixed: trigger !== undefined,
  };
}

const ownAnimationsAt = (slide: Slide, node: SlideNode, path: NodePath) => (path.length === 1 && isPinned(node) ? ownAnimations(slide, node) : []);

/** Whether the page gives the object at `path` an animation of its own to go back to. */
export function hasOwnAnimation(slide: Slide, path: NodePath): boolean {
  const node = nodeAt(slide, path);
  return node !== undefined && ownAnimationsAt(slide, node, path).length > 0;
}

/** Next click step number for a new animation on `slide`. */
export function nextAnimationStep(slide: Slide): number {
  const steps = slideAnimations(slide).filter((item) => !item.trigger).map((item) => item.step);
  return Math.min(LIMITS.buildOrder, Math.max(buildNumbers(slide).last, ...steps) + 1);
}

/** Sets or takes away `data-timing` on the node at `path`. What the page itself wrote stays. */
export function setNodeTiming(slide: Slide, path: NodePath, timing: Timing | null): Slide {
  return updateNodeAt(slide, path, (node) => {
    const { timing: _before, ...rest } = node;
    return timing ? { ...rest, timing } : rest;
  });
}

/** The settings of an animation with `patch` laid over them; `undefined` takes a setting away. */
function retimed(node: SlideNode, patch: NodeTiming): NodeTiming {
  return Object.fromEntries(Object.entries({ ...timingOf(node), ...patch }).filter(([, value]) => value !== undefined));
}

/** Changes settings of the object at `path`. Clips that come after its step go along when it moves to another. */
export function changeTiming(slide: Slide, path: NodePath, patch: NodeTiming): Slide {
  const item = animationAt(slide, path);
  if (!item) return slide;
  const next = setNodeTiming(slide, path, retimed(item.node, patch));
  return patch.step === undefined || patch.step === item.step ? next : moveClips(next, slide, new Map([[item.path, patch.step]]));
}

/**
 * Gives the object at `path` an effect, or with `undefined` gives it back
 * the animation of its page. Each effect starts from its own distance, time
 * and easing. An object that leaves still leaves; one that is new to the
 * list comes last, on a click.
 */
export function changeEffect(slide: Slide, path: NodePath, effect: TimingEffect | undefined, keyframes: KeyframeRules = NO_RULES): Slide {
  const node = nodeAt(slide, path);
  if (!node) return slide;
  const item = animationAt(slide, path, keyframes);
  const fresh = { effect, x: undefined, y: undefined, duration: undefined, easing: undefined };
  if (!item) {
    return setNodeTiming(revealed(slide, path), path, retimed(node, { ...fresh, step: nextAnimationStep(slide), auto: false, leaves: node.buildOut && 0 }));
  }
  if (effect) {
    const step = timingOf(node)?.step ?? (item.effect || item.trigger ? undefined : item.step);
    const timing = retimed(node, { ...fresh, step, exit: item.exit || undefined, ...stillLeaving(slide, node, keyframes) });
    return setNodeTiming(revealed(slide, path), path, timing);
  }
  const timing = retimed(node, { ...fresh, ...stillLeaving(slide, node, keyframes) });
  const back = setNodeTiming(slide, path, timing);
  return leavesByItself(back, nodeAt(back, path)!, keyframes) ? back : setNodeTiming(slide, path, retimed({ ...node, timing }, { exit: undefined }));
}

/** An object that leaves the way its page wrote keeps to one exit when that way is changed. */
function stillLeaving(slide: Slide, node: SlideNode, keyframes: KeyframeRules): NodeTiming {
  return node.buildOut && leavesByItself(slide, node, keyframes) ? { leaves: 0 } : {};
}

/** An object kept unseen for its own animation to bring in shows once something else does. */
function revealed(slide: Slide, path: NodePath): Slide {
  if (!hasOwnAnimation(slide, path)) return slide;
  return updateNodeAt(slide, path, (node) => (node.style.opacity !== undefined && Number(node.style.opacity) === 0 ? { ...node, style: { ...node.style, opacity: '1' } } : node));
}

/** Turns an animation into an exit or an entrance. Nothing leaves as its slide appears, so an exit made there waits for a click of its own. */
export function changeExit(slide: Slide, path: NodePath, exit: boolean, keyframes: KeyframeRules = NO_RULES): Slide {
  const before = animationAt(slide, path, keyframes);
  if (!before) return slide;
  const started = exit && before.step === 0 ? changeStart(slide, path, 'click') : slide;
  const node = nodeAt(started, path)!;
  return setNodeTiming(started, path, retimed(node, { effect: before.effect, exit: exit || undefined, ...stillLeaving(slide, before.node, keyframes) }));
}

export type StartMode = 'click' | 'with' | 'after';

/** What starts an animation. One that plays as the slide appears gets a step at the end when it is to wait for a click. */
export function changeStart(slide: Slide, path: NodePath, mode: StartMode): Slide {
  const item = animationAt(slide, path);
  if (!item) return slide;
  const written = item.node.buildIn ?? item.node.buildOut;
  return changeTiming(slide, path, {
    with: mode === 'with' ? true : undefined,
    auto: mode === 'after' ? true : written?.auto ? false : undefined,
    ...(mode === 'click' && item.step === 0 && { step: nextAnimationStep(slide) }),
  });
}

/**
 * Takes the settings of the object at `path` away, back to what its page
 * wrote. With no settings on it, the page's own animation is turned off.
 */
export function removeAnimation(slide: Slide, path: NodePath): Slide {
  const node = nodeAt(slide, path);
  if (!node) return slide;
  if (!timingOf(node)) return setNodeTiming(revealed(slide, path), path, 'none');
  return setNodeTiming(isBareByLines(node) ? withoutBuildIn(slide, path) : slide, path, null);
}

/** Whether the object at `path` can come in one line, item or child at a time. */
export function canSplit(item: AnimationItem): boolean {
  return item.effect !== undefined && !item.exit && item.step > 0 && item.path.length === 1 && isPinned(item.node) && (buildPieces(item.node, 'lines')?.length ?? 0) > 1;
}

/** Brings the object at `path` in line by line, or whole again. */
export function setByLines(slide: Slide, path: NodePath, on: boolean): Slide {
  if (!on && isBareByLines(nodeAt(slide, path))) return withoutBuildIn(slide, path);
  return updateNodeAt(slide, path, (node) => {
    const { by: _by, ...whole } = node.buildIn ?? { effect: 'fade' as const };
    return { ...node, buildIn: on ? { ...whole, by: 'lines' } : whole };
  });
}

/** A `data-build-in` that says only "line by line" next to settings that say the rest. */
function isBareByLines(node: SlideNode | undefined): boolean {
  return Boolean(node?.buildIn?.by && node.buildIn.order === undefined && !node.buildIn.auto && !node.buildIn.trigger && timingOf(node)?.effect);
}

function withoutBuildIn(slide: Slide, path: NodePath): Slide {
  return updateNodeAt(slide, path, ({ buildIn: _buildIn, ...rest }) => rest);
}

/** The step an animation goes to when it trades places with a neighbour, or undefined when it cannot. */
function tradedStep(moved: AnimationItem, other: AnimationItem, delta: -1 | 1): number | undefined {
  if (moved.fixed) return undefined;
  const shares = other.step === moved.step;
  const to = shares ? Math.min(LIMITS.buildOrder, Math.max(1, moved.step + delta)) : other.step;
  if (shares && (to - moved.step) * delta <= 0) return undefined;
  const leavesAtOnce = (to === 0 && moved.exit) || (moved.step === 0 && !shares && other.exit);
  return leavesAtOnce ? undefined : to;
}

/** The animation a move goes past: the next one that is not waiting for a click on an element. */
function neighbour(items: readonly AnimationItem[], index: number, delta: -1 | 1): AnimationItem | undefined {
  let at = index + delta;
  while (items[at]?.trigger) at += delta;
  return items[at];
}

/** Whether {@link moveAnimationItem} would do anything. */
export function canMoveAnimation(items: readonly AnimationItem[], index: number, delta: -1 | 1): boolean {
  const moved = items[index];
  const other = neighbour(items, index, delta);
  return Boolean(moved && other && tradedStep(moved, other, delta) !== undefined);
}

/** Reorders two animations by swapping their `step` numbers. */
export function moveAnimationItem(slide: Slide, index: number, delta: -1 | 1, keyframes: KeyframeRules = NO_RULES): Slide {
  const list = slideAnimations(slide, keyframes);
  const moved = list[index];
  const other = neighbour(list, index, delta);
  if (!moved || !other) return slide;
  const to = tradedStep(moved, other, delta);
  if (to === undefined) return slide;
  const steps = new Map([[moved.path, to]]);
  if (!other.fixed && other.step !== moved.step) steps.set(other.path, moved.step);
  let next = slide;
  for (const [path, step] of steps) next = setNodeTiming(next, path, retimed(nodeAt(next, path)!, { step }));
  return moveClips(next, slide, steps);
}

/**
 * A clip that comes after a step (`data-video-after`) stays behind the
 * animation it followed there when that one goes to another step. Where
 * several share the step, one that stayed keeps the clip.
 */
function moveClips(slide: Slide, before: Slide, steps: ReadonlyMap<NodePath, number>): Slide {
  const items = slideAnimations(before).filter((item) => !item.trigger);
  const goesTo = new Map([...steps].map(([path, step]) => [path.join('.'), step]));
  let next = slide;
  walkNodes(before, (node, path) => {
    if (node.kind !== 'image' || typeof node.video?.after !== 'number') return;
    const { after, ...video } = node.video;
    const reached = Math.max(...items.map((item) => item.step).filter((step) => step <= after));
    const there = items.filter((item) => item.step === reached).map((item) => goesTo.get(item.path.join('.')));
    if (there.length === 0 || there.includes(undefined)) return;
    const to = there[0]!;
    next = updateNodeAt(next, path, (clip) => ({ ...clip, video: to > 0 ? { ...video, after: to } : video }));
  });
  return next;
}
