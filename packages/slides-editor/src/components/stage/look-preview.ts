/**
 * The slide on the stage shown in a look while the pointer rests on that look
 * in the Theme panel. Nothing of the deck changes, and a slide that changes
 * meanwhile is shown as it is.
 */

import type { ShownLook } from '../../services/theme/look-plan.ts';
import { useStageGesture } from './store.ts';

/** How long the pointer rests on the first look, and on the next one, before it shows. */
const REST_MS = 120;
const NEXT_MS = 40;
/** How long a look stays after the pointer left it, so that crossing to the next one does not flash. */
const LEAVE_MS = 90;

let waiting: ReturnType<typeof setTimeout> | undefined;

/** The pointer is on a look, or on none. */
export function hoverLook(look: ShownLook | null): void {
  clearTimeout(waiting);
  const { look: shown, set } = useStageGesture.getState();
  if (!look && !shown) return;
  waiting = setTimeout(() => set({ look }), !look ? LEAVE_MS : shown ? NEXT_MS : REST_MS);
}

/** Shows the slide as it is, at once. */
export function endLookPreview(): void {
  clearTimeout(waiting);
  if (useStageGesture.getState().look) useStageGesture.getState().set({ look: null });
}
