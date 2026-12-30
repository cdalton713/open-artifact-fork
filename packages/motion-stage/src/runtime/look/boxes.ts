/** Boxes on the stage, as the look's checks compare them. Pure: the page reads the boxes, these only weigh them. */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const areaOf = (box: Box): number => Math.max(0, box.w) * Math.max(0, box.h);

/** How far two spans along one axis run together, 0 where they don't meet. */
const common = (from1: number, length1: number, from2: number, length2: number): number =>
  Math.max(0, Math.min(from1 + length1, from2 + length2) - Math.max(from1, from2));

/** The area two boxes share. */
export const sharedArea = (a: Box, b: Box): number => common(a.x, a.w, b.x, b.w) * common(a.y, a.h, b.y, b.h);

/** How much of the smaller box the larger one covers, 0 to 1. */
export function overlapOfSmaller(a: Box, b: Box): number {
  const least = Math.min(areaOf(a), areaOf(b));
  return least > 0 ? sharedArea(a, b) / least : 0;
}

/** A box cut to the frame, or `null` where less than a pixel of it is left either way. */
export function insideFrame(box: Box, frame: Box): Box | null {
  const left = Math.max(box.x, frame.x);
  const top = Math.max(box.y, frame.y);
  const right = Math.min(box.x + box.w, frame.x + frame.w);
  const bottom = Math.min(box.y + box.h, frame.y + frame.h);
  return right - left > 1 && bottom - top > 1 ? { x: left, y: top, w: right - left, h: bottom - top } : null;
}

/** A line box runs well above and below its letters: the middle 60% of it holds them. */
export function lettersOf(line: Box): Box {
  return { x: line.x, y: line.y + 0.22 * line.h, w: line.w, h: 0.6 * line.h };
}

/** The alpha of a computed CSS color: rgba()'s fourth part, or the `/ a` that color() and oklch() take; 1 otherwise. */
export function colorAlpha(color: string): number {
  const text = String(color ?? '').trim();
  if (text === '' || text === 'transparent') return 0;
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close < open) return 1;
  const inside = text.slice(open + 1, close);
  const slash = inside.lastIndexOf('/');
  const given = slash >= 0 ? inside.slice(slash + 1).trim() : text.startsWith('rgba(') || text.startsWith('rgb(') ? (inside.split(/[\s,]+/).filter(Boolean)[3] ?? '') : '';
  if (given === '') return 1;
  const value = parseFloat(given);
  if (!Number.isFinite(value)) return 1;
  return given.endsWith('%') ? value / 100 : value;
}

/** Which edge of a box a line of words grazes from outside it: its letters touch it or cross it by up to a third of their height. */
export function grazedEdge(words: Box, box: Box, size: number): 'top' | 'bottom' | null {
  const across = Math.min(words.x + words.w, box.x + box.w) - Math.max(words.x, box.x);
  if (across < 0.25 * Math.min(words.w, box.w) || box.h < 0.5 * words.h) return null;
  const slack = 0.08 * size;
  const intoTop = words.y + words.h - box.y;
  if (intoTop > -slack && intoTop <= words.h / 3) return 'top';
  const intoBottom = box.y + box.h - words.y;
  if (intoBottom > -slack && intoBottom <= words.h / 3) return 'bottom';
  return null;
}

/**
 * Two cards empty at least half a second apart, with no moment between them where the card was seen filled or is
 * still to be drawn: the two times, else `null`.
 */
export function emptyStretch(empty: readonly number[], filled: readonly number[], now: number, toDraw: readonly number[] = []): [number, number] | null {
  const breaks = [...filled, ...toDraw];
  const unbroken = empty.filter((then) => {
    const from = Math.min(then, now);
    const to = Math.max(then, now);
    return !breaks.some((t) => t > from && t < to);
  });
  const apart = unbroken.find((then) => Math.abs(then - now) >= 0.5 - 1e-6);
  if (apart !== undefined) return [Math.min(apart, now), Math.max(apart, now)];
  if (unbroken.length === 0) return null;
  const first = Math.min(...unbroken);
  const last = Math.max(...unbroken);
  return last - first >= 0.5 - 1e-6 ? [first, last] : null;
}

/** Space available above a visible caption. Only automatic captions reserve space between cues. */
export function captionFloor(top: number | null, automatic: boolean, lastScene: boolean): number {
  if (top !== null && top > 0.6) return top;
  return automatic && !lastScene ? 0.86 : 1;
}

/** A point at which to test whether a caption covers more than a sliver of a line. */
export function coveredWords(letters: Box, background: Box): { x: number; y: number } | null {
  if (common(letters.y, letters.h, background.y, background.h) <= letters.h * 0.2) return null;
  const overlap = common(letters.x, letters.w, background.x, background.w);
  if (overlap <= letters.h) return null;
  return { x: Math.max(letters.x, background.x) + overlap / 2, y: letters.y + letters.h / 2 };
}

/** Compare the edges of two boxes measured in fractions of the frame. */
export const stillThere = (a: Box, b: Box): boolean =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.x + a.w - b.x - b.w), Math.abs(a.y + a.h - b.y - b.h)) < 0.006;

export function spanOfBoxes(boxes: readonly Box[]): Box | null {
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}

/** Margins around a stationary group on a plain background, allowing centre alignment with or without the captions. */
export function captionMargins(boxes: readonly Box[], floor: number, solid: boolean) {
  if (boxes.some((b) => b.x < 0.01 || b.y < 0.005 || b.x + b.w > 0.99 || b.y + b.h > 0.995)) return null;
  const main = boxes.filter((box) => areaOf(box) >= 0.012);
  const span = spanOfBoxes(main.length && boxes.length - main.length <= 2 ? main : boxes);
  if (!span) return null;
  const { x: left, y: top } = span;
  const right = 1 - left - span.w;
  const bottom = top + span.h;
  const below = Math.max(0, floor - bottom);
  const offCenter = Math.abs(left - right) > 0.05 || Math.min(Math.abs(top - below), Math.abs(top + bottom - 1)) > 0.12;
  let count = 0;
  if (solid) {
    // Sampling the union also accounts for overlapping cards.
    for (let row = 0; row < 24; row++) {
      const y = floor * (row + 0.5) / 24;
      for (let col = 0; col < 24; col++) {
        const x = (col + 0.5) / 24;
        if (boxes.some((b) => x >= b.x && y >= b.y && x <= b.x + b.w && y <= b.y + b.h)) count++;
      }
    }
  }
  const fill = solid && count / 576 < 0.2 ? count / 576 : null;
  return offCenter || fill !== null ? { left, right, top, below, fill } : null;
}
