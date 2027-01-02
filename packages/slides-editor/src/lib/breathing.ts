/** The dimming of a placeholder (`.oa-breathe` in styles.css), one breath after another. */

export const BREATH_MS = 2000;
/** A placeholder that just appeared stays lit for this many breaths, so a short wait shows no flicker. */
const RESTED_BREATHS = 2;
/** Placeholders one under another dim in a wave, each this much after the one above, ms. */
const ROW_STAGGER_MS = 90;

/** How long the placeholder in row `row` waits before it first dims, ms. */
export function firstDimAfter(row = 0): number {
  return RESTED_BREATHS * BREATH_MS + row * ROW_STAGGER_MS;
}

/** The style that goes with the `oa-breathe` class. */
export function breathing(row = 0): { animationDelay: string } {
  return { animationDelay: `${firstDimAfter(row)}ms` };
}
