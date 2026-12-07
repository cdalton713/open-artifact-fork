/**
 * The titles' part of the page: handles over the picture, the sizes the stage tells of, the lane under the scene
 * strip, Add title among the editing tools, and a note when a title's scene goes.
 */

import { createElement } from 'react';
import { Type } from 'lucide-react';
import { ToolButton } from '@openartifactsai/editor-kit/react';
import { toast } from '@openartifactsai/ui';
import { HAND_TITLES_MODULE, TIMELINE_SETTINGS, newTitleTimes, parseHandTitles, titleParts } from '@openartifactsai/motion-core';
import type { TitleBox } from '@openartifactsai/motion-stage';
import { pause, seekTo } from '../engine/actions.ts';
import { filmEngine } from '../engine/engine-context.ts';
import { EDIT_TOOL_ORDER, registerEditTool } from '../edit-tools/slots.ts';
import { filmSource } from '../host/live-film.ts';
import { registerStageOverlay } from '../player/overlays.ts';
import { useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { useUi } from '../stores/ui.ts';
import { useWorking } from '../stores/working.ts';
import { registerTimelineLane } from '../timeline/lanes.ts';
import { recordText } from '../tweaks/record-documents.ts';
import { TWEAKS_PANEL } from '../tweaks/panel-id.ts';
import { addTitle, forgetTitleChange, goneTitleIds, settleTitle, takeCoverPending } from './actions.ts';
import { titleSceneAt, titlesOffered, useTitles, useTitlesOffered, useTitleScene } from './store.ts';
import { TitleHandles } from './TitleHandles.tsx';
import { TITLE_LANE_HEIGHT, TitleLane, laneHasTitles } from './TitleLane.tsx';
import * as words from './words.ts';

const OVERLAY_ORDER = 25;
const LANE_ORDER = 15;

/** A title added while a scene comes on over the last one's picture is seen once it is on: the playhead moves there. */
function pastEntrance(): void {
  const { meta } = useFilm.getState();
  if (meta === null) return;
  const time = usePlayback.getState().time;
  const index = meta.parts.findIndex((part) => time >= part.p0 && time < part.p0 + part.dur);
  const part = meta.parts[index];
  if (part === undefined) return;
  const entrance = part.key === null ? undefined : meta.entrances?.find((each) => each.to === part.key);
  const settled = part.p0 + Math.min(part.dur * 0.999, (entrance?.dur ?? 0) + 0.05);
  if (settled > time) seekTo(settled);
}

function takeBoxes(boxes: readonly TitleBox[] | null): void {
  useTitles.setState({ boxes: new Map((boxes ?? []).map((box) => [box.id, box])) });
  if (boxes === null && takeCoverPending()) pastEntrance();
}

/** What the stage says of the titles it draws. */
function listenToStage(): () => void {
  const engine = filmEngine();
  if (engine === null) return () => undefined;
  return engine.onStageMessage((message) => {
    if (message.type === 'titles') takeBoxes(message.boxes);
  });
}

function AddTitleTool({ off }: { off: string | null }) {
  const offered = useTitlesOffered();
  const scene = useTitleScene();
  const why = off ?? (scene === null ? words.TITLE_NEEDS_SCENE : null);
  if (!offered) return null;
  return createElement(ToolButton, {
    label: words.ADD_TITLE,
    tip: why === null ? words.ADD_TITLE : `${words.ADD_TITLE}. ${why}`,
    size: 'lg',
    'aria-disabled': why !== null || undefined,
    className: 'aria-disabled:opacity-40',
    icon: createElement(Type),
    onClick: () => {
      if (why === null) pressAddTitle();
    },
  });
}

function pressAddTitle(): void {
  pause();
  if (useUi.getState().panel !== TWEAKS_PANEL) useUi.getState().openPanel(TWEAKS_PANEL);
  const time = usePlayback.getState().time;
  const meta = useFilm.getState().meta;
  const scene = titleSceneAt(time);
  let times: { from: number; to: number } | undefined;
  if (TIMELINE_SETTINGS.strip && meta !== null && scene !== null) {
    const part = titleParts(meta.parts).find((each) => each.scene === scene && time >= each.p0 && time < each.p0 + each.dur);
    if (part !== undefined) times = newTitleTimes(part, time);
  }
  addTitle(times);
}

/** The lane shows while the scene strip has rows and there are titles it places. */
function laneWhileTitles(): () => void {
  let unregister: (() => void) | null = null;
  const follow = (): void => {
    const meta = useFilm.getState().meta;
    const text = recordText(HAND_TITLES_MODULE);
    const wanted =
      TIMELINE_SETTINGS.strip && TIMELINE_SETTINGS.rows && meta !== null && titlesOffered(text) && laneHasTitles(parseHandTitles(text), titleParts(meta.parts));
    if (wanted && unregister === null) {
      unregister = registerTimelineLane({ id: 'titles', order: LANE_ORDER, height: TITLE_LANE_HEIGHT, render: (context) => createElement(TitleLane, { context }) });
    } else if (!wanted && unregister !== null) {
      unregister();
      unregister = null;
    }
  };
  follow();
  const stops = [filmSource.subscribe(follow), useFilm.subscribe(follow), useWorking.subscribe(follow)];
  return () => {
    for (const stop of stops) stop();
    unregister?.();
  };
}

/** When the film loses a scene that has titles (and not while the agent is at work on it), the page says so once. */
function noteGoneScenes(): () => void {
  let known = new Set<string>();
  let primed = false;
  const follow = (): void => {
    if (useFilm.getState().meta === null || useWorking.getState().activity === 'working') return;
    const gone = goneTitleIds();
    if (primed && [...gone].some((id) => !known.has(id))) toast.add({ title: words.TITLE_SCENE_GONE });
    known = gone;
    primed = true;
  };
  const stops = [useFilm.subscribe((state, previous) => state.meta !== previous.meta && follow()), useWorking.subscribe(follow)];
  return () => {
    for (const stop of stops) stop();
  };
}

/** A different scene at the playhead leaves nothing picked. */
function unpickOnSceneChange(): () => void {
  let scene = titleSceneAt(usePlayback.getState().time);
  const follow = (): void => {
    const next = titleSceneAt(usePlayback.getState().time);
    if (next === scene) return;
    scene = next;
    settleTitle();
    useTitles.setState({ picked: null, asked: null });
  };
  const stops = [usePlayback.subscribe(follow), useFilm.subscribe(follow)];
  return () => {
    for (const stop of stops) stop();
  };
}

export function installTitles(): () => void {
  const stops: (() => void)[] = [
    registerStageOverlay({ id: 'titles', order: OVERLAY_ORDER, render: (context) => createElement(TitleHandles, context) }),
    listenToStage(),
    laneWhileTitles(),
    registerEditTool({ id: 'title', order: EDIT_TOOL_ORDER.title, shown: () => titlesOffered(), render: ({ off }) => createElement(AddTitleTool, { off }) }),
    noteGoneScenes(),
    unpickOnSceneChange(),
    () => {
      settleTitle();
      forgetTitleChange();
      useTitles.setState({ boxes: new Map(), picked: null, asked: null, live: null });
    },
  ];
  return () => {
    for (const stop of stops.reverse()) stop();
  };
}
