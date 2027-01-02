/**
 * Scrolling the stage while a drag rests near its edge, so that what is
 * being dragged can go on past the part of the slide that shows.
 */

/** The strip along each edge that scrolls, screen pixels. */
const BAND = 32;
/** How far the pointer goes from the press before resting near an edge counts, screen pixels. */
const TRAVEL = 9;
/** How long it rests there before the stage starts to scroll, ms. */
const DWELL = 150;
/** The speed at the very edge and past it, screen pixels a second. */
const SPEED = 720;
/** The longest step between two frames that is made up for, ms. */
const LONGEST_FRAME = 50;

/** A place on the screen. */
export interface ScreenPoint {
  clientX: number;
  clientY: number;
}

/** The part of the screen the stage shows in. */
export interface ScreenArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** How hard a pointer at `at` pushes against the ends of `low`–`high`: -1 at the low end, 1 at the high one, 0 between the bands. */
export function edgePush(at: number, low: number, high: number): number {
  const band = Math.min(BAND, (high - low) / 4);
  if (!(band > 0)) return 0;
  if (at < low + band) return -Math.min(1, (low + band - at) / band);
  if (at > high - band) return Math.min(1, (at - high + band) / band);
  return 0;
}

/** What {@link edgePan} scrolls, and how it hears of frames. */
export interface EdgePanStage {
  area(): ScreenArea;
  scrollBy(dx: number, dy: number): void;
  requestFrame?(step: (now: number) => void): number;
  cancelFrame?(id: number): void;
}

/** Scrolls the stage while the pointer of a drag that began at `press` rests near an edge. */
export function edgePan(stage: EdgePanStage, press: ScreenPoint): { follow(point: ScreenPoint): void; stop(): void } {
  const requestFrame = stage.requestFrame ?? ((step) => requestAnimationFrame(step));
  const cancelFrame = stage.cancelFrame ?? ((id) => cancelAnimationFrame(id));
  // A scroller only takes whole pixels, so the rest waits for the next frame.
  let owed = { x: 0, y: 0 };
  let point = press;
  let traveled = false;
  let last = 0;
  let since: number | null = null;
  let frame: number | null = null;

  const push = (): { x: number; y: number } => {
    const { left, top, right, bottom } = stage.area();
    return { x: edgePush(point.clientX, left, right), y: edgePush(point.clientY, top, bottom) };
  };
  const step = (now: number): void => {
    const toward = push();
    if (!toward.x && !toward.y) {
      frame = since = null;
      owed = { x: 0, y: 0 };
      return;
    }
    frame = requestFrame(step);
    since ??= now;
    const reach = (SPEED * Math.min(now - last, LONGEST_FRAME)) / 1000;
    last = now;
    if (now - since < DWELL) return;
    owed = { x: owed.x + toward.x * reach, y: owed.y + toward.y * reach };
    const whole = { x: Math.trunc(owed.x), y: Math.trunc(owed.y) };
    owed = { x: owed.x - whole.x, y: owed.y - whole.y };
    if (whole.x || whole.y) stage.scrollBy(whole.x, whole.y);
  };
  return {
    follow(next) {
      point = next;
      traveled ||= Math.hypot(point.clientX - press.clientX, point.clientY - press.clientY) >= TRAVEL;
      if (traveled && frame === null) frame = requestFrame(step);
    },
    stop() {
      if (frame !== null) cancelFrame(frame);
      frame = since = null;
    },
  };
}
