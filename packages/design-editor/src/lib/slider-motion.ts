export type SlideIntent = 'undecided' | 'slide' | 'scroll';

/** A thumb drag starts on the handle. A track tap needs enough horizontal motion to become a drag. */
export function slideIntent(horizontal: number, vertical: number, track: boolean): SlideIntent {
  const across = Math.abs(horizontal);
  const down = Math.abs(vertical);
  const slop = 9;
  if (track ? down > slop : down > Math.max(across, slop * 2)) return 'scroll';
  if (across > slop && across >= down * (track ? 2 : 1)) return 'slide';
  return 'undecided';
}

export function slideValue(ratio: number, min: number, max: number, step: number): number {
  const raw = min + Math.max(0, Math.min(1, ratio)) * (max - min);
  const snapped = step > 0 ? min + step * Math.round((raw - min) / step) : raw;
  return Math.min(max, Math.max(min, Number(snapped.toFixed(10))));
}
