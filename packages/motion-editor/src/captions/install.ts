/** Captions of video scenes: their row on the timeline, the item in a scene's menu, and the caption changed on the picture. */

import { createElement } from 'react';
import { TIMELINE_SETTINGS } from '@openartifactsai/motion-core';
import { filmSource } from '../host/live-film.ts';
import { registerStageOverlay } from '../player/overlays.ts';
import { useFilm } from '../stores/film.ts';
import { registerTimelineLane } from '../timeline/lanes.ts';
import { registerSceneMenuItem } from '../timeline/scene-menu.ts';
import { CAPTION_LANE_HEIGHT, CaptionLane } from './CaptionLane.tsx';
import { CaptionOnPicture, watchCaptionBox } from './CaptionOnPicture.tsx';
import { CaptionsMenuItem } from './CaptionsMenuItem.tsx';
import { filmCaptions } from './scene-captions.ts';

/** Under the voiceover's lines. */
const LANE_ORDER = 25;
/** After the clip's own items (add and remove). */
const MENU_ORDER = 42;
/** Over the words that can be retyped. */
const OVERLAY_ORDER = 25;

/** The row is there while some scene shows captions. */
function laneWhileCaptions(): () => void {
  let unregister: (() => void) | null = null;
  const follow = (): void => {
    const parts = useFilm.getState().clock?.parts ?? [];
    const wanted = filmCaptions(parts, filmSource.documents()).length > 0;
    if (wanted && unregister === null)
      unregister = registerTimelineLane({ id: 'captions', order: LANE_ORDER, height: CAPTION_LANE_HEIGHT, render: (context) => createElement(CaptionLane, { context }) });
    else if (!wanted && unregister !== null) {
      unregister();
      unregister = null;
    }
  };
  follow();
  const stops = [filmSource.subscribe(follow), useFilm.subscribe((state, before) => state.clock !== before.clock && follow())];
  return () => {
    for (const stop of stops) stop();
    unregister?.();
  };
}

export function installCaptions(): () => void {
  const stops = [
    watchCaptionBox(),
    registerStageOverlay({ id: 'caption', order: OVERLAY_ORDER, render: (context) => createElement(CaptionOnPicture, context) }),
    registerSceneMenuItem({ id: 'captions', order: MENU_ORDER, writes: true, render: (context) => createElement(CaptionsMenuItem, context) }),
  ];
  if (TIMELINE_SETTINGS.rows) stops.push(laneWhileCaptions());
  return () => {
    for (const stop of stops.reverse()) stop();
  };
}
