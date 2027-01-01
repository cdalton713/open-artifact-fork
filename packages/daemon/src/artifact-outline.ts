/**
 * What a page that declares `artifacts` reads of another artifact without showing it (the Type API's
 * `artifact.outline`): its id, type and title from the daemon's record, and for a doc what its type server tells of
 * its tabs (docs' `read` with payload `{kind: 'count'}`).
 */
import type { ArtifactOutline, ArtifactOutlinePart, ArtifactRecord } from '@openartifactsai/protocol';

/** The most parts an outline lists. */
export const OUTLINE_MAX_PARTS = 2000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null);

/** What every type tells: the record's own facts, and no version. */
export function bareOutline(record: Pick<ArtifactRecord, 'id' | 'type' | 'title'>): ArtifactOutline {
  return { id: record.id, type: record.type, title: record.title, version: '' };
}

/** A doc's outline from its type server's answer; the bare one when the answer is not a doc's length. */
export function docOutline(record: Pick<ArtifactRecord, 'id' | 'type' | 'title'>, answer: unknown): ArtifactOutline {
  const bare = bareOutline(record);
  if (!isRecord(answer) || !Array.isArray(answer.tabs)) return bare;
  const head = count(answer.head);
  const parts: ArtifactOutlinePart[] = [];
  for (const tab of answer.tabs.slice(0, OUTLINE_MAX_PARTS)) {
    if (!isRecord(tab) || typeof tab.id !== 'string' || typeof tab.name !== 'string') continue;
    const rev = count(tab.rev);
    const words = count(tab.words);
    if (rev === null || words === null) continue;
    const punctuation = count(tab.punctuation);
    parts.push({ id: tab.id, name: tab.name, ...(typeof tab.subtabOf === 'string' ? { parent: tab.subtabOf } : {}), rev, words, ...(punctuation === null ? {} : { punctuation }) });
  }
  const counted = parts.every(part => part.punctuation !== undefined);
  return {
    ...bare,
    version: head === null ? '' : String(head),
    ...(typeof answer.updated === 'string' && !Number.isNaN(Date.parse(answer.updated)) ? { updated: answer.updated } : {}),
    words: count(answer.words) ?? parts.reduce((sum, part) => sum + part.words, 0),
    ...(counted ? { punctuation: count(answer.punctuation) ?? parts.reduce((sum, part) => sum + part.punctuation!, 0) } : {}),
    parts,
  };
}
