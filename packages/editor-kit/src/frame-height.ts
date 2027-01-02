/**
 * How tall a page asks to be where another artifact shows it, on a page that scrolls past it. Everything here is pure;
 * an editor asks through its Shell connection (`embedSize`).
 */

/** The height asked for, px. */
const FRAME_MIN_HEIGHT = 120;
const FRAME_MAX_HEIGHT = 720;
/** On a low screen the frame still may be this tall. */
const FRAME_LOW_SCREEN_HEIGHT = 560;
/** The share of the screen's height one frame may take. */
const FRAME_SCREEN_SHARE = 0.7;
/** A width that moved no further than this keeps the height it has (a scrollbar coming and going, say). */
const FRAME_WIDTH_SLACK = 24;

/**
 * The height to ask the embedding page for. `shape`: the content's height over its width. `margin`: the room left
 * around it. `foot`: what a bar under it takes.
 */
export function frameHeight({ width, shape, screenHeight, margin = 0, foot = 0 }: { width: number; shape: number; screenHeight: number; margin?: number; foot?: number }): number {
  const around = 2 * margin;
  const wanted = (width - around) * Math.min(1, shape) + around + foot;
  const most = Math.min(FRAME_MAX_HEIGHT, Math.max(FRAME_LOW_SCREEN_HEIGHT, screenHeight * FRAME_SCREEN_SHARE));
  return Math.round(Math.min(most, Math.max(FRAME_MIN_HEIGHT, wanted)));
}

/** Whether a frame of this width asks for its height again. `asked`: the width it last asked at. */
export function asksAgain(asked: number | undefined, width: number): boolean {
  return asked === undefined || Math.abs(width - asked) > FRAME_WIDTH_SLACK;
}
