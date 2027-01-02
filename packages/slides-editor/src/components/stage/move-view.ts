/** Moving the view of the stage: a zoom about a point, and a glide from one place to another. */

import { flushSync } from 'react-dom';
import type { ScreenPoint } from '@openartifactsai/editor-kit';
import type { Zoom } from '../../lib/stage-zoom.ts';
import { stageScale, useView } from '../../state/view.ts';
import { prefersReducedMotion } from '../present/transitions.ts';

const GLIDE_MS = 250;

/** The stage's scroller and the slide in it. */
export interface StageView {
  scroller: HTMLElement;
  root: HTMLElement;
}

const setZoom = (zoom: Zoom): void => flushSync(() => useView.getState().setZoom(zoom));

/** Zooms the stage so that what lay under `from` comes to lie under `to` (client px), as far as the stage has room to scroll. */
export function zoomStageAt({ scroller, root }: StageView, zoom: Zoom, from: ScreenPoint, to: ScreenPoint): void {
  const before = root.getBoundingClientRect();
  setZoom(zoom);
  const after = root.getBoundingClientRect();
  const grown = after.width / (before.width || 1);
  scroller.scrollBy({ left: after.left + (from.x - before.left) * grown - to.x, top: after.top + (from.y - before.top) * grown - to.y, behavior: 'instant' });
}

/** Takes the stage to `zoom` at once; `place` scrolls it once it has laid out. */
export function putStage(zoom: Zoom, place: () => void): void {
  setZoom(zoom);
  place();
}

/** A move of the stage that may still be under way. */
export interface Glide {
  stop(): void;
  /** Goes to the end at once. */
  finish(): void;
}

/** Like {@link putStage}, over a moment. `step` wraps every change of the zoom. */
export function glideStage({ scroller, root }: StageView, zoom: Zoom, place: () => void, step: (change: () => void) => void): Glide {
  let under = true;
  const land = (): void => {
    under = false;
    step(() => putStage(zoom, place));
  };
  const look = (): { scale: number; left: number; top: number } => {
    const { left, top } = root.getBoundingClientRect();
    return { scale: stageScale(useView.getState()), left, top };
  };
  const show = ({ scale, left, top }: { scale: number; left: number; top: number }): void => {
    step(() => setZoom(scale));
    const now = root.getBoundingClientRect();
    scroller.scrollBy({ left: now.left - left, top: now.top - top, behavior: 'instant' });
  };
  let frame = requestAnimationFrame((start) => {
    const from = look();
    land();
    if (prefersReducedMotion()) return;
    const to = look();
    if (Math.abs(to.scale / from.scale - 1) < 1e-3 && Math.abs(to.left - from.left) < 1 && Math.abs(to.top - from.top) < 1) return;
    under = true;
    const tick = (now: number): void => {
      const progress = Math.min(1, (now - start) / GLIDE_MS);
      if (progress >= 1) return land();
      const eased = 1 - (1 - progress) ** 3;
      const between = (a: number, b: number): number => a + (b - a) * eased;
      show({ scale: between(from.scale, to.scale), left: between(from.left, to.left), top: between(from.top, to.top) });
      frame = requestAnimationFrame(tick);
    };
    tick(start);
  });
  const stop = (): void => {
    under = false;
    cancelAnimationFrame(frame);
  };
  return {
    stop,
    finish() {
      if (!under) return;
      stop();
      land();
    },
  };
}
