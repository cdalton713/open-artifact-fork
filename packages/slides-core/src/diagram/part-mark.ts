/**
 * `data-item`: which step of a diagram an element in it belongs to, and as what.
 *
 *   1.2    the second step under the first: its card, label or badge
 *   1.2@   its picture
 *   1+     a card that also says the steps under it, a line each
 *   1*     the box that says the steps under it, a line each
 *   1~     what leads on from the step: a line, an arrow
 *   ~1.2   the line that comes into the step from the one it is under
 *
 * An element without one is no part of a step.
 */

/** Places counted from 0, from the outermost step in: `1.2` is `[0, 1]`. */
export type StepPlace = readonly number[];

export type PartRole = 'card' | 'art' | 'whole' | 'substeps' | 'onward' | 'inward';

export interface PartMark {
  step: StepPlace;
  role: PartRole;
}

const SUFFIXES: Readonly<Record<string, PartRole>> = { '': 'card', '@': 'art', '+': 'whole', '*': 'substeps', '~': 'onward' };
const GRAMMAR = /^(~?)([1-9]\d{0,2}(?:\.[1-9]\d{0,2}){0,5})([@+*~]?)$/;

export function parsePartMark(raw: string | undefined): PartMark | null {
  const [, before, place, suffix] = GRAMMAR.exec(raw?.trim() ?? '') ?? [];
  if (place === undefined || (before && suffix)) return null;
  return { step: place.split('.').map((n) => Number(n) - 1), role: before ? 'inward' : SUFFIXES[suffix ?? '']! };
}

/** A step as people count it: `1.2`. */
export function stepName(step: StepPlace): string {
  return step.map((n) => n + 1).join('.');
}

export function formatPartMark({ step, role }: PartMark): string {
  if (role === 'inward') return `~${stepName(step)}`;
  const suffix = Object.keys(SUFFIXES).find((key) => SUFFIXES[key] === role)!;
  return stepName(step) + suffix;
}

export function sameStep(a: StepPlace, b: StepPlace): boolean {
  return a.length === b.length && a.every((n, i) => n === b[i]);
}
