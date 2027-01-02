/** How far the stage zooms out and in, and where a zoom step lands. Fitting the window is a zoom of its own: it follows the window. */

import { clampZoom, nextZoomStep } from '@openartifactsai/canvas-engine/camera';

/** Zoom of the stage: a factor, or fit to the window. */
export type Zoom = number | 'fit';

/** The smallest slide shown, as a share of the fitted one. */
const FARTHEST_OUT = 0.25;

/** On a phone a slide smaller than the screen is no use: fitting it is as far out as it goes. */
export function minStageScale(fit: number, phone: boolean): number {
  return phone ? fit : fit * FARTHEST_OUT;
}

/** The stage can magnify the fitted slide sixteenfold and always reach actual size. */
export function maxStageScale(fit: number): number {
  return Math.max(1, fit * 16);
}

export function boundedZoom(zoom: Zoom, fit: number, phone: boolean): Zoom {
  if (zoom === 'fit') return zoom;
  const scale = clampZoom(zoom, minStageScale(fit, phone), maxStageScale(fit));
  return scale === fit ? 'fit' : scale;
}

const percent = (scale: number): number => Math.round(scale * 100);

/** The next stop from `scale`. A step never passes the fitted slide without stopping there. */
export function steppedZoom(scale: number, direction: 1 | -1, fit: number, phone: boolean): Zoom {
  const beyondFit = percent(scale) - percent(fit);
  const min = beyondFit > 0 ? fit : minStageScale(fit, phone);
  const max = beyondFit < 0 ? fit : maxStageScale(fit);
  return boundedZoom(nextZoomStep(scale, direction, min, max), fit, phone);
}
