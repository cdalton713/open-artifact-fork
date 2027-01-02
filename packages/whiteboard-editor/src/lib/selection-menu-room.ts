/**
 * Room for the menu Android floats over selected words (cut, copy, share…):
 * where the typing bar goes so the two do not cover each other.
 */

/** Room the system's menu takes above the selected words, and its drag handles below them, px. */
export const SELECTION_MENU_ROOM = { above: 64, below: 28 } as const;

/** A stretch of the screen from top to bottom, px. */
export interface ScreenSpan {
  top: number;
  bottom: number;
}

/** Whether the system floats its own menu over selected words. `armv81` is the platform of a phone asking for the desktop site. */
export function floatsSelectionMenu(device: { userAgent: string; platform: string }): boolean {
  return /android/i.test(device.userAgent) || device.platform.includes('armv81');
}

/**
 * How far a bar standing at `bar` moves to clear the menu over `words`: up
 * past the menu, else down under the words, else not at all. A bar already
 * under the words stays there, and one moved by `now` that still clears the
 * menu keeps its place while the selection grows. `room`: where it may stand.
 */
export function shiftPastSelectionMenu(bar: ScreenSpan, words: ScreenSpan, room: ScreenSpan, now: number): number {
  if (bar.bottom === bar.top || bar.top >= words.top) return 0;
  const menuTop = words.top - SELECTION_MENU_ROOM.above;
  const under = words.bottom + SELECTION_MENU_ROOM.below;
  const clears = (shift: number): boolean => {
    const top = bar.top + shift;
    const bottom = bar.bottom + shift;
    return top >= room.top && bottom <= room.bottom && (bottom <= menuTop || top >= under);
  };
  const keeps = clears(now) && (now <= 0 || bar.top + now >= under);
  if (keeps) return now;
  if (bar.bottom <= menuTop) return 0;
  const up = Math.floor(menuTop - bar.bottom);
  if (clears(up)) return up;
  const down = Math.ceil(under - bar.top);
  return clears(down) ? down : 0;
}
