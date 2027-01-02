/** Objects a person has moved past the slide's edges, or left lying beside it. */

import { SLIDE_HEIGHT, SLIDE_WIDTH } from './limits.ts';
import { isPinned, type SlideNode, type StyleMap } from './model.ts';

/** The farthest from the slide's corner a coordinate is written, in px. */
export const FARTHEST = 4096;

/** How wide and high the box that holds a pinned node is, in px. */
export interface Room {
  w: number;
  h: number;
}

export const SLIDE_ROOM: Room = {
  get w() {
    return SLIDE_WIDTH;
  },
  get h() {
    return SLIDE_HEIGHT;
  },
};

/** An offset or size that says px and nothing else; one that depends on its host has no answer. */
export function plainPx(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (value === '0') return 0;
  const text = value.startsWith('calc(0% ') ? value.slice('calc(0% '.length, -1).replace(' ', '') : value;
  return /^[+-]?[\d.]+px$/.test(text) ? parseFloat(text) : undefined;
}

/** Where a pinned node starts and how long it is along one axis, as far as its style tells. */
export function pinnedSpan(style: StyleMap, axis: 'x' | 'y', room?: number): { start?: number; size?: number } {
  const [near, far, length] = axis === 'x' ? [style.left, style.right, style.width] : [style.top, style.bottom, style.height];
  const start = plainPx(near);
  const end = room === undefined ? undefined : plainPx(far);
  const size = plainPx(length);
  if (start !== undefined || end === undefined) {
    const stretched = !length && start !== undefined && end !== undefined ? room! - start - end : undefined;
    return { start, size: size ?? stretched };
  }
  return near && near !== 'auto' ? { size } : { start: size === undefined ? undefined : room! - end - size, size };
}

/** True when the show may move the node, or something in it, onto the slide. */
function mayBeDrawnElsewhere(node: SlideNode): boolean {
  if (node.style.transform || (node.timing && node.timing !== 'none')) return true;
  return node.kind === 'box' && node.children.some(mayBeDrawnElsewhere);
}

/**
 * True when a node directly on the slide lies wholly beside it, with nothing
 * that would bring it back in the show: it is parked there, not part of what
 * the slide says.
 */
export function restsOffSlide(node: SlideNode): boolean {
  if (node.kind === 'connector' || !isPinned(node) || node.buildIn || node.buildOut || mayBeDrawnElsewhere(node)) return false;
  const { left, right, top, bottom } = node.style;
  const outside = (axis: 'x' | 'y', near: string | undefined, far: string | undefined, room: number): boolean => {
    const { start, size } = pinnedSpan(node.style, axis, room);
    if (start !== undefined) return start >= room || (size !== undefined && start + size <= 0);
    return !near && (plainPx(far) ?? 0) >= room;
  };
  return outside('x', left, right, SLIDE_WIDTH) || outside('y', top, bottom, SLIDE_HEIGHT);
}
