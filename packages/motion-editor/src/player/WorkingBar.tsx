import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { SceneBuild } from '@openartifactsai/motion-core';
import { announce } from '@openartifactsai/editor-kit';
import { useFilm } from '../stores/film.ts';
import { uiText } from '../i18n/labels.ts';
import { Button } from '@openartifactsai/ui';
import { askContinue, askFinalize } from '../agent/requests.ts';
import { useWorking } from '../stores/working.ts';
import { useSceneSummary } from './scene-summary.ts';
import { seemsStopped, workingBarView } from './waiting.ts';
import { useWaitingAnnouncement } from './waiting-announcement.ts';
import { advanceEstimate, pauseEstimate, type WorkEstimate } from './work-estimate.ts';
import { actionHelp, progressText, sceneNews, sceneWork, type ProgressText } from './work-report.ts';
import * as words from './words.ts';

const MANY_PIPS = 12;
const STOPPED_CHECK_MS = 5000;

/** Whether the agent seems to have stopped, checked every few seconds. */
function useSeemsStopped(missing: number): boolean {
  const activity = useWorking((s) => s.activity);
  const lastWrite = useWorking((s) => s.lastFilmWriteAt);
  const readOnly = useWorking((s) => !s.canAsk);
  const waitsOnYou = useWorking((s) => s.waitsOnYou);
  const [opened] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (missing === 0) return;
    const timer = setInterval(() => setNow(Date.now()), STOPPED_CHECK_MS);
    return () => clearInterval(timer);
  }, [missing]);
  return seemsStopped({ missing, activity, lastWriteAt: lastWrite ?? opened, now, readOnly, waitsOnYou });
}

function useProgress(stopped: boolean, button: 'continue' | 'finalize' | null): ProgressText | null {
  const active = useWorking((s) => s.activity === 'working');
  const waiting = useWorking((s) => s.waitsOnYou);
  const asked = useWorking((s) => s.asked === 'finalize');
  const file = useFilm((s) => s.scenes);
  const scenes = useFilm((s) => s.meta?.scenes ?? null);
  const previous = useRef<readonly SceneBuild[] | null>(null);
  const clock = useRef<{ state: WorkEstimate | null; waited: number | null; last: number | null }>({ state: null, waited: null, last: null });
  const [progress, setProgress] = useState<ProgressText | null>(null);
  useEffect(() => {
    const report = sceneWork(file, scenes, active, asked);
    const tick = (): void => {
      const timer = clock.current;
      const now = Date.now();
      if (waiting && timer.waited === null) timer.waited = now;
      if (!waiting && timer.waited !== null) {
        timer.state = pauseEstimate(timer.state, now - timer.waited);
        timer.waited = null;
      }
      const at = timer.waited ?? now;
      if (timer.last !== null && now - timer.last > 3 * STOPPED_CHECK_MS) {
        timer.state = advanceEstimate(timer.state, report, at, true);
      }
      timer.last = report === null ? null : now;
      timer.state = advanceEstimate(timer.state, report, at, document.hidden);
      setProgress(report && !report.missing && timer.state && !document.hidden ? progressText(timer.state, at) : null);
    };
    tick();
    if (!active) return;
    const interval = setInterval(tick, STOPPED_CHECK_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [file, scenes, active, asked, waiting]);
  const say = !waiting && !stopped && active ? progress?.say : null;
  useEffect(() => {
    if (say) announce(say);
  }, [say]);
  const paused = stopped || (!active && !!button);
  const wasPaused = useRef(paused);
  useEffect(() => {
    const arrived = scenes && previous.current && file ? sceneNews(previous.current, scenes) : null;
    if (scenes || !file) previous.current = scenes;
    const stoppedNow = paused && !wasPaused.current;
    wasPaused.current = paused;
    if (waiting || (!stoppedNow && !arrived)) return;
    const missing = button === 'continue' && scenes?.length && scenes.every((s) => s.state === 'todo');
    if (!arrived && missing) announce(uiText('This video\u2019s scenes are missing. Press Continue to ask the agent to write them.'));
    else announce([arrived ?? uiText('The agent seems to have stopped.'), paused && actionHelp(button)].filter(Boolean).join(' '));
  }, [scenes, file, waiting, paused, button]);
  return active && !waiting && !stopped ? progress : null;
}

/** Over the top of the picture while a film is being made scene by scene: progress, and Continue or Finalize. */
export function WorkingBar(): ReactElement | null {
  const summary = useSceneSummary();
  const asked = useWorking((s) => s.asked);
  const agent = useWorking((s) => s.name);
  const canAsk = useWorking((s) => s.canAsk);
  const waitsOnYou = useWorking((s) => s.waitsOnYou);
  const stopped = useSeemsStopped(summary?.left.length ?? 0);
  const view = summary === null ? null : workingBarView({ summary, asked, waitsOnYou });
  useWaitingAnnouncement(view !== null && waitsOnYou);
  const progress = useProgress(stopped, canAsk && asked === null ? view?.button ?? (stopped ? 'continue' : null) : null);
  const left = progress?.left ?? null;
  if (summary === null || view === null) return null;
  const says = stopped ? words.seemsStopped(agent) : progress?.lead ?? view.says;
  const button = view.button ?? (stopped ? (summary.left.length > 0 ? 'continue' : null) : null);
  const ask = (): void => {
    if (button === 'continue') void askContinue(summary.left);
    else if (button === 'finalize') void askFinalize();
  };
  return (
    <div role="group" aria-label={words.SCENES} className="absolute inset-x-0 top-0 z-[6] flex flex-col gap-1 px-3 pt-3">
      <div className="flex items-center gap-2 rounded-lg bg-chrome/90 px-3 py-1.5 text-[13px] shadow-chrome backdrop-blur">
        {view.rough ? <span className="rounded-md bg-chrome-hover px-1.5 py-0.5 text-[11px] font-medium">{words.ROUGH_CUT}</span> : null}
        {says !== null ? <span className="tabular-nums text-chrome-muted">{says}</span> : null}
        {left !== null ? <span className="tabular-nums text-chrome-muted">· {left}</span> : null}
        {view.pips !== null ? (
          <span aria-hidden="true" className="flex flex-wrap items-center gap-1" style={{ maxWidth: Math.min(view.pips.length, MANY_PIPS) * 10 }}>
            {view.pips.map((pip, index) => (
              <span key={index} className="vid-pip" data-pip={pip} />
            ))}
          </span>
        ) : null}
        <span className="flex-1" />
        {canAsk && button !== null ? (
          <Button size="sm" variant={button === 'continue' ? 'secondary' : 'primary'} disabled={asked !== null} onClick={ask}>
            {button === 'continue' ? words.CONTINUE : words.FINALIZE}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
