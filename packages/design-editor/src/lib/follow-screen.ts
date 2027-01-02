/** Which artboard should take the screen when new work lands while one is shown on its own. */

import { unionRect, type Rect } from '@openartifactsai/design-core';

export interface FollowedScreen {
  path: string;
  box: Rect;
  frameless: boolean;
}

/** `box` adds nothing to `area`. */
function holds(area: Rect, box: Rect): boolean {
  const both = unionRect([area, box])!;
  return both.w === area.w && both.h === area.h;
}

/**
 * The artboard the new work is, else one it lies in: the one showing now,
 * else the first. `null` when no artboard can show it, so the canvas has to.
 */
export function screenForWork(screens: readonly FollowedScreen[], work: { key: string; box: Rect }, showing: string): string | null {
  const named = screens.find((screen) => screen.path === work.key);
  if (named) return named.frameless ? null : named.path;
  const around = screens.filter((screen) => !screen.frameless && holds(screen.box, work.box));
  return (around.find((screen) => screen.path === showing) ?? around[0])?.path ?? null;
}
