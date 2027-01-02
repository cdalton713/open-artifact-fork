/**
 * What a page that declares `artifacts` reads of another artifact without showing it (the Type API's
 * `artifact.outline`): its id, type and title from the daemon's record, and for a doc what its type server tells of
 * its tabs (docs' `read` with payload `{kind: 'count'}`).
 */
import type { ArtifactOutline, ArtifactOutlineHeading, ArtifactOutlinePart, ArtifactRecord } from '@openartifactsai/protocol';

/** The most parts an outline lists. */
export const OUTLINE_MAX_PARTS = 2000;
/** The most headings an outline lists over all its parts: a part that would go past it carries none. */
export const OUTLINE_MAX_HEADINGS = 10_000;
/** The longest words of a heading an outline carries. */
const HEADING_TEXT_MAX = 120;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null);

/** What every type tells: the record's own facts, and no version. */
export function bareOutline(record: Pick<ArtifactRecord, 'id' | 'type' | 'title'>): ArtifactOutline {
  return { id: record.id, type: record.type, title: record.title, version: '' };
}

/** A tab's headings as its type server tells them; null when it tells none, or one of them is not a heading's. */
function headingsOf(value: unknown): ArtifactOutlineHeading[] | null {
  if (!Array.isArray(value)) return null;
  const headings: ArtifactOutlineHeading[] = [];
  for (const heading of value) {
    if (!isRecord(heading) || typeof heading.id !== 'string' || !heading.id || typeof heading.text !== 'string') return null;
    const level = count(heading.level);
    const words = count(heading.words);
    const punctuation = count(heading.punctuation);
    if (level === null || level < 1 || level > 6 || words === null || punctuation === null) return null;
    headings.push({ id: heading.id, level, text: heading.text.slice(0, HEADING_TEXT_MAX), words, punctuation });
  }
  return headings;
}

/** A doc's outline from its type server's answer; the bare one when the answer is not a doc's length. */
export function docOutline(record: Pick<ArtifactRecord, 'id' | 'type' | 'title'>, answer: unknown): ArtifactOutline {
  const bare = bareOutline(record);
  if (!isRecord(answer) || !Array.isArray(answer.tabs)) return bare;
  const head = count(answer.head);
  const parts: ArtifactOutlinePart[] = [];
  let listed = 0;
  for (const tab of answer.tabs.slice(0, OUTLINE_MAX_PARTS)) {
    if (!isRecord(tab) || typeof tab.id !== 'string' || typeof tab.name !== 'string') continue;
    const rev = count(tab.rev);
    const words = count(tab.words);
    if (rev === null || words === null) continue;
    const punctuation = count(tab.punctuation);
    const told = headingsOf(tab.headings);
    const headings = told && listed + told.length <= OUTLINE_MAX_HEADINGS ? told : null;
    listed += headings?.length ?? 0;
    parts.push({ id: tab.id, name: tab.name, ...(typeof tab.subtabOf === 'string' ? { parent: tab.subtabOf } : {}), rev, words, ...(punctuation === null ? {} : { punctuation }), ...(headings ? { headings } : {}) });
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
