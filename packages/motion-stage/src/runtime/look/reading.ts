import { wordsIn } from './space.ts';

/** Measurements come from the displayed stage, every fifth of a second. */
export const READ_INTERVAL = 0.2;
const SECONDS_PER_WORD = 0.3;
const SETTLE = 1;
const SHORTEST = READ_INTERVAL * 1.5;

export interface ReadingSample {
  owner: { isConnected: boolean };
  text: string;
  /** A main line of text calls for a full read. Smaller details can be skimmed. */
  main: boolean;
}

interface Passage extends ReadingSample {
  shape: string;
  begin: number;
  available: number;
  end: number;
  shared: number;
}

interface Chapter {
  id: string;
  begin: number;
  end: number;
  skipped: boolean;
  passages: Passage[];
}

function inOrder(short: string, long: string): boolean {
  if (long.includes(short)) return true;
  const words = short.split(' ');
  let matched = 0;
  for (const word of long.split(' ')) if (word === words[matched]) matched++;
  return matched === words.length;
}

/** A line may be typing on, counting up, or replacing a line with the same leading words. */
function prefixWords(before: string, text: string): number {
  const split = /([ \p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}])/u;
  const was = before.split(split);
  const now = text.split(split);
  const different = was.findIndex((word, i) => word !== now[i]);
  return wordsIn(now.slice(0, different < 0 ? was.length : different).join(''));
}

interface Span { begin: number; end: number }
interface Deficit { chapter: Chapter; seconds: number; leaves: number }

/** Allocate the first free reading time after the words appear, earliest departures first. */
function finishTime(text: Passage, cost: number, reservations: Span[]): number {
  let cursor = text.available;
  for (const slot of reservations) {
    if (cursor >= slot.end) continue;
    if (cursor + cost <= slot.begin) break;
    cost -= Math.max(0, slot.begin - cursor);
    cursor = slot.end;
  }
  const end = cursor + cost;
  reservations.push({ begin: text.available, end });
  reservations.sort((a, b) => a.begin - b.begin);
  return end;
}

function deficit(chapter: Chapter, seen: Set<string>, live: Set<Passage>): Deficit | null {
  const skimmed = new Map<number, number>();
  const reads = new Map<Passage, number>();
  const arrivals = [...chapter.passages].sort((a, b) => a.begin - b.begin || a.end - b.end);
  for (const line of arrivals) {
    if (seen.has(line.text) || line.end - line.begin < SHORTEST) continue;
    seen.add(line.text);
    let count = wordsIn(line.text) - line.shared;
    if (!line.main) {
      const second = Math.floor(line.begin - chapter.begin);
      const previous = skimmed.get(second) ?? 0;
      count = Math.min(count, 3 - previous);
      skimmed.set(second, previous + count);
    }
    if (count > 0) reads.set(line, count * SECONDS_PER_WORD);
  }
  const reservations: Span[] = [];
  let worst: Deficit | null = null;
  const departures = [...reads.keys()].sort((a, b) => a.end - b.end || a.available - b.available);
  for (const line of departures) {
    const by = finishTime(line, reads.get(line)!, reservations);
    if (live.has(line) || (!line.main && line.end <= chapter.end - 0.5)) continue;
    const seconds = by + SETTLE - line.end;
    if (seconds < 1 - 1e-6 || (worst && worst.seconds >= seconds)) continue;
    worst = { chapter, seconds, leaves: line.end - chapter.begin };
  }
  return chapter.id && !chapter.skipped ? worst : null;
}

export class ReadingScan {
  readonly #chapters: Chapter[] = [];
  #active = new Set<Passage>();
  time = READ_INTERVAL / 2;
  elapsed = 0;
  done = false;

  add(id: string, samples: readonly ReadingSample[] | null): void {
    const begin = this.time - READ_INTERVAL / 2;
    const end = begin + READ_INTERVAL;
    this.time += READ_INTERVAL;
    let chapter = this.#chapters.at(-1);
    if (chapter?.id !== id) {
      chapter = { id, begin, end, skipped: false, passages: [] };
      this.#chapters.push(chapter);
    }
    chapter.end = end;
    if (!samples) chapter.skipped = true;
    const previous = this.#active;
    this.#active = new Set();
    for (const sample of samples ?? []) {
      const shown = sample.text.trim().replace(/\s+/g, ' ');
      const text = /[|_\u2588-\u258f]/.test(shown.slice(-1)) ? shown.slice(0, -1).trimEnd() : shown;
      if (!text) continue;
      const shape = text.replace(/\d[.,\d]*/g, '#');
      const free = [...previous];
      const related = free.filter((line) => inOrder(shape, line.shape) || inOrder(line.shape, shape));
      const same = (line: Passage): boolean => line.owner === sample.owner;
      let line = related.find(same) ?? free.find((item) => item.text === text) ?? chapter.passages.find((item) => item.text === text)
        ?? related.find((item) => !item.owner.isConnected && chapter.passages.includes(item));
      if (!line) {
        const was = free.find(same);
        const shared = was ? prefixWords(was.text, text) : 0;
        line = { ...sample, begin, end, available: begin, shared, shape, text };
        chapter.passages.push(line);
      } else {
        if (line.main && wordsIn(line.text) < wordsIn(text)) {
          const spent = (wordsIn(line.text) - line.shared) * SECONDS_PER_WORD;
          line.available = Math.max(line.available, begin - spent);
        }
        line.owner = sample.owner;
        line.end = end;
        line.shape = shape;
        if (text.length >= line.text.length) line.text = text;
        previous.delete(line);
      }
      this.#active.add(line);
    }
  }

  message(): string | null {
    // The last scene can be left on screen when playback stops.
    const seen = new Set<string>();
    const late = this.#chapters.slice(0, -1)
      .map((scene) => deficit(scene, seen, this.#active))
      .filter((problem) => problem !== null)
      .sort((a, b) => b.seconds - a.seconds).slice(0, 8)
      .sort((a, b) => a.chapter.begin - b.chapter.begin)
      .map(({ chapter, seconds, leaves }) => `scene ${chapter.id} lacks ${seconds.toFixed(1)} s (words leave ${leaves.toFixed(1)} s in)`);
    return late.length ? 'too fast to read: ' + late.join('; ') + '.' : null;
  }
}
