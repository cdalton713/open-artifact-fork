/**
 * Telling a color that comes back late from one set elsewhere. A drag in the
 * color picker sets a color every frame, and each comes back as the value
 * some frames later: following one of the earlier ones would make the picker
 * jump.
 */

import { sameColor } from './colorspace.ts';

/** How long after a drag its earlier colors may still come back, ms. */
export const ECHO_MS = 500;

/** The colors one drag, held key or typed color went through, each once, the latest last. */
export interface PickTrail {
  readonly colors: readonly string[];
  /** When it ended; null while it goes on. */
  readonly endedAt: number | null;
}

export const NO_PICKS: PickTrail = { colors: [], endedAt: null };

/** The trail after picking `color`. */
export function picked(trail: PickTrail, color: string): PickTrail {
  return { colors: [...trail.colors.filter((earlier) => !sameColor(earlier, color)), color], endedAt: null };
}

/** Whether `value`, arriving at `now`, is only an earlier color of the trail coming back. */
export function isEcho(trail: PickTrail, value: string, now: number): boolean {
  if (trail.endedAt !== null && now - trail.endedAt >= ECHO_MS) return false;
  return trail.colors.slice(0, -1).some((color) => sameColor(color, value));
}
