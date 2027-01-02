/**
 * The arithmetic of a row of segments that scrolls (`segment-strip.tsx`). Every position is measured along the reading
 * direction, from the row's start.
 */

/** Overflow allowed for rounding, px. */
const SLACK = 0.5;

/** Where a segment or the visible part of the row begins and ends. */
export interface Span {
  start: number;
  end: number;
}

/** Whether segments that take `needs` pixels run past the `room` there is. */
export const spills = (needs: number, room: number): boolean => needs - room > SLACK;

/** Where the row scrolls for one press of an arrow: on, the first segment cut off leads; back, the last one cut off comes last. */
export function pageStop(segments: readonly Span[], view: Span, on: boolean): number {
  const room = view.end - view.start;
  const limit = Math.max(0, (segments.at(-1)?.end ?? 0) - room);
  if (on) {
    const next = segments.find((s) => s.end > view.end + SLACK && s.start > view.start + SLACK);
    return Math.min(limit, next?.start ?? limit);
  }
  const before = segments.findLast((s) => s.start < view.start - SLACK);
  if (!before) return 0;
  const stop = before.end - room;
  return Math.max(0, stop < view.start - SLACK ? stop : before.start);
}

/** Where the row scrolls to have all of `segment` in view; where it is when it already does. */
export function reveal(segment: Span, view: Span): number {
  if (segment.start < view.start) return Math.max(0, segment.start);
  return segment.end > view.end ? Math.min(segment.start, segment.end - (view.end - view.start)) : view.start;
}

/** The mask that fades the ends with more beyond them. */
export function endFade(more: { back: boolean; on: boolean }, rtl: boolean): string | undefined {
  if (!more.back && !more.on) return undefined;
  const from = more.back ? 'transparent, #000 14px' : '#000';
  const to = more.on ? '#000 calc(100% - 14px), transparent' : '#000';
  return `linear-gradient(to ${rtl ? 'left' : 'right'}, ${from}, ${to})`;
}
