import { uiText } from '../i18n/labels.ts';
/**
 * Find in the film: the words it shows and says, each with when it is on (as played) and, where it was read, its box
 * on the picture; the matches of a query in reading order; and where the playhead goes for a match. Pure.
 */

/** A run of the film's words. */
export interface FilmWords {
  text: string;
  title?: string;
  locked?: boolean;
  from: number;
  to: number;
  /** Film pixels: x, y, width, height; absent where its place is not known. */
  box?: readonly [number, number, number, number] | null;
  /** Said rather than shown (a voiceover line, a caption): its words are spread over its time. */
  heard?: boolean;
}

export interface FilmMatch {
  key: string;
  words: FilmWords;
  start: number;
  length: number;
  alike?: true;
}

export const MAX_QUERY_CHARS = 200;
/** A playhead this far inside a run of words already shows them. */
export const WORDS_EDGE_S = 0.15;

/** Spaces find treats as one: the plain ones and the no-break, figure and narrow no-break spaces. */
const SPACES = ' \t\n\r\f\u00a0\u2007\u202f';
const SPACE_RUN = new RegExp(`[${SPACES}]+`, 'g');
const ALIKE: Record<string, string> = { '\u00a0': ' ', '\u2007': ' ', '\u202f': ' ', \u03c2: '\u03c3', '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"' };
const SPACE_VARIANTS = new RegExp(`[${SPACES.slice(-3)}]`, 'g');
const MAY_SIMPLIFY = /[\u00c0-\u024f\u0386-\u03ce\u0401\u0451\u1e00-\u1fff\uff01-\uff9d]/;

function searchSpelling(text: string, i: number): string {
  const unit = text[i]!;
  const following = text.charCodeAt(i + 1);
  if (following === 0xff9e || following === 0xff9f) return unit;
  // Preserve the number of code units, including voiced and unvoiced kana.
  let candidate = unit;
  if (MAY_SIMPLIFY.test(unit)) {
    const simplified = unit.normalize('NFKD').replace(/[\u0300-\u036f]+/g, '');
    if (simplified.length === 1 && simplified !== ' ') candidate = simplified;
  }
  const kana = candidate.charCodeAt(0) - 0x30a1;
  return kana >= 0 && kana <= 0x55 ? String.fromCharCode(0x3041 + kana) : candidate;
}

/** Keep UTF-16 offsets stable. In replace mode do not equate different spellings or scripts. */
export function foldForFind(text: string, replacing = false): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = replacing ? text[i]! : searchSpelling(text, i);
    const lower = c.toLowerCase();
    const unique = lower.length === 1 ? lower : c;
    out += ALIKE[unique] ?? unique;
  }
  return out;
}

/** Whitespace runs as one space. */
export const oneLine = (text: string): string => text.replace(/\s+/g, ' ');

/** Where `query` starts in `text`, compared folded, without overlaps. */
export function findOffsets(text: string, query: string, matchCase = false, replacing = false): number[] {
  const compare = (s: string) => matchCase ? s.replace(SPACE_VARIANTS, ' ') : foldForFind(s, replacing);
  const needle = compare(query.replace(SPACE_RUN, ' '));
  if (needle.trim() === '') return [];
  const hay = compare(text);
  const found: number[] = [];
  let cursor = 0;
  while (cursor < hay.length) {
    const at = hay.indexOf(needle, cursor);
    if (at < 0) break;
    const literal = foldForFind(text.slice(at, at + needle.length), true) === foldForFind(query, true);
    if (literal || at >= (found.at(-1) ?? -needle.length) + needle.length) found.push(at);
    cursor = at + (literal ? needle.length : 1);
  }
  return found;
}

/** Every match of `query` in the film's words, in the order they come. */
export function filmMatches(words: readonly FilmWords[], query: string, matchCase = false, replacing = false): FilmMatch[] {
  const asked = query.slice(0, MAX_QUERY_CHARS).replace(SPACE_RUN, ' ');
  if (asked.trim() === '') return [];
  const seen = new Map<string, number>();
  return [...words]
    .sort((a, b) => a.from - b.from)
    .flatMap((words) => {
      const count = seen.get(words.text) ?? 0;
      seen.set(words.text, count + 1);
      return findOffsets(words.text, asked, matchCase, replacing).map((start) => ({
        key: `${count}|${start}|${words.text}`,
        words,
        start,
        length: asked.length,
        ...(foldForFind(words.text.slice(start, start + asked.length), true) !== foldForFind(asked, true) ? { alike: true as const } : {}),
      }));
    });
}

const wellInside = (words: FilmWords, now: number): boolean => now >= words.from + WORDS_EDGE_S && now <= words.to - WORDS_EDGE_S;

/** Where the playhead goes to show a match; null: it already shows it. Said words go to the moment they are said. */
export function matchTime({ words, start, length }: FilmMatch, now: number): number | null {
  if (words.heard === true) return words.from + ((words.to - words.from) * (start + length / 2)) / Math.max(1, words.text.length);
  return wellInside(words, now) ? null : (words.from + words.to) / 2;
}

/** The first match still to come at `now` (or on now), else the first. */
export function firstMatchFrom(matches: readonly FilmMatch[], now: number): number {
  const index = matches.findIndex(({ words }) => words.to - WORDS_EDGE_S >= now);
  return index < 0 ? 0 : index;
}

/** The count the bar shows: "2/5". */
export const countShown = (current: number, total: number): string => `${current}/${total}`;

/** The count read out: "2 of 5", with the scene where there are scenes; "No matches". */
export function countSaid(current: number, total: number, place?: string): string {
  if (total === 0) return uiText('No matches');
  const count = `${current} of ${total}`;
  return place === undefined ? count : `${count}, ${place}`;
}

export function visibleHit(match: FilmMatch | undefined, time: number, playing: boolean): FilmWords['box'] {
  const words = match?.words;
  if (!words || playing || words.heard || time < words.from || time > words.to) return null;
  return words.box ?? null;
}

type Bounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

/** Move the search bar across only when that side is clear. */
export function searchAtStart(hit: Bounds, player: Bounds, bar: Bounds, rtl: boolean): boolean {
  if (hit.top >= bar.bottom + 8) return false;
  const mirror = player.left + player.right - bar.right;
  const normal = rtl ? Math.min(mirror, bar.left) : Math.max(mirror, bar.left);
  const clear = (x: number) => hit.left >= x + bar.right - bar.left + 8 || hit.right <= x - 8;
  return !clear(normal) && clear(normal === mirror ? bar.left : mirror);
}
