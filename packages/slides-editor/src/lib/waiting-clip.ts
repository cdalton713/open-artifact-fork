/**
 * Which clip a step forward starts, of those on screen that wait for a click.
 * One that names a build step (`data-video-after`) waits until that step has
 * played; `none` starts on its own play button only.
 */

/** Index of the clip to start, or -1. The one with the keyboard focus starts whatever it waits for. */
export function waitingClip(clips: ReadonlyArray<{ after?: string; focused?: boolean }>, played: number): number {
  const focused = clips.findIndex((clip) => clip.focused);
  return focused >= 0 ? focused : clips.findIndex(({ after = '0' }) => after !== 'none' && Number(after) <= played);
}
