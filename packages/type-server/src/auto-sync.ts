/**
 * Automatic sync of an installed design system: a person's setting, per
 * artifact and installed system, off unless someone turns it on in the Theme
 * tab. While it is on, the server brings the copy up to date (`ds-sync.ts`)
 * when a page of the artifact opens, and once the system stops changing while
 * one is open. An artifact nobody has open is left alone.
 *
 * It syncs as the person who turned it on: on a site their access to both the
 * artifact and the system is looked up again each time, and once more when the
 * system's files have been read, before any is written. It pauses, and never
 * writes, when that is gone, when someone changed the copy by hand, or when
 * the changed files name files the copy does not have. A pause is not kept: it
 * is worked out again each time, so it ends when its cause does.
 *
 * The setting is in `_agent/design-systems.json`, not in the artifact's index:
 * pages, a site's agents and a linked computer cannot write there, so nobody
 * can sync with another person's access by writing their name, and a duplicate
 * or an export of the artifact starts with it off.
 */

import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { isRefusal, steadily } from '@openartifactsai/protocol';
import { WorkspaceDirectory } from '@openartifactsai/protocol/workspace-files';
import { SYSTEM_RECORD_INDEX, copyHashes, readRecords, recordArtifactId, syncSystems, type FoundSource, type SourceFiles, type SyncResult, type SystemRecord } from './ds-sync.ts';
import { writeAtomic } from './store.ts';
import type { TypeName } from './types.ts';

const SETTINGS_FILE = '_agent/design-systems.json';
/** A changed stylesheet or script larger than this is not read for the files it names. */
const MAX_SCAN_BYTES = 8 * 1024 * 1024;
const MAX_NAMED_FILES = 500;
const SCANNED = /\.(?:css|[cm]?jsx?|tsx?)$/i;

/** Who a sync acts for, as the server's host names people (on this computer, its owner). */
export interface AutoSyncPerson {
  kind: string;
  id: string;
}

/** Automatic sync, on, for one installed system. */
export interface AutoSyncSetting {
  /** The system it was turned on for: a record that names another one is not synced by it. */
  source: string;
  by: AutoSyncPerson;
  /** Their name, for what people read. */
  name: string;
  /** The copy as the last sync left it (path below the copy → SHA-256): a file that differs was changed by hand. */
  files: Record<string, string>;
}

/**
 * Why an automatic sync does not run: `edited` (the copy was changed by hand), `files` (the update names files this
 * copy lacks), `access` (who turned it on can no longer edit the artifact or open the system), `site` (the artifact is
 * published to a site, which does the syncing).
 */
export type AutoSyncPause = 'edited' | 'files' | 'access' | 'site';

/** The system a setting is for, as found for who turned it on; or why it is not synced. */
export type AutoSyncSource = { found: FoundSource } | { pause: AutoSyncPause };

/** What tells one system from another in a record. */
export const sourceKey = (record: SystemRecord): string => recordArtifactId(record.artifact) ?? record.artifact;

/** The settings that are on, by namespace. `strict` throws when the file refuses to be read, for who writes it again. */
export function readAutoSync(root: string, strict = false): Map<string, AutoSyncSetting> {
  const out = new Map<string, AutoSyncSetting>();
  let kept: unknown;
  try {
    kept = JSON.parse(readFileSync(new WorkspaceDirectory(root).resolve(SETTINGS_FILE), 'utf8'));
  } catch (error) {
    if (strict && isRefusal(error)) throw error;
    return out;
  }
  const systems = (kept as { autoSync?: unknown } | null)?.autoSync;
  if (!systems || typeof systems !== 'object') return out;
  for (const [namespace, raw] of Object.entries(systems)) {
    const s = raw as Partial<AutoSyncSetting> | null;
    if (typeof s?.source !== 'string' || !s.source || typeof s.by?.kind !== 'string' || typeof s.by.id !== 'string') continue;
    out.set(namespace, { source: s.source, by: { kind: s.by.kind, id: s.by.id }, name: typeof s.name === 'string' ? s.name : '', files: s.files && typeof s.files === 'object' ? s.files : {} });
  }
  return out;
}

/** Turns one system's setting on (or writes what changed in it), or off with `null`. */
export async function writeAutoSync(root: string, namespace: string, setting: AutoSyncSetting | null): Promise<void> {
  const all = await steadily(() => readAutoSync(root, true));
  if (setting) all.set(namespace, setting);
  else if (!all.delete(namespace)) return;
  const file = new WorkspaceDirectory(root).resolve(SETTINGS_FILE, false);
  await steadily(() => writeAtomic(file, `${JSON.stringify({ v: 1, autoSync: Object.fromEntries(all) }, null, 2)}\n`));
}

/** The installed systems with automatic sync on: a setting made for another system under the same folder does not count. `strict`: as in {@link readAutoSync}. */
export function autoSynced(root: string, type: TypeName, strict = false): Array<{ record: SystemRecord; setting: AutoSyncSetting }> {
  const indexFile = SYSTEM_RECORD_INDEX[type];
  if (!indexFile) return [];
  const settings = readAutoSync(root, strict);
  if (settings.size === 0) return [];
  const out = new Map<string, { record: SystemRecord; setting: AutoSyncSetting }>();
  for (const record of readRecords(join(root, 'project'), indexFile, strict)) {
    const setting = settings.get(record.namespace);
    if (setting && setting.source === sourceKey(record)) out.set(record.namespace, { record, setting });
  }
  return [...out.values()];
}

/** The files a stylesheet or script at `rel` names, as paths below the system's `project/` (taken from its folder, and from the top: a script's are the page's). */
function namedFiles(text: string, rel: string): Set<string> {
  const out = new Set<string>();
  for (const match of text.matchAll(/url\(\s*([^'")\s]+)\s*\)|"([^"\n\\]{1,300})"|'([^'\n\\]{1,300})'|`([^`\n\\$]{1,300})`/g)) {
    const named = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? '').trim().replace(/[?#].*$/, '');
    if (!/\.[a-z0-9]{1,8}$/i.test(named) || /\.(?:md|txt)$/i.test(named) || /^[a-z][a-z0-9+.-]*:|^\/|\s/i.test(named)) continue;
    for (const from of new Set([posix.dirname(rel), '.'])) {
      const path = posix.normalize(posix.join(from, named));
      if (!path.startsWith('../')) out.add(path);
    }
  }
  return out;
}

/** How a copy stands, for an automatic sync. */
interface AutoPlan {
  /** The system's bytes of the files that differ (path → SHA-256); empty: the copy is up to date. */
  due: Map<string, string>;
  pause?: AutoSyncPause;
  /** The copy now, of the files the system has. */
  files: Record<string, string>;
}

/** What an automatic sync would do to the copy, given how the last one left it. */
function plan(root: string, namespace: string, found: FoundSource, left: Readonly<Record<string, string>>): Promise<AutoPlan> {
  return steadily(() => planNow(root, namespace, found, left));
}

async function planNow(root: string, namespace: string, found: FoundSource, left: Readonly<Record<string, string>>): Promise<AutoPlan> {
  const project = join(root, 'project');
  const mine = copyHashes(project, namespace);
  const theirs = await found.files.hashes([...mine.keys()]);
  const due = new Map<string, string>();
  const files: Record<string, string> = {};
  let edited = false;
  for (const [rel, hash] of mine) {
    const source = theirs.get(rel);
    // A file only the copy has is never written, so it is nobody's conflict.
    if (source === undefined) continue;
    files[rel] = hash;
    if (source === hash) continue;
    due.set(rel, source);
    if (!Object.hasOwn(left, rel) || left[rel] !== hash) edited = true;
  }
  if (edited) return { due, files, pause: 'edited' };
  // Files the update starts to name. What the copy's own files already named was left out when it was installed.
  const named = new Set<string>();
  for (const rel of due.keys()) {
    if (!SCANNED.test(rel)) continue;
    const next = await found.files.read(rel);
    if (!next || next.byteLength > MAX_SCAN_BYTES) continue;
    const before = namedFiles(readFileSync(join(project, 'ds', namespace, ...rel.split('/')), 'utf8'), rel);
    for (const path of namedFiles(new TextDecoder().decode(next), rel)) if (!before.has(path) && !mine.has(path) && named.size < MAX_NAMED_FILES) named.add(path);
  }
  if (named.size && (await found.files.hashes([...named])).size) return { due, files, pause: 'files' };
  return { due, files };
}

/** Why the automatic sync of `record` is paused now, if it is. */
export async function autoSyncPause(root: string, record: SystemRecord, setting: AutoSyncSetting, source: AutoSyncSource): Promise<AutoSyncPause | undefined> {
  return 'pause' in source ? source.pause : (await plan(root, record.namespace, source.found, setting.files)).pause;
}

/** `files` as they read now: what is taken from the result later is what was there at this moment. */
async function readNow(files: SourceFiles, paths: Iterable<string>): Promise<SourceFiles> {
  const read = new Map<string, Uint8Array>();
  for (const path of paths) {
    const bytes = await steadily(() => files.read(path));
    if (bytes) read.set(path, bytes);
  }
  return { hashes: (wanted) => files.hashes(wanted), read: async (path) => read.get(path) ?? null };
}

/**
 * Brings the copy of `record` up to date for `setting`, unless paused, and keeps in the setting how the copy stands.
 * `settled` is asked before copying, with what the copied files would be: false leaves it for later. `stillAllowed` is
 * asked after the system's files are read and before any is written: whether whoever this runs for may still copy them.
 * False copies nothing. Resolves to what was copied, or null for nothing.
 */
export async function runAutoSync(root: string, type: TypeName, record: SystemRecord, setting: AutoSyncSetting, found: FoundSource, stillAllowed: () => Promise<boolean>, settled?: (due: string) => boolean): Promise<SyncResult[] | null> {
  const { namespace } = record;
  const { due, pause, files } = await plan(root, namespace, found, setting.files);
  if (pause) return null;
  if (due.size === 0) {
    // Also a copy someone synced or installed again: that is how it stands from here on.
    if (!sameFiles(files, setting.files)) await writeAutoSync(root, namespace, { ...setting, files });
    return null;
  }
  if (settled && !settled([...due].map(([rel, hash]) => `${rel}\n${hash}`).sort().join('\n'))) return null;
  // Read, then ask: the access was looked up before the reading, and what was written after it was lost is not theirs.
  const asRead = await readNow(found.files, due.keys());
  if (!(await stillAllowed())) return null;
  const results = await syncSystems(root, type, { namespace, resolve: async () => ({ ...found, files: asRead }), onlyOver: setting.files });
  await keepAutoSync(root, type, namespace, setting, found, results);
  return results;
}

/** After a sync (`results`): keeps in the setting how it left the copy (and the system's address, which a sync may have put in the record). */
export async function keepAutoSync(root: string, type: TypeName, namespace: string, setting: AutoSyncSetting, found: FoundSource, results: readonly SyncResult[]): Promise<void> {
  const project = join(root, 'project');
  const copied = new Set(results.flatMap((r) => (r.namespace === namespace ? r.copied : [])));
  const record = (await steadily(() => readRecords(project, SYSTEM_RECORD_INDEX[type]!, true))).find((r) => r.namespace === namespace);
  const mine = await steadily(() => copyHashes(project, namespace));
  const theirs = await steadily(() => found.files.hashes([...mine.keys()]));
  // A file copied just now may differ from the system's again already. One not copied although it differs was changed
  // by someone while this ran: what is kept of it is what was there before.
  const files: Record<string, string> = {};
  for (const [rel, hash] of mine) {
    const source = theirs.get(rel);
    if (source === undefined) continue;
    if (source === hash || copied.has(rel)) files[rel] = hash;
    else if (Object.hasOwn(setting.files, rel)) files[rel] = setting.files[rel]!;
  }
  await writeAutoSync(root, namespace, { ...setting, ...(record ? { source: sourceKey(record) } : {}), files });
}

/**
 * Turns automatic sync on for `record`: the copy as it is now is what the first sync brings up to date, whoever
 * changed it before (as Sync does). Resolves to what was copied, or null for nothing.
 */
export async function turnOnAutoSync(root: string, type: TypeName, record: SystemRecord, by: AutoSyncPerson, name: string, found: FoundSource, stillAllowed: () => Promise<boolean>): Promise<SyncResult[] | null> {
  const { files } = await plan(root, record.namespace, found, {});
  const setting: AutoSyncSetting = { source: sourceKey(record), by, name, files };
  await writeAutoSync(root, record.namespace, setting);
  return runAutoSync(root, type, record, setting, found, stillAllowed);
}

function sameFiles(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}
