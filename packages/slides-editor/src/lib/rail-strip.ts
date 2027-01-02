/**
 * The measures of the slide rail's thumbnails: how wide they may get beside
 * and under the stage, where the strip under the stage scrolls as they
 * change width, and where the drop line goes between two of them.
 */

/** The slide's own size; only its shape matters here. */
export interface SlideShape {
  width: number;
  height: number;
}

/** The width a thumbnail has before anyone resizes the rail, px. */
export const DEFAULT_THUMB = 135;
/** The narrowest width the rail can be given, px. */
export const SMALLEST_THUMB = 124;
/** The widest one in the strip, px. */
const WIDEST_IN_STRIP = 480;

/** Beside a thumbnail in the column: its number and the list's padding, px. */
export const COLUMN_ROOM = 57;

/** The strip along its length, px: before the first slide, after the last, and from one slide to the next. */
export const STRIP = { start: 40, end: 20, gap: 40 } as const;
/** The strip's height besides its thumbnails, px. */
const STRIP_ROOM = 48;
/** The stage above the strip keeps this much of the window's height, px. */
const STAGE_KEEPS = 200;

/**
 * How much of its width a slide fills in the strip. One taller than 4:3 is
 * drawn narrower, so that its height stays that of a 4:3 slide.
 */
export function thumbAcross({ width, height }: SlideShape): number {
  return Math.min(1, (0.75 * width) / height);
}

/** Thumbnail width gained by one px of the strip's height. */
export function widthPerHeight(slide: SlideShape): number {
  return slide.width / slide.height / thumbAcross(slide);
}

/** The widest thumbnail of the column beside the stage. */
export function widestInColumn(windowWidth: number): number {
  return Math.max(SMALLEST_THUMB, Math.floor(Math.min(360, windowWidth * 0.32) - COLUMN_ROOM));
}

/** The widest thumbnail of the strip: one that leaves the stage its height, and shows whole along a strip `length` long. */
export function widestInStrip(windowHeight: number, length: number, slide: SlideShape): number {
  const height = Math.min(windowHeight * 0.4, windowHeight - STAGE_KEEPS) - STRIP_ROOM;
  const along = length - STRIP.start - STRIP.end - STRIP.gap;
  return Math.max(SMALLEST_THUMB, Math.floor(Math.min(WIDEST_IN_STRIP, height * widthPerHeight(slide), along / thumbAcross(slide))));
}

/** The strip at one moment: how far it is scrolled, how much of it shows, and how wide its slides are drawn. */
export interface StripMoment {
  scroll: number;
  length: number;
  drawn: number;
}

/**
 * Where the strip scrolls once its slides are drawn `drawn` wide and it is
 * `length` long, so that what is looked at stays put: the slide on the stage
 * (`at` in the order) while some of it shows, brought wholly into view with
 * the edge of the next one, else the middle of the strip. When nobody asked
 * for the new width (`automatic`), a slide cut off by the strip's edge does
 * not pull it along either.
 */
export function stripScroll(from: StripMoment, to: Omit<StripMoment, 'scroll'>, at: number, automatic = false): number {
  const before = from.drawn + STRIP.gap;
  const after = to.drawn + STRIP.gap;
  const left = STRIP.start + at * before - from.scroll;
  const right = left + from.drawn;
  // Scrolled so that what showed `x` along the strip, a share of one slide and the gap after it, shows there again.
  const holding = (x: number): number => STRIP.start + ((from.scroll + x - STRIP.start) / before) * after - x;
  const shows = at >= 0 && (automatic ? left >= 0 && right <= from.length : right > 0 && left < from.length);
  if (!shows) return Math.max(0, holding(from.length / 2));
  const start = STRIP.start + at * after;
  const kept = holding((left + right) / 2);
  const farthest = start - STRIP.start;
  const nearest = start + after + STRIP.start - to.length;
  return Math.max(0, Math.min(farthest, Math.max(nearest, kept)));
}

/**
 * How far the drop line between two slides of the column moves, px, to be
 * midway between what is drawn: a picked slide has an outline around it.
 */
export function dropLineShift(abovePicked: boolean, belowPicked: boolean): number {
  if (abovePicked === belowPicked) return -2;
  return belowPicked ? -4 : 0;
}
