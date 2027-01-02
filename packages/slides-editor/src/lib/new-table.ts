/** The size and the place of a table added from the picker. */

import { SLIDE_HEIGHT, SLIDE_WIDTH, type Rect } from '@openartifactsai/slides-core';
import { clearRect } from './free-spot.ts';

const COLUMN = 300;
const ROW = 76;
const MARGIN = 128;

/** Against the left margin halfway down the slide, or the clear spot nearest to that. */
export function newTablePlace(taken: readonly Rect[], rows: number, columns: number): Rect {
  const w = Math.min(columns * COLUMN, SLIDE_WIDTH - 2 * MARGIN);
  const h = rows * ROW;
  // One taller than the slide starts at the top, with the cell typed in first in view.
  const y = Math.max(0, (SLIDE_HEIGHT - h) / 2);
  const usual = { x: MARGIN + w / 2, y: y + h / 2 };
  const spot = clearRect(taken, { w, h }, usual, { w: SLIDE_WIDTH, h: SLIDE_HEIGHT });
  return { x: Math.round(spot?.x ?? MARGIN), y: Math.round(spot?.y ?? y), w, h };
}
