/**
 * Where the selection bar goes so the system's own text toolbar on a phone,
 * drawn around selected words, does not cover it.
 */

export interface Band {
  top: number;
  bottom: number;
}

/** Room the system toolbar takes over the words, and the drag handles under them. */
const OVER = 64;
const UNDER = 28;

/**
 * How far to move the bar (down positive) from where it would sit. `shift`
 * is how far it is moved now, kept while that still works.
 */
export function clearOfSelection(bar: Band, selection: Band, room: Band, shift: number): number {
  if (bar.top >= selection.top || bar.bottom <= bar.top) return 0;
  const above = selection.top - OVER;
  const below = selection.bottom + UNDER;
  const fits = (by: number) => bar.top + by >= room.top && bar.bottom + by <= room.bottom && (bar.bottom + by <= above || bar.top + by >= below);
  if (fits(shift) && (shift <= 0 || bar.top + shift >= below)) return shift;
  if (bar.bottom <= above) return 0;
  return [Math.floor(above - bar.bottom), Math.ceil(below - bar.top)].find(fits) ?? 0;
}
