/**
 * How an artifact's media files were made (`MediaProvenance`): one record per stored file, by its reference, in the
 * artifact's `_blobs/media-provenance.json` (`MEDIA_PROVENANCE_FILE`). Written by the daemon for every file a media
 * call stores (the agent's, a page's or an editor's call) and for a file the agent stored with `upload`'s
 * `provenance`; read back by a page's or an editor's `media.provenance(ref)`.
 *
 * The file sits inside `_blobs/` so it travels with the folder (a copy, an export, a share) while no type reads it as
 * one of its files, no upload list counts it and no change of it reloads a page. It holds the request's replayable
 * parts and the source's name, never a key (`mediaProvenanceOf` takes key-looking strings out, and the caller takes the
 * source's own key out of every record it writes).
 */

import { join } from 'node:path';
import {
  MEDIA_PROVENANCE_FILE,
  MEDIA_PROVENANCE_MAX_RECORDS,
  mediaProvenanceOf,
  type MediaProvenance,
  type MediaProvenanceFile,
} from '@openartifactsai/protocol';
import { readJson, writeJson } from '../paths.ts';

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** The file of an artifact folder. */
export const provenanceFile = (root: string): string => join(root, ...MEDIA_PROVENANCE_FILE.split('/'));

/** The records of an artifact folder (a missing or broken file reads as none; a broken record is left out). */
export function readProvenance(root: string): MediaProvenanceFile {
  const raw = readJson<unknown>(provenanceFile(root), null);
  const files: Record<string, MediaProvenance> = {};
  if (isRecord(raw) && isRecord(raw.files)) {
    for (const [ref, value] of Object.entries(raw.files)) {
      if (!isRecord(value)) continue;
      const by = value.by === 'agent' || value.by === 'page' || value.by === 'editor' ? value.by : 'agent';
      const at = typeof value.at === 'string' ? value.at : '';
      const record = mediaProvenanceOf(value, by, at);
      if (!('problem' in record)) files[ref] = record;
    }
  }
  return { v: 1, files };
}

/** The record of one stored file, or null. */
export function provenanceOf(root: string, ref: string): MediaProvenance | null {
  return readProvenance(root).files[ref] ?? null;
}

/**
 * Keeps the record of a stored file (replacing one kept for the same reference: the same bytes made again). `scrub`
 * takes the source's own key out, if any text of the record holds it.
 */
export function recordProvenance(root: string, ref: string, record: MediaProvenance, scrub?: (text: string) => string): void {
  const file = readProvenance(root);
  const clean = scrub ? (JSON.parse(scrub(JSON.stringify(record))) as MediaProvenance) : record;
  delete file.files[ref];
  file.files[ref] = clean;
  const refs = Object.keys(file.files);
  for (const old of refs.slice(0, Math.max(0, refs.length - MEDIA_PROVENANCE_MAX_RECORDS))) delete file.files[old];
  writeJson(provenanceFile(root), file);
}
