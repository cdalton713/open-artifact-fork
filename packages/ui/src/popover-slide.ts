/** Moving a popover sideways, off what it changes. */

/** The edges of a box on screen, in client px. */
export interface ScreenEdges {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** What a popover changes: the box of the object, and of the words in it that are picked or being typed. */
export interface PopoverSubject {
  box: ScreenEdges;
  words?: ScreenEdges | null;
}

const GAP = 8;
const WINDOW_EDGE = 8;
/** How much of a popover stays level with its button. */
const BUTTON_OVERLAP = 12;

const width = (box: ScreenEdges): number => box.right - box.left;
const height = (box: ScreenEdges): number => box.bottom - box.top;

/** The box around `boxes`; null when there are none. */
export function boxAround(boxes: readonly ScreenEdges[]): ScreenEdges | null {
  const [first, ...rest] = boxes;
  if (!first) return null;
  const around = { left: first.left, right: first.right, top: first.top, bottom: first.bottom };
  for (const box of rest) {
    around.left = Math.min(around.left, box.left);
    around.right = Math.max(around.right, box.right);
    around.top = Math.min(around.top, box.top);
    around.bottom = Math.max(around.bottom, box.bottom);
  }
  return around;
}

function hidesMostOf(target: ScreenEdges, popup: ScreenEdges): boolean {
  const across = Math.min(popup.right, target.right) - Math.max(popup.left, target.left);
  const down = Math.min(popup.bottom, target.bottom) - Math.max(popup.top, target.top);
  return across > 0 && down > 0 && 2 * across * down > width(target) * height(target);
}

/**
 * How far to move `popup` sideways so that it hides at most half of what it changes: beside the object or its words,
 * whichever is nearer, still by its button and inside the window. 0 when it is clear already, or cannot be.
 */
export function slideOff(popup: ScreenEdges, { box, words }: PopoverSubject, button: ScreenEdges, windowWidth: number): number {
  const subject = words ?? box;
  const hidden = [subject, box].find((target) => hidesMostOf(target, popup));
  if (!hidden) return 0;
  const furthestLeft = Math.min(0, Math.max(WINDOW_EDGE - popup.left, button.left + BUTTON_OVERLAP - popup.right));
  const furthestRight = Math.max(0, Math.min(windowWidth - WINDOW_EDGE - popup.right, button.right - BUTTON_OVERLAP - popup.left));
  const candidates = [box, hidden].flatMap((target) => {
    const toRight = target.right + GAP - popup.left;
    const toLeft = target.left - GAP - popup.right;
    return Math.abs(toLeft) < Math.abs(toRight) ? [toLeft, toRight] : [toRight, toLeft];
  });
  if (words) candidates.push(furthestRight, furthestLeft);
  for (const by of candidates) {
    if (by < furthestLeft || by > furthestRight) continue;
    const slid = { ...popup, left: popup.left + by, right: popup.right + by };
    if (!hidesMostOf(hidden, slid) && !hidesMostOf(subject, slid)) return by;
  }
  return 0;
}
