/**
 * Changes made from the format bar to an item while its text is being
 * typed (its size, color, alignment…): what each one changed, so ⌘Z and
 * ⇧⌘Z in the text can take it back or bring it again while the words are
 * as they were right after it.
 */

import { ridesHost, type BoardElement, type ElementId, type HostRider, type followTextFrame } from '@openartifactsai/whiteboard-core';

interface RiderChange {
  was: HostRider;
  now: HostRider;
}

/** One change to an item's fields (not its words) while it was typed in. */
export interface FieldStep {
  /** The item's words right after the change. */
  words: string;
  /** The fields the change set. */
  fields: readonly string[];
  /** Their values before the change. */
  was: Readonly<Record<string, unknown>>;
  /** Their values after it. */
  now: Readonly<Record<string, unknown>>;
  riders?: ReadonlyMap<ElementId, RiderChange>;
}

const fieldsOf = (element: BoardElement): Readonly<Record<string, unknown>> => ({ ...element });

const sameValue = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * The step a change made to an item, or `undefined` when the change
 * touched its words or nothing at all (typing is the browser's to undo).
 */
export function fieldStepOf(before: BoardElement, after: BoardElement): FieldStep | undefined {
  const was = fieldsOf(before);
  const now = fieldsOf(after);
  if (!sameValue(was.text, now.text)) return undefined;
  const fields = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((field) => !sameValue(was[field], now[field]));
  if (fields.length === 0) return undefined;
  const pick = (from: Readonly<Record<string, unknown>>) => Object.fromEntries(fields.map((field) => [field, from[field]]));
  return { words: typeof now.text === 'string' ? now.text : '', fields, was: pick(was), now: pick(now) };
}

/**
 * Whether undoing (or redoing) a step still fits the item: its words are
 * those the step left, and its fields hold what the step left them at
 * (what it found them at, for a redo).
 */
export function fieldStepFits(step: FieldStep, element: BoardElement, direction: 'undo' | 'redo'): boolean {
  const current = fieldsOf(element);
  if (current.text !== step.words) return false;
  const expected = direction === 'undo' ? step.now : step.was;
  return step.fields.every((field) => sameValue(current[field], expected[field]));
}

/** `element` with `values` set on it (a field set to `undefined` is taken off). */
export function withFields<T extends BoardElement>(element: T, values: Readonly<Record<string, unknown>>): T {
  const next: Record<string, unknown> = { ...element };
  for (const [field, value] of Object.entries(values)) {
    if (value === undefined) delete next[field];
    else next[field] = value;
  }
  return next as T;
}

/** Keep the positions of marks that moved with the frame during this edit. */
export function includeRiders(step: FieldStep, host: ElementId, previous: readonly BoardElement[], next: readonly BoardElement[]): FieldStep {
  if (!step.fields.some(key => ['x', 'y', 'w', 'h', 'turn', 'wrap'].includes(key))) return step;
  const before = new Map<ElementId, HostRider>();
  for (const item of previous) if (ridesHost(item) && item.on?.[0] === host) before.set(item.id, item);
  if (!before.size) return step;
  const riders = new Map<ElementId, RiderChange>();
  for (const item of next) {
    const was = before.get(item.id);
    if (was && ridesHost(item) && item.on?.[0] === host && (was.x !== item.x || was.y !== item.y || !sameValue(was.on, item.on))) {
      riders.set(item.id, { was, now: item });
    }
  }
  return riders.size ? { ...step, riders } : step;
}

export function joinFieldSteps(start: FieldStep, end: FieldStep): FieldStep {
  const fields = [...new Set([...start.fields, ...end.fields])];
  const riders = new Map(start.riders);
  for (const [id, pair] of end.riders ?? []) riders.set(id, { was: riders.get(id)?.was ?? pair.was, now: pair.now });
  return {
    words: end.words, fields, was: { ...end.was, ...start.was }, now: { ...start.now, ...end.now },
    ...(riders.size ? { riders } : {}),
  };
}

export function adjustFieldStep(step: FieldStep, frame: NonNullable<ReturnType<typeof followTextFrame>>): FieldStep {
  const next = { ...step, was: frame.anchor(step.was), now: frame.anchor(step.now) };
  if (step.riders) next.riders = new Map([...step.riders].map(([id, { was, now }]) => [id, { was: frame.attached(was), now: frame.attached(now) }]));
  return next;
}

export function replayFieldStep(items: readonly BoardElement[], host: ElementId, step: FieldStep, direction: 'undo' | 'redo'): BoardElement[] {
  const key = direction === 'undo' ? 'was' : 'now';
  return items.map(item => {
    if (item.id === host) return withFields(item, step[key]);
    const change = step.riders?.get(item.id);
    if (!change || !ridesHost(item) || item.on?.[0] !== host) return item;
    const from = key === 'was' ? change.now : change.was;
    if (item.type !== from.type || Math.hypot(item.x - from.x, item.y - from.y) > 0.01) return item;
    const { x, y, on } = change[key];
    return { ...item, x, y, on };
  });
}
