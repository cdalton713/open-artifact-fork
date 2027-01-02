/**
 * A doc and a workbook in the changes of somebody who does not own the artifact ({@link LinkEditor}). A local copy has
 * its person as the owner of what is in it, by the owner's id, where the site's page knows them by their own. So what
 * they made is given their name here, right before the type server puts the files in place (`TurnStore`):
 *
 * - a doc's suggestions, the tabs they deleted, and the names of the doc's people (`doc/.people.json`), which stay the
 *   site's but for their own;
 * - the edits they add to a workbook's log. An edit that had no op id gets the one a join would tell it by, so that the
 *   copy knows it again.
 *
 * What other people made keeps its author. Only its owner locks a doc: a locked one takes nothing, not even the change that
 * takes the lock off.
 *
 * It reads and writes synchronously, as part of the one step that checks the files and puts them in place.
 */

import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { whenFree, type LinkWrite, type StoreWrite } from '@openartifactsai/protocol';
import { httpError } from '../core/http.ts';
import type { LinkEditor } from '../core/link/services.ts';

const MANIFEST = 'doc/doc.json';
const PEOPLE = 'doc/.people.json';
const TABS = 'doc/tabs/';
const BIN = 'doc/tabs/.deleted/';
const EDITS = 'sheet/edits.jsonl';
/** Who added each upload of a doc: `uploads.ts` in the type server, which lets only them and the owner delete it. */
const UPLOAD_RECORDS = 'doc/.uploads.json';
const UPLOAD_ID = /^_blobs\/([0-9a-f]{32})(?:\.[a-z0-9]+)?$/;
/** The author of an agent's edits in a workbook's log. */
const AGENT = 'agent';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

const bytesAt = (root: string, path: string): Buffer | null => {
  try {
    return readFileSync(join(root, ...path.split('/')));
  } catch {
    return null;
  }
};
const recordOf = (bytes: Uint8Array | null): Json => {
  try {
    const value: unknown = bytes && JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8'));
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
};
/** As the type server writes a doc's files. */
const encoded = (value: Json): string => Buffer.from(`${JSON.stringify(value, null, 2)}\n`).toString('base64');

/** The records of `after` by id: those that are in `before` with its author, the others with this person as theirs. */
function named(before: unknown, after: Json, authorOf: (record: Json) => Json): Json {
  const known = isRecord(before) ? before : {};
  return Object.fromEntries(
    Object.entries(after).map(([id, record]) => {
      if (!isRecord(record)) return [id, record];
      const was = Object.hasOwn(known, id) && isRecord(known[id]) ? known[id] : null;
      return [id, was ? { ...record, ...Object.fromEntries(['by', 'via'].filter((key) => key in was || key in record).map((key) => [key, was[key]])) } : { ...record, ...authorOf(record) }];
    }),
  );
}

function docWrites(root: string, writes: readonly StoreWrite[], editor: LinkEditor): StoreWrite[] {
  const manifest = recordOf(bytesAt(root, MANIFEST));
  if (manifest.locked) throw httpError('locked', 'This document is locked: nobody can change it until its owner unlocks it.', { status: 423 });
  const out = writes.map((write): StoreWrite => {
    if (write.content === null) return write;
    const after = recordOf(Buffer.from(write.content, 'base64'));
    let made = after;
    if (write.path === MANIFEST) {
      if (after.locked) throw httpError('invalid_store', 'Only its owner can lock this document on the site. Take the lock off in this copy, then sync again.', { status: 422 });
      const whose = ({ by }: Json): Json => ({ by: { id: editor.id, name: editor.name, ...(isRecord(by) && by.agent === true ? { agent: true } : {}) } });
      if (isRecord(after.deleted)) made = { ...made, deleted: named(manifest.deleted, after.deleted, whose) };
      if (isRecord(after.restored)) made = { ...made, restored: named(manifest.restored, after.restored, whose) };
    } else if (write.path.startsWith(TABS) && isRecord(after.suggestions)) {
      const name = write.path.slice(write.path.lastIndexOf('/') + 1);
      // A tab that is deleted, or brought back, was in the other place.
      const known = [BIN, TABS].flatMap((dir) => Object.entries(isRecord(recordOf(bytesAt(root, dir + name)).suggestions) ? (recordOf(bytesAt(root, dir + name)).suggestions as Json) : {}));
      made = { ...after, suggestions: named(Object.fromEntries(known), after.suggestions, () => ({ by: editor.id })) };
    }
    return JSON.stringify(made) === JSON.stringify(after) ? write : { ...write, content: encoded(made) };
  });
  const people = bytesAt(root, PEOPLE);
  const names = { ...recordOf(people), [editor.id]: editor.name };
  const sent = out.find((write) => write.path === PEOPLE);
  if (sent) sent.content = encoded(names);
  else if (recordOf(people)[editor.id] !== editor.name) out.push({ path: PEOPLE, if_match: people && sha256(people), content: encoded(names) });
  return out;
}

/** The edits a log adds to the one that is there, with this person as the author of those that no agent made. */
function sheetLog(now: Buffer, log: Buffer, editor: LinkEditor): Buffer | null {
  // Not one that goes on from it: the type server says so.
  if (log.length <= now.length || now.compare(log, 0, now.length) !== 0) return null;
  let changed = false;
  const added = log.subarray(now.length).toString('utf8').split('\n').map((line) => {
    let edit: unknown;
    try {
      edit = JSON.parse(line);
    } catch {
      return line;
    }
    if (!isRecord(edit) || typeof edit.by !== 'string' || edit.by === AGENT || edit.by === editor.id) return line;
    changed = true;
    // `identityOf` in the type server's `merge-log.ts`.
    const opId = typeof edit.opId === 'string' ? edit.opId : `sync_${sha256(JSON.stringify([edit.v, edit.ops, edit.by, edit.at])).slice(0, 32)}`;
    return JSON.stringify({ ...edit, opId, by: editor.id });
  });
  return changed ? Buffer.concat([now, Buffer.from(added.join('\n'))]) : null;
}

/** The files of a doc or a workbook as they are to be put in place; throws for a change only the owner makes. */
export function storeWritesOf(root: string, writes: readonly LinkWrite[], editor: LinkEditor): StoreWrite[] {
  const stored = writes.map(({ path, if_match, content }): StoreWrite => ({ path, if_match: if_match ?? null, content }));
  if (!stored.length) return stored;
  if (editor.type === 'docs') return docWrites(root, stored, editor);
  return stored.map((write) => {
    if (write.path !== EDITS || write.content === null) return write;
    const log = sheetLog(bytesAt(root, EDITS) ?? Buffer.alloc(0), Buffer.from(write.content, 'base64'), editor);
    return log ? { ...write, content: log.toString('base64') } : write;
  });
}

/** Whether this person may delete an upload: in a doc, one they added themself. */
export function mayDeleteUpload(root: string, path: string, editor: LinkEditor): boolean {
  if (editor.type !== 'docs') return true;
  const record = recordOf(bytesAt(root, UPLOAD_RECORDS))[UPLOAD_ID.exec(path)?.[1] ?? ''];
  return isRecord(record) && record.by === editor.id;
}

/** Remembers who added the uploads a doc got (`paths`), as it does those of its pages. */
export function noteUploads(root: string, paths: readonly string[], editor: LinkEditor): void {
  if (editor.type !== 'docs') return;
  const records = recordOf(bytesAt(root, UPLOAD_RECORDS));
  const added = paths.flatMap((path) => UPLOAD_ID.exec(path)?.[1] ?? []).filter((id) => !Object.hasOwn(records, id));
  if (!added.length) return;
  for (const id of added) records[id] = { by: editor.id, at: new Date().toISOString() };
  const file = join(root, ...UPLOAD_RECORDS.split('/'));
  const aside = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(aside, `${JSON.stringify(records, null, 2)}\n`);
    whenFree(() => renameSync(aside, file));
  } catch {
    rmSync(aside, { force: true });
    // Not known who added it: only the owner can delete it then.
  }
}
