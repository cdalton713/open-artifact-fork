/** What a diagram of the slide on stage goes by when its steps change: the ids in use, the deck's colors, and how it is drawn. */

import { type DiagramSetting, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';
import { diagramSetting, type DiagramSpot } from '../lib/diagram-steps.ts';
import { drawnBox } from './stage-measure.ts';
import { measuringSteps } from './step-room.ts';

/** The words of a step nobody has typed in. */
export const STEP_STARTER = uiText('Text');

export function shownSetting(slide: Slide, spot: DiagramSpot, accent: string): DiagramSetting {
  return diagramSetting(slide, spot, { accent, starter: STEP_STARTER }, (path: NodePath) => drawnBox(slide, path));
}

/** Runs `use` with the setting of a change that is made: the words of each step are measured too. Not while the page renders. */
export function withMeasuredSetting<T>(slide: Slide, spot: DiagramSpot, accent: string, use: (setting: DiagramSetting) => T): T {
  return measuringSteps(slide, spot.path, (roomLeft) => use({ ...shownSetting(slide, spot, accent), roomLeft }));
}
