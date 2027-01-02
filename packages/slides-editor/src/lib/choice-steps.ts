/** Where the arrow keys lead among choices shown as pictures. */

/** One after the other, round the ends: forward with Right and Down. Null for any other key. */
export function nextChoice(key: string, index: number, count: number, rtl = false): number | null {
  const forward = key === 'ArrowDown' || key === (rtl ? 'ArrowLeft' : 'ArrowRight');
  if (!forward && key !== 'ArrowUp' && key !== (rtl ? 'ArrowRight' : 'ArrowLeft')) return null;
  return (index + (forward ? 1 : count - 1)) % count;
}

/**
 * Over a grid filled row by row, stopping at its edges. Down from above a gap
 * in the last row goes to the last choice. Null for any other key.
 */
export function nextInGrid(key: string, index: number, count: number, columns: number, rtl = false): number | null {
  const ahead = rtl ? -1 : 1;
  switch (key) {
    case 'ArrowRight':
    case 'ArrowLeft': {
      const next = index + (key === 'ArrowRight' ? ahead : -ahead);
      return next >= 0 && next < count ? next : index;
    }
    case 'ArrowUp':
      return index >= columns ? index - columns : index;
    case 'ArrowDown':
      if (index + columns < count) return index + columns;
      return Math.floor(index / columns) < Math.floor((count - 1) / columns) ? count - 1 : index;
    default:
      return null;
  }
}
