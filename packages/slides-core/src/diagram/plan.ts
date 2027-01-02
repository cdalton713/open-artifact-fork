/** The steps a diagram is to have after an edit, each with the one it was. */

import { formatPartMark, parsePartMark, type StepPlace } from './part-mark.ts';
import { wordsOf, type OutlineStep } from './outline.ts';

export interface PlanStep {
  /** The step it was before the edit; undefined for an added one. */
  was?: OutlineStep;
  steps: PlanStep[];
}

export const STEP_MOVES = ['add', 'add-under', 'remove', 'earlier', 'later', 'indent', 'outdent'] as const;
export type StepMove = (typeof STEP_MOVES)[number];

export interface Plan {
  steps: PlanStep[];
  /** The step the edit was about: the added or moved one, or after a removal the one before it. */
  at: StepPlace;
}

export const planOf = (steps: readonly OutlineStep[]): PlanStep[] => steps.map((was) => ({ was, steps: planOf(was.steps) }));

/** A step deeper than its mark can say has no place. */
const nameable = (steps: readonly PlanStep[], around: StepPlace = []): boolean =>
  steps.every((step, i) => parsePartMark(formatPartMark({ step: [...around, i], role: 'card' })) !== null && nameable(step.steps, [...around, i]));

/** The steps with the list `place` is in rebuilt. */
function amongSiblings(steps: readonly PlanStep[], place: StepPlace, change: (siblings: PlanStep[], at: number) => PlanStep[]): PlanStep[] {
  const [n, ...rest] = place;
  if (n === undefined) return [...steps];
  if (!rest.length) return change([...steps], n);
  return steps.map((step, i) => (i === n ? { ...step, steps: amongSiblings(step.steps, rest, change) } : step));
}

function planned(steps: readonly PlanStep[], place: StepPlace): PlanStep | undefined {
  const [n, ...rest] = place;
  const step = steps[n ?? -1];
  return rest.length && step ? planned(step.steps, rest) : step;
}

/** The steps after an edit of the one at `place`, or null when it cannot be done to that one. */
export function planEdit(steps: readonly OutlineStep[], move: StepMove, place: StepPlace): Plan | null {
  const before = planOf(steps);
  const step = planned(before, place);
  if (!step) return move === 'add' && !steps.length ? { steps: [{ steps: [] }], at: [0] } : null;
  const parent = place.slice(0, -1);
  const n = place.at(-1)!;
  const count = (parent.length ? planned(before, parent)!.steps : before).length;
  const plan = ((): Plan | null => {
    switch (move) {
      case 'add':
        return { steps: amongSiblings(before, place, (all) => all.toSpliced(n + 1, 0, { steps: [] })), at: [...parent, n + 1] };
      case 'add-under':
        return { steps: amongSiblings(before, place, (all) => all.toSpliced(n, 1, { ...step, steps: [...step.steps, { steps: [] }] })), at: [...place, step.steps.length] };
      case 'remove': {
        // The steps under it that stand on their own take its place; those it says itself go with it.
        const left = step.steps.filter(({ was }) => was?.shown.length);
        if (count === 1 && !parent.length && !left.length) return null;
        return { steps: amongSiblings(before, place, (all) => all.toSpliced(n, 1, ...left)), at: n > 0 ? [...parent, n - 1] : left.length || count > 1 ? place : parent };
      }
      case 'earlier':
      case 'later': {
        const to = move === 'earlier' ? n - 1 : n + 1;
        if (to < 0 || to >= count) return null;
        return { steps: amongSiblings(before, place, (all) => all.toSpliced(n, 1).toSpliced(to, 0, step)), at: [...parent, to] };
      }
      case 'indent': {
        const around = n > 0 ? planned(before, [...parent, n - 1])! : null;
        if (!around) return null;
        const holder = { ...around, steps: [...around.steps, step] };
        return { steps: amongSiblings(before, place, (all) => all.toSpliced(n - 1, 2, holder)), at: [...parent, n - 1, around.steps.length] };
      }
      case 'outdent': {
        if (!parent.length) return null;
        const without = amongSiblings(before, place, (all) => all.toSpliced(n, 1));
        const at = [...parent.slice(0, -1), parent.at(-1)! + 1];
        return { steps: amongSiblings(without, parent, (all) => all.toSpliced(at.at(-1)!, 0, step)), at };
      }
    }
  })();
  return plan && nameable(plan.steps) ? plan : null;
}

/** Whether a diagram read again has the planned steps, saying the same words. An added one says `starter`. */
export function keepsPlan(read: readonly OutlineStep[], plan: readonly PlanStep[], starter: string): boolean {
  return (
    read.length === plan.length &&
    plan.every(({ was, steps }, i) => {
      const words = (text: string): string => text.replace(/\s+/g, ' ');
      return words(wordsOf(read[i]!)) === words(was ? wordsOf(was) : starter) && keepsPlan(read[i]!.steps, steps, starter);
    })
  );
}
