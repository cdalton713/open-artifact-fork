/**
 * What is laid over the picture: the boxes on the stage, the rows on the timeline (each there while it has
 * something), Add shape in the editing tools or on the toolbar, and what the stage says of the clips' sound.
 */

import { createElement } from 'react';
import { laidItemsOffTimeline, laidSpan, type LaidItem, type LaidLayer } from '@openartifactsai/motion-core';
import { EDIT_TOOL_ORDER, registerEditTool } from '../edit-tools/slots.ts';
import { registerStageOverlay } from '../player/overlays.ts';
import { useFilm } from '../stores/film.ts';
import { registerTimelineLane, type TimelineLane } from '../timeline/lanes.ts';
import { registerToolbarItem } from '../transport/slots.ts';
import { LaidBoxes } from './LaidBoxes.tsx';
import { ClipSoundRow, LOST_ROW_HEIGHT, LostRows, PICTURE_TRACK_HEIGHT, PictureRow, SOUND_TRACK_HEIGHT, SoundRow } from './LaidRows.tsx';
import { rowTracks } from './model.ts';
import { ShapeMenu, ShapeToolbarItem } from './ShapeTool.tsx';
import { useClipSound, watchClipSound } from './sound.ts';
import { laidParts, previewLaid, selectLaid, shownLaid, useLaidUi, watchLaidDraft, watchLaidScenes } from './state.ts';

/** Over the words (20), under the text bar (30). */
const BOXES_OVERLAY_ORDER = 25;
/**
 * What is in front of the titles above the titles' row (15), what is behind them under it, then what lost its scene;
 * the sounds after the voiceover (20).
 */
const LANE_ORDER = { front: 14, back: 16, lost: 17, sound: 32, clipSound: 33 } as const;
/** After Add video (90). */
const SHAPE_TOOLBAR_ORDER = 91;

/**
 * Keeps a lane on the timeline `height()` pixels tall while that is above 0, checked whenever the record, the film or
 * the clips' sound change.
 */
function laneWhile(lane: Omit<TimelineLane, 'height'>, height: () => number): () => void {
  let unregister: (() => void) | null = null;
  let shown = 0;
  const follow = (): void => {
    const want = height();
    if (want === shown) return;
    unregister?.();
    unregister = want > 0 ? registerTimelineLane({ ...lane, height: want }) : null;
    shown = want;
  };
  follow();
  const stops = [useLaidUi.subscribe(follow), useFilm.subscribe(follow), useClipSound.subscribe(follow)];
  return () => {
    for (const stop of stops) stop();
    unregister?.();
  };
}

/** How tall the row of `pick`'s items is: one track per bar playing at once, none without items. */
function rowHeight(pick: (item: LaidItem) => boolean, track: number): number {
  const parts = laidParts();
  const spans = shownLaid()
    .items.filter(pick)
    .map((item) => laidSpan(item, parts))
    .filter((span) => span !== null);
  if (spans.length === 0) return 0;
  return rowTracks(spans).count * track;
}

const onSide = (layer: LaidLayer) => (item: LaidItem): boolean => item.kind !== 'sound' && (item.layer ?? 'back') === layer;

const lostHeight = (): number => laidItemsOffTimeline(shownLaid(), laidParts()).length * LOST_ROW_HEIGHT;

export function installLaid(): () => void {
  const stops: (() => void)[] = [
    watchLaidDraft(),
    watchLaidScenes(),
    watchClipSound(),
    registerStageOverlay({ id: 'laid', order: BOXES_OVERLAY_ORDER, render: (context) => createElement(LaidBoxes, { context }) }),
    laneWhile(
      { id: 'laid-front', order: LANE_ORDER.front, render: (context) => createElement(PictureRow, { layer: 'front', context }) },
      () => rowHeight(onSide('front'), PICTURE_TRACK_HEIGHT),
    ),
    laneWhile(
      { id: 'laid-back', order: LANE_ORDER.back, render: (context) => createElement(PictureRow, { layer: 'back', context }) },
      () => rowHeight(onSide('back'), PICTURE_TRACK_HEIGHT),
    ),
    laneWhile({ id: 'laid-lost', order: LANE_ORDER.lost, render: () => createElement(LostRows) }, lostHeight),
    laneWhile(
      { id: 'laid-sound', order: LANE_ORDER.sound, render: (context) => createElement(SoundRow, { context }) },
      () => rowHeight((item) => item.kind === 'sound', SOUND_TRACK_HEIGHT),
    ),
    laneWhile(
      { id: 'laid-clip-sound', order: LANE_ORDER.clipSound, render: (context) => createElement(ClipSoundRow, { context }) },
      () => (useClipSound.getState().own.length > 0 ? SOUND_TRACK_HEIGHT : 0),
    ),
    registerEditTool({ id: 'shape', order: EDIT_TOOL_ORDER.shape, shown: () => true, render: ({ off }) => createElement(ShapeMenu, { off }) }),
    registerToolbarItem({ id: 'laid-shape', side: 'start', order: SHAPE_TOOLBAR_ORDER, render: () => createElement(ShapeToolbarItem) }),
  ];
  return () => {
    for (const stop of stops.reverse()) stop();
    previewLaid(null);
    selectLaid(null);
    useClipSound.setState({ own: [] });
  };
}
