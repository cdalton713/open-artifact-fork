/**
 * Where the words around a chart go: how a long name breaks into lines, how
 * much room the names take from the plot, which ticks keep their number, and
 * on which side of a bar its label sits. Pure geometry in slide pixels.
 */

/** How wide a line of text is at a font size. */
export type TextWidth = (text: string, size: number, bold?: boolean) => number;

/** The width of one line, its size already settled. */
type LineWidth = (line: string) => number;

/** Line height of chart text, in font sizes. */
export const CHART_LINE = 1.2;

/** Ends a line that had to be cut. */
export const CUT = '\u2026';

const longest = (lengths: readonly number[]): number => lengths.reduce((most, n) => Math.max(most, n), 0);

/** Text width from typical letter shapes, for where there is no canvas to measure on. */
export function estimateTextWidth(text: string, size: number, bold = false): number {
  let ems = 0;
  for (const char of text) {
    if (/\p{M}/u.test(char)) continue;
    if (isIdeographic(char) || /[\p{Script=Hangul}\p{Extended_Pictographic}]/u.test(char) && char > '\u2000') ems += 1;
    else if ("ijl.,:;'|!()[] ".includes(char)) ems += 0.3;
    else if ('mwMW@%'.includes(char)) ems += 0.88;
    else if (/\p{Lu}/u.test(char)) ems += 0.66;
    else ems += 0.55;
  }
  return ems * size * (bold ? 1.06 : 1);
}

/** One line that fits `room`, its end replaced with … when it is too long. */
export function clipLine(text: string, room: number, width: LineWidth): string {
  const line = text.replaceAll('\n', ' ');
  if (width(line) <= room) return line;
  const chars = [...line];
  const shown = (count: number): string => chars.slice(0, count).join('');
  let fits = 1;
  for (let step = chars.length; step >= 1; step = step === 1 ? 0 : Math.ceil(step / 2)) {
    while (fits + step < chars.length && width(shown(fits + step) + CUT) <= room) fits += step;
  }
  return shown(fits).trimEnd() + CUT;
}

const inBlock = (char: string, first: string, last: string): boolean => char >= first && char <= last;

/** Han, kana and full-width punctuation: scripts written without spaces. */
function isIdeographic(char: string): boolean {
  return (
    /\p{Script=Han}/u.test(char) ||
    inBlock(char, '\u3001', '\u30ff') ||
    inBlock(char, '\uff61', '\uff9f') ||
    '\uff08\uff09\uff0c\uff1a\uff1b\uff01\uff1f\uff0f\uff5e'.includes(char)
  );
}

const HYPHENS = '-\u2010\u2013\u2014';
/** Small kana belong to the sound before them, so they never start a line. */
const SMALL_KANA = '\u3041\u3043\u3045\u3047\u3049\u3063\u3083\u3085\u3087\u308e\u30a1\u30a3\u30a5\u30a7\u30a9\u30c3\u30e3\u30e5\u30e7\u30ee\u30f5\u30f6';

const startsLine = (char: string): boolean =>
  /[\p{L}\p{N}\p{Ps}\p{Pi}\p{Sc}]/u.test(char) &&
  !/\p{Lm}/u.test(char) &&
  !SMALL_KANA.includes(char) &&
  !inBlock(char, '\uff67', '\uff6f');

/** Whether a name may break inside a word, between `chars[at - 1]` and `chars[at]`. */
function breaksInWord(chars: readonly string[], at: number): boolean {
  const last = chars[at - 1]!;
  const next = chars[at]!;
  const earlier = chars[at - 2] ?? '';
  if (!startsLine(next) || /[\s\p{Ps}\p{Pi}\p{Sc}]/u.test(last)) return false;
  if (HYPHENS.includes(last)) {
    const minus = (last === '-' || last === '\u2013') && isIdeographic(earlier) && /[\p{N}\p{Sc}]/u.test(next);
    if (minus) return false;
    if (/[\p{L}\p{M}\p{N}%]/u.test(earlier)) return true;
  }
  return isIdeographic(last) || isIdeographic(next);
}

/** The runs of a name a line break may fall between. `inWords` also breaks between ideographs and after hyphens. */
function pieces(name: string, inWords: boolean): string[] {
  const chars = [...name];
  const out: string[] = [];
  let from = 0;
  for (let at = 1; at < chars.length; at++) {
    if (/\s/.test(chars[at]!) || chars[at - 1] === '/' || (inWords && breaksInWord(chars, at))) {
      out.push(chars.slice(from, at).join(''));
      from = at;
    }
  }
  out.push(chars.slice(from).join(''));
  return out;
}

/** The widest run of a name that only a cut can shorten. */
const widestWord = (name: string, width: LineWidth): number => longest(pieces(name, false).map((word) => width(word.trim())));

/** Sets a name in at most `maxLines` lines of `room`; what is left over ends the last line with …. */
export function setInLines(name: string, room: number, maxLines: number, width: LineWidth, inWords = false): string[] {
  const lines: string[] = [];
  let line = '';
  for (const piece of pieces(name, inWords)) {
    const longer = (line + piece).trim();
    const full = piece.startsWith('\n') || width(longer) > room;
    if (line !== '' && full && lines.length + 1 < maxLines) {
      lines.push(line);
      line = piece.trim();
    } else {
      line = longer;
    }
  }
  return [...lines, line].map((each) => clipLine(each, room, width));
}

const isCut = (line: string): boolean => line.endsWith(CUT);
const anyCut = (lines: readonly string[]): boolean => lines.some(isCut);
const lettersShown = (lines: readonly string[]): number => lines.join('').replaceAll(CUT, '').replace(/\s/g, '').length;

/** Breaks a name inside its words when that shows more of it than `lines`, which had to cut it. */
export function uncut(lines: string[], name: string, room: number, maxLines: number, width: LineWidth): string[] {
  if (!anyCut(lines)) return lines;
  const again = setInLines(name, room, maxLines, width, true);
  return !anyCut(again.slice(0, -1)) && lettersShown(again) > lettersShown(lines) ? again : lines;
}

/**
 * The ticks that get a number: all of them, or an evenly spaced few (from 0
 * when the axis has it) so that no two numbers touch. All when nothing fits.
 */
export function numberedTicks(
  ticks: readonly number[],
  position: (tick: number) => number,
  numberWidth: (tick: number) => number,
  size: number,
): number[] {
  const apart = (shown: readonly number[], gap: number): boolean =>
    shown.every((tick, i) => {
      const next = shown[i + 1];
      return next === undefined || Math.abs(position(next) - position(tick)) >= (numberWidth(tick) + numberWidth(next)) / 2 + gap;
    });
  const zero = ticks.indexOf(0);
  for (const start of zero > 0 ? [zero, 0] : [0]) {
    for (let step = 1; step < ticks.length; step++) {
      const shown = ticks.filter((_, i) => (i - start) % step === 0);
      if (shown.length > 1 && apart(shown, size * (step === 1 ? 0.15 : 0.5))) return shown;
    }
  }
  return [...ticks];
}

export interface NameSetting {
  names: readonly string[];
  /** `x-every`: only each n-th name is written. */
  every: number;
  size: number;
  width: TextWidth;
  /** `align="center"`: up to 5 lines, less space between names. */
  centered: boolean;
  /** The axis stands where the values cross it, inside the plot. */
  insidePlot: boolean;
}

/** Names set in lines. `every`: how far apart the written ones are. */
export interface SetNames {
  lines: string[][];
  every: number;
}

const mostLines = (centered: boolean): number => (centered ? 5 : 3);

/** The names under a column, line or area chart. */
export function setColumnNames(
  setting: NameSetting,
  room: {
    /** The plot's width, and its height with nothing yet taken off for the names. */
    width: number;
    height: number;
    /** How many names' worth of width that is: one less than there are when the outer two stand on its edges. */
    slots: number;
    /** `plot` says where the plot is, so its height already leaves out the names. */
    placed: boolean;
    /** What the first and last name may take beyond the plot; null when no name may leave its slot. */
    ends: number | null;
    /** Names stay in their slots however narrow those are, instead of being turned or left out. */
    level: boolean;
    /** `x-turn`: names stand on a slant even where they fit. */
    turn?: boolean;
    /** `x-upright`: turned names stand straight up. */
    upright?: boolean;
    /** How long a name may be where only each n-th is written, and where it is turned. */
    longest: number;
    longestTurned: number;
  },
): SetNames & { added: number; turned: boolean } {
  const { names, every, size, centered } = setting;
  const width: LineWidth = (line) => setting.width(line, size);
  const maxLines = mostLines(centered);
  const pitch = (room.width / Math.max(1, room.slots)) * Math.min(every, Math.max(1, names.length));
  const slot = pitch - size * (centered ? 0.1 : 0.3);
  const written = names.flatMap((name, i) => (i % every === 0 ? [{ name, i, word: widestWord(name, width) }] : []));
  const words = written.map((one) => one.word);
  const fits = words.every((word, k) => (centered ? (word + (words[k + 1] ?? words[k - 1] ?? word)) / 2 : word) <= slot);

  const inSlots = names.map((name) => setInLines(name, slot, maxLines, width));
  const taken = ({ name, i, word }: (typeof written)[number]): number =>
    Math.max(word, lettersShown(inSlots[i]!) < lettersShown([name]) ? slot : longest(inSlots[i]!.map(width)));
  const ends = room.ends;
  const widthOf = (k: number): number => {
    const word = words[k]!;
    if (fits) {
      const beside = [words[k - 1] ?? 0, words[k + 1] ?? 0].map((other) => 2 * slot - other);
      return Math.max(word, Math.min(slot, ...beside));
    }
    if (ends === null || word <= slot) return slot;
    const spare = [written[k - 1], written[k + 1]].map((other) => (other ? 2 * (pitch - size * 0.15) - taken(other) : ends));
    return word <= Math.min(...spare) ? word : slot;
  };

  if (!room.level && (room.turn === true || !fits)) {
    const numbered = names.every((name) => /^\d+$/.test(name));
    const turned = centered ? (room.turn ?? (slot > size / 2 || !numbered)) : (room.turn === true || names.length <= 24) && slot > size * 0.9;
    const cut = names.map((name) => clipLine(name, turned ? room.longestTurned : room.longest, width));
    const each = turned ? size * (room.upright ? 1.1 : centered ? 1.4 : 1) : longest(cut.map(width)) + size * (centered ? 0.5 : 1);
    const apart = Math.ceil((each * room.slots) / Math.max(1, room.width));
    return { lines: cut.map((line) => [line]), every: Math.max(every, apart), added: 0, turned };
  }

  const lines = [...inSlots];
  written.forEach(({ name, i }, k) => {
    lines[i] = setInLines(name, widthOf(k), maxLines, width);
  });
  const used = longest(lines.map((each) => each.length));
  const lineHeight = size * CHART_LINE;
  const plotHeight = room.placed ? room.height : room.height - used * lineHeight;
  const more = setting.insidePlot ? 0 : Math.max(0, Math.floor(plotHeight / 4 / lineHeight));
  const limit = Math.min(maxLines, used + more);

  let added = 0;
  written.forEach(({ name, i }, k) => {
    const before = lines[i]!;
    const narrow = uncut(before, name, Math.min(pitch - size * 0.5, widthOf(k)), limit, width);
    const wide = uncut(before, name, widthOf(k), limit, width);
    lines[i] = anyCut(narrow) && !anyCut(wide) ? wide : narrow;
    added = Math.max(added, lines[i]!.length - before.length);
  });
  return { lines, every, added, turned: false };
}

/** The names beside a bar chart. `widest` is the room they need; `grown` what a placed plot gives up for them. */
export function setBarNames(
  setting: NameSetting,
  room: {
    /** Width of the plot and the names together. */
    width: number;
    height: number;
    /** With `plot` set: the space beside the plot on the names' side, how far in the axis stands, and from there to the text. */
    placed?: { beside: number; crossing: number; gap: number };
  },
): SetNames & { widest: number; grown: number } {
  const { names, size, centered, insidePlot } = setting;
  const width: LineWidth = (line) => setting.width(line, size);
  const pitch = room.height / Math.max(1, names.length);
  const roomFor = (share: number, stretch = 1): number =>
    room.placed ? room.placed.beside * stretch + room.placed.crossing - room.placed.gap : room.width * share;
  const linesAt = (lineHeight: number): number =>
    Math.max(1, Math.min(mostLines(centered), Math.floor(pitch / (size * lineHeight))));

  let lines = names.map((name) => setInLines(name, roomFor(centered ? 0.4 : 0.35), linesAt(CHART_LINE), width));
  if (centered && lines.some((each) => isCut(each.at(-1)!))) {
    lines = names.map((name) => setInLines(name, roomFor(0.5, 1.1), linesAt(0.8), width));
  }
  const every = Math.max(setting.every, Math.ceil((size * CHART_LINE * names.length) / Math.max(1, room.height)));
  const most = roomFor(centered ? 0.5 : 0.35);
  const again = (space: number): string[][] =>
    lines.map((each, i) => (i % every === 0 ? uncut(each, names[i]!, space, linesAt(CHART_LINE), width) : each));
  lines = again(most);

  let grown = 0;
  if (room.placed && !insidePlot) {
    const wider = again(most + size);
    lines = lines.map((each, i) => {
      if (!anyCut(each) || anyCut(wider[i]!)) return each;
      grown = Math.max(grown, longest(wider[i]!.map(width)) - most);
      return wider[i]!;
    });
  }
  return { lines, every, grown, widest: longest(lines.flat().map(width)) };
}

export interface BarLabel {
  /** Along the value axis, in px: where the bar starts and where it ends. */
  from: number;
  to: number;
  /** Which way the bar grows, 1 or -1; for a bar without length, which side its label takes. */
  way: number;
  /** The label's length along the axis, and its distance from the bar's end. */
  span: number;
  gap: number;
  place: 'outside' | 'inside' | 'center' | 'below';
  /** The words run along the axis, as on a bar chart. */
  lengthwise: boolean;
  /** The label stays in its bar however short that is. */
  holds: boolean;
  /** Centre of the label one segment earlier in the stack. */
  previous?: number;
  /** Whether a label that is (`true`) or is not (`false`) in its bar leaves it for a colour that reads. */
  leaves: (within: boolean) => boolean;
}

/**
 * Where a bar's label is centred along the value axis. `pushed`: moved off the
 * label before it in the stack. `left`: beyond the bar, in place of a colour
 * that does not read.
 */
export function placeBarLabel(label: BarLabel): { at: number; state: 'inside' | 'outside' | 'pushed' | 'left' } {
  const { from, to, way, span, place, previous } = label;
  const length = Math.abs(to - from);
  const reach = span / 2 + label.gap;
  const beyond = to + way * reach;
  if (place === 'outside') return { at: beyond, state: 'outside' };

  const within = label.holds || length >= 2 * reach;
  let at = beyond;
  if (within) at = place === 'center' ? (from + to) / 2 : place === 'below' ? from + way * reach : to - way * reach;
  const touches = previous !== undefined && (at - previous) * way < span * 0.7;
  const misfits = !within || touches || (label.lengthwise && length < span);
  if (misfits && label.leaves(within)) return { at: beyond, state: 'left' };
  if (touches) return { at: previous + way * span * 0.7, state: 'pushed' };
  return { at, state: within ? 'inside' : 'outside' };
}
