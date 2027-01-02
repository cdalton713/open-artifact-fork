/**
 * When a row of choices shows as segments and when as a menu: segments while
 * their words fit on one line, a menu while they do not.
 */

/** The width a row's words were found to need, while it has less. */
export interface TightRow {
  /** The words measured: other words are measured anew. */
  words: string;
  needs: number;
}

/** Overflow allowed for rounding, px. */
const SLACK = 0.5;

/**
 * The row's state after a measurement: null for segments, else the width at which the segments come back.
 * `overflow`: how far the segments run past the row (null while the menu shows, or before layout).
 */
export function fitWords(tight: TightRow | null, words: string, width: number, overflow: number | null): TightRow | null {
  if (tight?.words === words) return width >= tight.needs ? null : tight;
  return overflow !== null && overflow > SLACK ? { words, needs: width + overflow } : null;
}
