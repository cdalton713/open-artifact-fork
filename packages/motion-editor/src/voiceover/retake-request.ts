import { MAX_ASSETS, type VoiceoverChange } from '@openartifactsai/motion-core';
import type { MediaProvenance } from '@openartifactsai/runtime';
import type { RecordedChange } from './retake-write.ts';

export type VoiceDraft = { key: string; change: VoiceoverChange };
export type Reading = Pick<MediaProvenance['request'], 'voice' | 'instructions' | 'language'>;
export interface Batch {
  reading: Reading;
  entries: readonly VoiceDraft[];
}

const BATCH_LIMIT = 10;

export function sameReading(a: Reading, b: Reading): boolean {
  return a.voice === b.voice && a.instructions === b.instructions && a.language === b.language;
}

/** The provider accepts one voice and delivery per request. Leave different voices for the next press. */
export function chooseBatch(
  drafts: readonly VoiceDraft[],
  takes: ReadonlyMap<string, Reading>,
  refused: ReadonlySet<string> | 'all',
  sizes: { assets: number; lines: number },
): Batch | null {
  const count = Math.min(BATCH_LIMIT, drafts.length);
  if (!count || refused === 'all' || sizes.assets + count > MAX_ASSETS) return null;
  if (drafts.filter(({ change }) => !change.words).length >= sizes.lines) return null;
  if (drafts.some(({ change }) => !takes.has(change.audio) || refused.has(change.words))) return null;
  const reading = takes.get(drafts[0]!.change.audio)!;
  const entries: VoiceDraft[] = [];
  for (const entry of drafts.slice(0, count)) {
    if (!sameReading(reading, takes.get(entry.change.audio)!)) break;
    entries.push(entry);
  }
  return { reading, entries };
}

/** Speech numbers skip the rows being removed. A missing clip must never remove its line. */
export function batchChanges(
  entries: readonly VoiceDraft[],
  clips: readonly (NonNullable<RecordedChange['clip']> & { n: number })[],
): RecordedChange[] {
  const byNumber = new Map(clips.map((clip) => [clip.n, clip]));
  const edits: RecordedChange[] = [];
  let number = 0;
  for (const { change } of entries) {
    const clip = change.words ? byNumber.get(++number) : null;
    if (clip !== undefined) edits.push({ ...change, clip });
  }
  return edits;
}

/** Skip one declined sentence on the next try. A write conflict affects the whole edit. */
export function rejectedWords(
  entries: readonly VoiceDraft[],
  reason: string,
  line?: number,
): ReadonlySet<string> | 'all' {
  if (reason === 'unavailable' || reason === 'no_source') return 'all';
  const sentences = entries.map(({ change }) => change.words).filter(Boolean);
  if (!sentences.length) return new Set(['']);
  if (reason !== 'blocked' && line && sentences[line - 1]) return new Set([sentences[line - 1]!]);
  return new Set(sentences);
}

/** A pending recording can offer the original request once, and only to the panel that made it. */
export function replayIfCurrent(isCurrent: () => boolean, send: () => void): () => boolean {
  let done = false;
  return () => {
    if (done || !isCurrent()) return false;
    done = true;
    send();
    return true;
  };
}
