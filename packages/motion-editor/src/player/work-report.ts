import { isMediaSceneId, type SceneBuild, type ScenesFile } from '@openartifactsai/motion-core';
import { uiText } from '../i18n/labels.ts';
import type { AskedRequest } from '../stores/working.ts';
import { timeLeft, timeLeftWords, usualRange, type WorkCount, type WorkEstimate } from './work-estimate.ts';

export interface SceneWork extends WorkCount {
  missing: boolean;
}

/** A report for the previous list must not advance the estimate for a new edit. */
export function sceneWork(file: ScenesFile | null, scenes: readonly SceneBuild[] | null, working: boolean, asked: boolean): SceneWork | null | undefined {
  if (!working || !file) return null;
  if (!scenes || file.scenes.length !== scenes.length || file.scenes.some((s, i) => scenes[i]?.id !== s.id)) return undefined;
  const of = scenes.length;
  const total = (state: SceneBuild['state']) => scenes.filter((s) => s.state === state).length;
  const todo = total('todo');
  const failed = total('failed');
  if (todo) return { what: 'making', asked, of, toCome: todo + failed, missing: failed > 0 && todo + failed === of };
  const rough = total('rough');
  if (file.stage === 'final' && !rough && !failed) return null;
  return { what: 'finalizing', asked, of, toCome: rough + failed, missing: failed > 0 && (!rough || !total('final')) };
}

export function sceneNews(before: readonly SceneBuild[], after: readonly SceneBuild[]): string | null {
  const byId = new Map(before.map((s) => [s.id, s.state]));
  const was = after.map((s) => byId.get(s.id) ?? (isMediaSceneId(s.id, true) ? s.state : 'todo'));
  const done = after.filter((s) => s.state === 'final').length;
  if (done > was.filter((s) => s === 'final').length && (!was.includes('todo') ||
      after.some((s, i) => was[i] === 'rough' && s.state === 'final'))) {
    return uiText('{0} of {1} scenes finalized', done, after.length);
  }
  const ready = (state: SceneBuild['state']): boolean => state === 'rough' || state === 'final';
  const arrived = after.filter((s) => ready(s.state)).length;
  return arrived > was.filter(ready).length ? uiText('{0} of {1} scenes ready', arrived, after.length) : null;
}

export function actionHelp(button: AskedRequest | null): string {
  if (button === 'continue') return uiText('Press Continue to ask the agent to go on.');
  if (button === 'finalize') return uiText('Press Finalize to ask the agent to finalize the video.');
  return '';
}

export interface ProgressText {
  lead: string | null;
  left: string;
  say: string | null;
}

export function progressText(state: WorkEstimate, now: number): ProgressText | null {
  const result = timeLeft(state, now);
  if (result.kind === 'silent') return null;
  const making = state.work.what === 'making';
  const initial = !state.receivedFinal && (making ? state.work.toCome === state.work.of : state.work.asked && state.work.toCome > 0);
  const lead = initial ? (making ? uiText('Making your video') : uiText('Finalizing')) : state.work.toCome ? null : uiText('Finishing up');
  let say: string | null = null;
  if (result.kind === 'late') {
    say = initial
      ? making ? uiText('Making your video, taking longer than usual') : uiText('Finalizing, taking longer than usual')
      : state.work.toCome ? uiText('The agent is taking longer than usual') : uiText('Finishing up, taking longer than usual');
  } else if (initial) {
    const [lo, hi] = usualRange(state, state.began);
    if (making) {
      if (lo === hi) say = hi === 1 ? uiText('Making your video, usually about {0} minute', hi) : uiText('Making your video, usually about {0} minutes', hi);
      else say = hi === 1 ? uiText('Making your video, usually {0} to {1} minute', lo, hi) : uiText('Making your video, usually {0} to {1} minutes', lo, hi);
    } else {
      if (lo === hi) say = hi === 1 ? uiText('Finalizing, usually about {0} minute', hi) : uiText('Finalizing, usually about {0} minutes', hi);
      else say = hi === 1 ? uiText('Finalizing, usually {0} to {1} minute', lo, hi) : uiText('Finalizing, usually {0} to {1} minutes', lo, hi);
    }
  }
  return { lead, left: timeLeftWords(result), say };
}
