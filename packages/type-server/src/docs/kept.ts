/**
 * What a doc keeps beside its tabs so that nothing it showed is lost, and what it clears out by itself:
 *
 *   doc/history/<tab>/<rev>.json    a version. Its drawings are named by content, not held in it
 *   doc/history/.drawings/<sha>.json  one publication of a drawing, however many versions show it
 *   doc/history/.unused/<id>.json   a drawing taken out of the manifest, as nothing showed it any more
 *   doc/history/.tidy.json          when the doc was cleared out, and since when each drawing is unused
 *
 * All of it belongs to this copy alone (`isOwnFile`): a sync never compares or sends it.
 */
import { createHash } from 'node:crypto';
import type { DocVisual } from './visuals.ts';

export const DRAWINGS_DIR = '.drawings';
export const UNUSED_DIR = '.unused';
export const TIDY_FILE = '.tidy.json';

/** How often a doc is cleared out. */
export const TIDY_EVERY_MS = 24 * 60 * 60_000;
/** How long nothing shows a drawing before it leaves the manifest: an undo or the other side's change may bring it back. */
export const UNUSED_MS = 7 * TIDY_EVERY_MS;
/** How often drawings no version names any more are looked for. */
export const SWEEP_EVERY_MS = 30 * TIDY_EVERY_MS;
/** How long one call goes over old versions; the next one goes on. The doc is locked meanwhile. */
export const TIDY_BUDGET_MS = 1_000;

export interface TidyNote {
  /** The last one that came to its end. */
  at?: string;
  swept?: string;
  /** The versions from before drawings were kept once are all done. */
  versions?: true;
  /** Drawing → since when nothing shows it. */
  unused?: Record<string, string>;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const HASH = /^[0-9a-f]{64}$/;

/** A version's drawings, with the contents parted from it: file name → text. */
export function partDrawings(version: Json): { version: Json; contents: Map<string, string> } {
  const contents = new Map<string, string>();
  if (!isRecord(version.drawings)) return { version, contents };
  const drawings = Object.fromEntries(
    Object.entries(version.drawings).map(([id, drawing]) => {
      if (!isRecord(drawing) || typeof drawing.code !== 'string') return [id, drawing];
      const { code, visual, ...rest } = drawing;
      const text = JSON.stringify({ code, ...(visual === undefined ? {} : { visual }) });
      const kept = createHash('sha256').update(text).digest('hex');
      contents.set(kept, text);
      return [id, { ...rest, kept }];
    }),
  );
  return { version: { ...version, drawings }, contents };
}

/** A version as it was before {@link partDrawings}. `read` gives a content's text, null when it is not there. */
export function joinDrawings(version: unknown, read: (kept: string) => string | null): unknown {
  if (!isRecord(version) || !isRecord(version.drawings)) return version;
  const drawings = Object.entries(version.drawings).map(([id, drawing]) => {
    if (!isRecord(drawing) || typeof drawing.kept !== 'string' || !HASH.test(drawing.kept)) return [id, drawing];
    const { kept, ...rest } = drawing;
    const text = read(kept as string);
    return [id, text === null ? rest : { ...(JSON.parse(text) as Json), ...rest }];
  });
  return { ...version, drawings: Object.fromEntries(drawings) };
}

/** The contents a version's file names. */
export const keptIn = (text: string): string[] => [...text.matchAll(/"kept":"([0-9a-f]{64})"/g)].map(([, hash]) => hash!);

/** The drawings that have been unused for long enough, and since when the others are. */
export function unusedDrawings(visuals: Record<string, DocVisual>, used: ReadonlySet<string>, before: Record<string, string>, now: Date): { gone: string[]; unused: Record<string, string> } {
  const gone: string[] = [];
  const unused: Record<string, string> = {};
  for (const id of Object.keys(visuals)) {
    if (used.has(id)) continue;
    const since = Object.hasOwn(before, id) && !Number.isNaN(Date.parse(before[id]!)) ? before[id]! : now.toISOString();
    if (now.getTime() - Date.parse(since) >= UNUSED_MS) gone.push(id);
    else unused[id] = since;
  }
  return { gone, unused };
}
