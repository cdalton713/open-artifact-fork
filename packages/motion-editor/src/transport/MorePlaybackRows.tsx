/**
 * The More menu's playback rows, for what the bars have no room for as the menu opens: the time at the top when the
 * time on the bar is cut, Restart when there is no Back to start button, Loop when its button is hidden, and with the
 * filmstrip Taller and Shorter timeline (not while the versions grid is up).
 */

import { createElement, type ReactElement } from 'react';
import { ChevronsDown, ChevronsUp, RotateCcw } from 'lucide-react';
import { MenuCheckboxItem, MenuItem, MenuLabel } from '@openartifactsai/ui';
import { restart, setLoop } from '../engine/actions.ts';
import { selectDuration, useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { nudgedStripHeight, setStripHeight, stripMost, useStripHeight, shownStripHeight } from '../timeline/strip-height.ts';
import { useStripForm } from '../timeline/strip-fit.ts';
import { TIMELINE_SETTINGS } from '@openartifactsai/motion-core';
import { SHORTER_TIMELINE, TALLER_TIMELINE } from '../timeline/words.ts';
import { useVersions } from '../versions/store.ts';
import { MORE_GROUP, registerMoreItem } from './more.ts';
import { formatPosition } from './time-format.ts';
import * as words from './words.ts';

const seen = (element: Element): boolean =>
  element instanceof HTMLElement && (typeof element.checkVisibility === 'function' ? element.checkVisibility({ visibilityProperty: true }) : element.offsetParent !== null);

/** True when some button labelled `label` on the bars can be seen. */
export function barButtonShown(label: string, doc: Document = document): boolean {
  return [...doc.querySelectorAll(`[data-video-transport] button[aria-label="${label}"]`)].some(seen);
}

/** True when the time on a bar shows whole: drawn, the total not hidden, and not cut by its bar. */
export function timeShownWhole(doc: Document = document): boolean {
  return [...doc.querySelectorAll('[data-time-display]')].some((time) => {
    if (!seen(time)) return false;
    const total = time.querySelector('[data-time-total]');
    if (total !== null && !seen(total)) return false;
    const box = time.getBoundingClientRect();
    const bar = time.closest('[data-video-transport]')?.getBoundingClientRect();
    return bar === undefined || (box.left >= bar.left - 0.5 && box.right <= bar.right + 0.5);
  });
}

function TimeRow(): ReactElement {
  const time = usePlayback((s) => s.time);
  const total = useFilm(selectDuration);
  return (
    <MenuLabel>
      <span className="tabular-nums" data-more-time="">
        {formatPosition(time, total)}
      </span>
    </MenuLabel>
  );
}

function RestartRow(): ReactElement {
  const ready = useFilm((s) => s.stage === 'ready');
  return (
    <MenuItem icon={<RotateCcw />} disabled={!ready} onSelect={restart}>
      {words.RESTART}
    </MenuItem>
  );
}

function LoopRow(): ReactElement {
  const loop = usePlayback((s) => s.loop);
  return (
    <MenuCheckboxItem checked={loop} onCheckedChange={setLoop}>
      {words.LOOP}
    </MenuCheckboxItem>
  );
}

const lowStrip = (): boolean => TIMELINE_SETTINGS.cards === 'names' || useStripForm.getState().form === 'low';

function nudge(direction: 1 | -1): void {
  const most = stripMost(window.innerHeight);
  const chosen = useStripHeight.getState().chosen;
  const low = lowStrip();
  setStripHeight(nudgedStripHeight(direction, shownStripHeight(chosen, low, window.innerHeight), chosen, low, most));
}

function HeightRows(): ReactElement {
  return (
    <>
      <MenuItem icon={<ChevronsUp />} onSelect={() => nudge(1)}>
        {TALLER_TIMELINE}
      </MenuItem>
      <MenuItem icon={<ChevronsDown />} onSelect={() => nudge(-1)}>
        {SHORTER_TIMELINE}
      </MenuItem>
    </>
  );
}

export function registerMorePlaybackRows(): () => void {
  const stops = [
    registerMoreItem({ id: 'time', group: MORE_GROUP.time, order: 0, shown: () => !timeShownWhole(), render: () => createElement(TimeRow) }),
    registerMoreItem({ id: 'restart', group: MORE_GROUP.playback, order: 0, shown: () => !barButtonShown(words.BACK_TO_START), render: () => createElement(RestartRow) }),
    registerMoreItem({ id: 'loop', group: MORE_GROUP.playback, order: 10, shown: () => !barButtonShown(words.LOOP), render: () => createElement(LoopRow) }),
    registerMoreItem({
      id: 'strip-height',
      group: MORE_GROUP.playback,
      order: 20,
      shown: () => document.querySelector('[data-timeline-height]') !== null && !useVersions.getState().grid,
      render: () => createElement(HeightRows),
    }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
