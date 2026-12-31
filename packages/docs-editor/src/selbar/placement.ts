/** Where a floating bar goes beside a range on screen: above it, below it when there's no room, inside the bounds. */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Placement {
  left: number;
  top: number;
  /** Placed under the range rather than over it. */
  below: boolean;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, Math.max(min, max)));

/**
 * The room a touch screen's own menu for selected words (Copy, Look Up) takes next to them, with the handles of the
 * selection. The system picks the side, over them or under them, and does not tell the page.
 */
export const SYSTEM_MENU_ROOM = 64;

/** Where a bar was first put, over what, and how wide it was. */
export interface BarStand {
  target: Box;
  left: number;
  width: number;
  /** The sides of the room it had. */
  room: readonly [number, number];
}

/** A bar whose width changes by this much is placed anew. */
const WIDTH_SLOP = 120;

/**
 * Whether a bar that stands at `stand` keeps its left side while the selection is now at `target`: it does while the
 * selection only grows, or its middle is still under the bar, so that the buttons don't slide away with every word.
 */
export function standsStill(stand: BarStand, target: Box, width: number, room: readonly [number, number]): boolean {
  if (stand.room[0] !== room[0] || stand.room[1] !== room[1] || Math.abs(stand.width - width) >= WIDTH_SLOP) return false;
  const was = stand.target;
  if (Math.abs(was.left - target.left) < 1 && Math.abs(was.right - target.right) < 24) return true;
  if (Math.abs(target.left + target.right - 2 * stand.left - width) < width) return true;
  if (target.top > was.top || target.bottom < was.bottom) return false;
  return target.bottom - target.top > was.bottom - was.top + 2 || (target.left <= was.left && target.right >= was.right);
}

/**
 * Centres `size` over `target`, `gap` away and `clear` more for what else shows next to the target, kept inside
 * `bounds` (all in one coordinate space). Null when the target is out of the bounds altogether. A bar that stands still
 * has its left side in `kept`.
 */
export function placeBeside(target: Box, size: Size, bounds: Box, gap = 8, topCards: readonly Box[] = [], clear = 0, kept?: number): Placement | null {
  if (target.bottom < bounds.top || target.top > bounds.bottom) return null;
  const centre = (target.left + target.right) / 2;
  const left = clamp(kept ?? centre - size.width / 2, bounds.left, bounds.right - size.width);
  // The tabs and zoom cards only occupy the corners. Use the space between them when the bar fits.
  let ceiling = bounds.top;
  for (const card of topCards) {
    if (left < card.right && left + size.width > card.left) ceiling = Math.max(ceiling, card.bottom + gap);
  }
  const above = target.top - clear - gap - size.height;
  const below = Math.max(ceiling, target.bottom + clear + gap);
  if (above >= ceiling) return { left, top: above, below: false };
  if (below + size.height <= bounds.bottom) return { left, top: below, below: true };
  // Neither fits (the range fills the view): stay in sight at the top.
  return { left, top: clamp(ceiling, bounds.top, bounds.bottom - size.height), below: false };
}

/** The room kept under the line a selection ends on when the bar is docked: its handles, then the system's menu. */
export const DOCK_CLEAR = 28 + SYSTEM_MENU_ROOM;

/**
 * How far to scroll down so that `line`, where a selection ends, is clear of a bar docked at `dock`. The line stays in
 * `view` (the page as it is without a keyboard); one outside it, as after Select all, is not brought in.
 */
export function scrollClear(line: Pick<Box, 'top' | 'bottom'>, dock: number, view: Pick<Box, 'top' | 'bottom'>): number {
  if (line.top >= view.bottom) return 0;
  return Math.max(0, Math.min(line.bottom + DOCK_CLEAR - dock, line.top - view.top));
}

/** The overlap of two boxes, shrunk by `inset` on every side. */
export function intersect(a: Box, b: Box, inset = 0): Box {
  return {
    left: Math.max(a.left, b.left) + inset,
    top: Math.max(a.top, b.top) + inset,
    right: Math.min(a.right, b.right) - inset,
    bottom: Math.min(a.bottom, b.bottom) - inset,
  };
}
