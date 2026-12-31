/** Where the words of a chart go so that they can be read: the names under its slots, its ticks, and the values at its marks. */

/** A name's letters, in pixels. */
export const NAME_SIZE = 12;
/** From one line of a name to the next. */
export const NAME_LINE = 15;
const NAME_LINES = 3;
/** Kept free between two words side by side. */
const APART = 8;
/** What a line of a given length takes both across and down when it is slanted by 45°. */
const SLANT = Math.SQRT1_2;

export interface NameRoom {
  /** From the middle of one slot to the middle of the next. */
  step: number;
  /** From the last slot of this chart to the first of the chart to its right, when there is one. */
  next?: number;
  /** Left of the first slot's middle. */
  before: number;
  /** The height the plot can give up. */
  spare: number;
  width: (words: string) => number;
}

/** `lines` holds each name's lines; without it every name is slanted. `height` is what they take beyond one line. */
export interface NameLayout {
  lines?: string[][];
  height: number;
}

/** Breaks a name between words, a word longer than a line having one to itself; one line more than allowed says it does not fit. */
function broken(name: string, across: number, width: NameRoom['width']): string[] {
  const lines: string[] = [];
  for (const word of name.trim().split(/ +/)) {
    const joined = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && width(joined) <= across) lines[lines.length - 1] = joined;
    else lines.push(word);
    if (lines.length > NAME_LINES) break;
  }
  return lines;
}

/** Whether names of these widths, each about the middle of its slot, stay apart. */
function keepApart(widths: number[], { step, next = Infinity }: NameRoom): boolean {
  return widths.every((width, i) => {
    const last = i === widths.length - 1;
    return (width + widths[last ? 0 : i + 1]!) / 2 + APART <= (last ? next : step);
  });
}

/** Shows every name of a chart: on one line, else broken between words, else slanted. Null when there is no room for that. */
export function layNames(names: readonly string[], room: NameRoom): NameLayout | null {
  const widths = names.map(room.width);
  if (keepApart(widths, room)) return { lines: names.map(name => [name]), height: 0 };
  if (room.step * SLANT < NAME_SIZE) return null;

  const lines = names.map(name => broken(name, room.step - APART, room.width));
  const most = Math.max(...lines.map(name => name.length));
  const height = (most - 1) * NAME_LINE;
  if (most <= NAME_LINES && height <= room.spare && keepApart(lines.map(name => Math.max(...name.map(room.width))), room)) return { lines, height };

  const reach = widths.map(width => width * SLANT);
  const drop = Math.ceil(Math.max(...reach));
  return drop <= room.spare && reach.every((left, i) => left + NAME_SIZE / 2 <= room.before + i * room.step) ? { height: drop } : null;
}

export interface Tick {
  at: number;
  words: string;
}

/** The ticks of a chart with another to its right, `next` further on: without the last where it would run into that chart's first. */
export function clearOfNext<T extends Tick>(ticks: T[], next: number, width: NameRoom['width']): T[] {
  const [first, last] = [ticks[0], ticks.at(-1)];
  if (!first || !last || first === last) return ticks;
  return first.at + next - last.at < (width(first.words) + width(last.words) + APART) / 2 ? ticks.slice(0, -1) : ticks;
}

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** A chart with more value labels than this keeps them where they are. */
const MANY_LABELS = 500;
/** This near a point of a line, a label's ground would cover it. */
const POINT = 3;

const meet = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const moved = (box: Box, dx: number, dy: number): Box => ({ left: box.left + dx, right: box.right + dx, top: box.top + dy, bottom: box.bottom + dy });

export interface ValueLabel {
  box: Box;
  /** For a label at the end of a bar: where the bar ends, where it starts, and how far from the end its label is. */
  bar?: { end: number; base: number; gap: number; lying: boolean };
  /** Whether it says a value of a line, an area or a point. */
  onLine?: boolean;
}

/**
 * A label stands above its bar's end, or to the right of it. A bar that goes down or left passes under its own label,
 * and a short one shows from behind it: that label moves past the bar's end, else to the other side of its base, where
 * it touches no bar, whisker or other label. `inside` is where a label may go.
 */
export function clearOfShortBars(labels: readonly ValueLabel[], marks: readonly Box[], inside: Box): Box[] {
  const boxes = labels.map(label => label.box);
  if (labels.length > MANY_LABELS) return boxes;
  for (const [i, { box, bar }] of labels.entries()) {
    if (!bar) continue;
    const { end, base, gap, lying } = bar;
    const long = lying ? base - end : end - base;
    const size = lying ? box.right - box.left : box.bottom - box.top;
    if (long <= gap || long >= gap + size + 4) continue;
    const spot = (lying ? [end - gap - box.right, base + gap - box.left] : [end + gap - box.top, base - gap - box.bottom])
      .map(by => (lying ? moved(box, by, 0) : moved(box, 0, by)))
      .find(
        to =>
          to.left >= inside.left && to.right <= inside.right && to.top >= inside.top && to.bottom <= inside.bottom &&
          !marks.some(mark => meet(to, mark)) &&
          !boxes.some((other, j) => j !== i && meet(to, other)),
      );
    if (spot) boxes[i] = spot;
  }
  return boxes;
}

/** Which labels of a line lie over a bar and need a ground of their own: not one that would cover another label or a point of a line. */
export function onBars(labels: readonly ValueLabel[], bars: readonly Box[], points: readonly { x: number; y: number }[]): boolean[] {
  if (labels.length > MANY_LABELS) return labels.map(() => false);
  return labels.map(
    ({ box, onLine }) =>
      !!onLine &&
      bars.some(bar => meet(box, bar)) &&
      !labels.some(other => other.box !== box && meet(box, other.box)) &&
      !points.some(({ x, y }) => meet(box, { left: x - POINT, right: x + POINT, top: y - POINT, bottom: y + POINT })),
  );
}
