/** Ten evenly spaced frames, including the two ends of a scene. */
const INTERVALS = 9;
const SIDE_STEP = 0.08;

/**
 * A group of alternating lines can switch styling for just a few frames.
 * Once the regular scan has identified those groups, examine both sides
 * of each sample without invalidating edits to unrelated layers.
 */
export function sampleLayers(
  start: number,
  end: number,
  indices: readonly number[],
  needsSides: (index: number) => boolean,
  visit: (time: number, rows: readonly number[]) => boolean,
): void {
  const duration = end - start;
  let rows = indices;
  for (const shift of [0, -SIDE_STEP, SIDE_STEP]) {
    for (let step = 0; step <= INTERVALS; step++) {
      const seconds = start + (step * duration) / INTERVALS + shift;
      const time = Math.min(end, Math.max(start, seconds));
      if (!visit(time, rows)) return;
    }
    if (shift === 0) {
      rows = indices.filter(needsSides);
      if (rows.length === 0) return;
    }
  }
}
