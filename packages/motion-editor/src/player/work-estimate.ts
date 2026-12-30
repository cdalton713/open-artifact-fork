/**
 * How long the agent's work on the scenes may still take: a usual range until a scene has come in while the page
 * watched, then minutes left from the scenes' own pace, and "late" once a scene takes far longer than it should.
 * Pure: the working bar feeds it the scene count and the time.
 */

import { uiText } from '../i18n/labels.ts';
import { TIME_LEFT_SETTINGS } from '@openartifactsai/motion-core';

export type WorkWhat = 'making' | 'finalizing';

/** The scenes the agent is on: making them or finalizing them, `toCome` still to do, of `of`. */
export interface WorkCount {
  what: WorkWhat;
  toCome: number;
  of: number;
  asked?: boolean;
  guessed?: boolean;
}

export interface WorkEstimate {
  work: WorkCount;
  /** When this work began (ms), and when the scene now under way began. */
  began: number;
  mark: number;
  /** Seconds the scenes timed so far took, and how many. */
  spent: number;
  timed: number;
  sample: 'first' | 'away' | 'back' | 'waiting' | 'measured';
  closing: boolean;
  receivedFinal: boolean;
  display: number | 'late' | null;
}

export type WorkSettings = typeof TIME_LEFT_SETTINGS;

export function stableMinutes(previous: number | null, remaining: number): number {
  const next = roundEtaMinutes(remaining);
  if (previous === null || next === previous) return next;
  if (next > previous) return roundEtaMinutes(remaining * 0.75) > previous ? next : previous;
  return roundEtaMinutes(remaining + 10) < previous ? next : previous;
}

function start(work: WorkCount, now: number, previous: WorkEstimate | null): WorkEstimate {
  return {
    work, began: previous?.work.what === work.what ? previous.began : now, mark: now,
    spent: 0, timed: 0, sample: 'first', closing: false, receivedFinal: previous?.receivedFinal ?? false, display: null,
  };
}

function updateCount(state: WorkEstimate | null, report: WorkCount, now: number, settings: WorkSettings): WorkEstimate {
  if (!state) return start(report, now, null);
  const old = state.work;
  const completed = old.toCome - report.toCome;
  const closing = old.what === 'making' && report.what === 'finalizing'
    && (!report.toCome || completed > 0 || (state.closing && completed === 0));
  const work: WorkCount = closing ? { ...report, what: 'making' } : report;
  if (old.what !== work.what || old.of !== work.of || completed < 0) return start(work, now, state);
  const measured = state.sample === 'measured';
  if (!completed) {
    if (!!old.guessed !== !!work.guessed) return { ...state, work, sample: state.sample === 'back' ? 'back' : 'waiting', mark: now, display: null };
    return work.asked === old.asked ? state : { ...state, work, display: measured ? state.display : null };
  }
  // The first arrival sets the clock. Ignore partial samples and time spent with the page hidden.
  const seconds = Math.max(0, now - state.mark) / 1000;
  const samples = measured && seconds > 0 ? completed : 0;
  const cap = currentBudget(state, settings) * settings.lateTimes * samples;
  return {
    ...state, work, closing, mark: now, timed: state.timed + samples, spent: state.spent + Math.min(cap, seconds),
    receivedFinal: state.receivedFinal || work.what === 'finalizing',
    sample: state.sample === 'back' && seconds <= 5 ? 'waiting' : 'measured',
    display: state.display === 'late' ? null : state.display,
  };
}

export function advanceEstimate(
  previous: WorkEstimate | null,
  work: WorkCount | null | undefined,
  now: number,
  away = false,
  settings: WorkSettings = TIME_LEFT_SETTINGS,
): WorkEstimate | null {
  if (work === null) return null;
  if (away) {
    const state = previous ?? (work && start(work, now, null));
    if (!state || state.sample === 'away') return state ?? null;
    return { ...state, sample: 'away', display: state.sample === 'measured' ? null : state.display };
  }
  const prior = previous?.sample === 'away' ? { ...previous, mark: now, sample: 'back' as const } : previous;
  const state = work ? updateCount(prior, work, now, settings) : prior;
  if (!state) return null;
  const display = nextDisplay(state, now, settings);
  return state.display === display ? state : { ...state, display };
}

/** The estimate with `ms` left out of its clock: the time the agent waited on the person's answer. */
export function pauseEstimate(estimate: WorkEstimate | null, ms: number): WorkEstimate | null {
  return estimate === null || ms <= 0 ? estimate : { ...estimate, began: estimate.began + ms, mark: estimate.mark + ms };
}

const averageScene = (estimate: WorkEstimate, settings: WorkSettings): number =>
  (settings[estimate.work.what].sceneS + estimate.spent) / (1 + estimate.timed);

const currentBudget = (estimate: WorkEstimate, settings: WorkSettings): number =>
  estimate.work.toCome > 0 ? averageScene(estimate, settings) : settings[estimate.work.what].finishS;

/** Whole minutes; under 45 seconds is 0 ("Finishing up"). */
export const roundEtaMinutes = (seconds: number): number => (seconds < 45 ? 0 : Math.round(seconds / 60));

/** The minutes range a first estimate gives, before any scene came in. */
export function usualRange(estimate: WorkEstimate, now: number, settings: WorkSettings = TIME_LEFT_SETTINGS): [number, number] {
  if (estimate.work.what === 'finalizing') return [settings.finalizing.usualFromMin, settings.finalizing.usualToMin];
  const spent = Math.max(0, now - estimate.began) / 1000;
  const { making } = settings;
  const [from, to] = [making.firstFromS, making.firstToS].map((first) =>
    Math.max(1, Math.round((Math.max(0, first - spent) + Math.max(0, estimate.work.of - 1) * making.sceneS + making.finishS) / 60)),
  );
  return [from!, to!];
}

export type TimeLeft =
  | { kind: 'usual'; range: [number, number]; countingDown: boolean }
  | { kind: 'left'; minutes: number }
  | { kind: 'late' }
  | { kind: 'silent' };

function offersRange(state: WorkEstimate, settings: WorkSettings): boolean {
  const { work } = state;
  if (state.receivedFinal) return false;
  if (work.what === 'making') return work.toCome === work.of && settings.making.firstToS > 0;
  return !!work.asked && work.toCome > 0 && settings.finalizing.usualToMin > 0;
}

function nextDisplay(state: WorkEstimate, now: number, settings: WorkSettings): WorkEstimate['display'] {
  const elapsed = Math.max(0, now - state.mark) / 1000;
  if (state.sample === 'away') return state.display;
  if (state.sample !== 'measured') {
    const expired = state.work.what === 'making'
      ? elapsed > 5 && now - state.began > settings.making.firstToS * 1000
      : elapsed > settings.finalizing.usualToMin * 60;
    return state.display === 'late' || (expired && offersRange(state, settings)) ? 'late' : null;
  }
  const budget = currentBudget(state, settings);
  if (elapsed > Math.max(settings.lateS, budget * settings.lateTimes)) return state.work.guessed ? null : 'late';
  if (state.display === 'late') return 'late';
  const queued = state.work.toCome
    ? (state.work.toCome - 1) * averageScene(state, settings) + settings[state.work.what].finishS
    : 0;
  return stableMinutes(state.display, queued + Math.max(0, budget - elapsed));
}

export function timeLeft(estimate: WorkEstimate, now: number, settings: WorkSettings = TIME_LEFT_SETTINGS): TimeLeft {
  const display = nextDisplay(estimate, now, settings);
  if (display === 'late') return { kind: 'late' };
  if (display !== null) return { kind: 'left', minutes: display };
  if (!offersRange(estimate, settings)) return { kind: 'silent' };
  const range = usualRange(estimate, now, settings);
  const initial = usualRange(estimate, estimate.began, settings);
  return { kind: 'usual', range, countingDown: range.some((n, i) => n !== initial[i]) };
}

export function timeLeftWords(left: TimeLeft): string {
  switch (left.kind) {
    case 'usual': {
      const [from, to] = left.range;
      if (left.countingDown) return from === to ? uiText('about {0} min left', to) : uiText('{0} to {1} min left', from, to);
      return from === to ? uiText('usually about {0} min', to) : uiText('usually {0} to {1} min', from, to);
    }
    case 'left':
      return left.minutes === 0 ? uiText('less than a minute left') : uiText('about {0} min left', left.minutes);
    case 'late':
      return uiText('taking longer than usual');
    case 'silent':
      return '';
    default: {
      const never: never = left;
      return never;
    }
  }
}
