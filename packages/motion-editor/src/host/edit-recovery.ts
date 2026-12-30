/** A short-lived copy of unsaved hand edits. Each version owns its own record paths. */
import {
  CLIP_MUSIC_MODULE, FILM_SCHEMA_VERSION, MODULES_COLLECTION, VERSION_EDITS_COLLECTION, decodeFilm, isPageOnlyRecord, isPlainObject, parseJsonRecord,
  readFilmVersions, splitVersionDocId, versionFilmDocuments, withoutAbout,
} from '@openartifactsai/motion-core';
import type { DocumentValue, LiveStore } from '@openartifactsai/live-store';
import type { FilmDocuments } from './live-film.ts';

const MAX_HISTORY = 64;
const LIMIT = 1_048_576;
const MAX_AGE = 10_000;
type Text = string | null;
type Updates = ReadonlyMap<string, DocumentValue | null>;
export interface PendingRecord {
  path: string;
  previous: Text[];
  text: Text;
}

function handRecord(path: string): { version: string | null; name: string } | null {
  const slash = path.indexOf('/');
  const collection = path.slice(0, slash);
  const key = path.slice(slash + 1);
  const ref = collection === MODULES_COLLECTION ? { version: null, name: key }
    : collection === VERSION_EDITS_COLLECTION ? splitVersionDocId(key) : null;
  return ref && ref.name !== CLIP_MUSIC_MODULE && isPageOnlyRecord(ref.name) ? ref : null;
}

function current(docs: FilmDocuments, path: string): Text | undefined {
  const value = docs.get(path);
  if (!value) return null;
  return typeof value.text === 'string' && value.kind === 'json' ? withoutAbout(value.text) : undefined;
}

function plain(text: Text): Text {
  return text === null ? null : withoutAbout(text);
}

function history(older: Text[], prior: Text, next: Text): Text[] {
  const all = [...new Set([...older, prior])].filter((item) => item !== next);
  return all.length > MAX_HISTORY ? [all[0]!, ...all.slice(1 - MAX_HISTORY)] : all;
}

/** A mixed write also changes code or assets. Never restore just its hand edits. */
export function trackRecords(pending: Map<string, PendingRecord>, before: FilmDocuments, changes: Updates): void {
  const onlyRecords = Array.from(changes.keys()).every((key) => handRecord(key) !== null);
  for (const [path, value] of changes) {
    const old = pending.get(path);
    const was = current(before, path);
    if (!onlyRecords || was === undefined || (value && (value.kind !== 'json' || typeof value.text !== 'string'))) {
      pending.delete(path);
      continue;
    }
    const text = typeof value?.text === 'string' ? value.text : null;
    if (was === plain(text)) continue;
    const prior = old && plain(old.text) === was ? old.previous : [];
    pending.set(path, { path, previous: history(prior, was, plain(text)), text });
  }
}

const storedText = (value: unknown): value is Text => value === null || (typeof value === 'string' && value.length <= LIMIT);

/** A document replaced elsewhere, a deleted version or an old browser session must win over the saved copy. */
export function recoverRecords(raw: string | null, docs: FilmDocuments, now: number): Map<string, DocumentValue | null> {
  const edits = new Map<string, DocumentValue | null>();
  const saved = parseJsonRecord(raw, LIMIT);
  if (!saved || !Array.isArray(saved.records) || typeof saved.time !== 'number' || saved.time > now || now - saved.time > MAX_AGE) return edits;
  const versions = new Set(readFilmVersions(docs).records.map(({ id }) => id));
  const growing = new Set<string | null>();
  for (const row of saved.records) {
    if (!isPlainObject(row) || typeof row.path !== 'string' || !storedText(row.text) || !Array.isArray(row.previous)) continue;
    const target = handRecord(row.path);
    if (!target || row.previous.length > MAX_HISTORY || (target.version && !versions.has(target.version))) continue;
    const present = current(docs, row.path);
    if (present === undefined || present === plain(row.text) || !row.previous.includes(present)) continue;
    if (row.text !== null && parseJsonRecord(row.text, LIMIT)?.v !== FILM_SCHEMA_VERSION) continue;
    if (row.text !== null && present === null) growing.add(target.version);
    const next: DocumentValue = { ...docs.get(row.path), kind: 'json', text: row.text };
    if (target.version) next.of = target.version;
    edits.set(row.path, row.text === null ? null : next);
  }
  // Other modules may have filled the film since the edit. Check each affected version independently.
  if (growing.size) {
    const next = new Map(docs);
    for (const [path, data] of edits) {
      if (data) next.set(path, data);
      else next.delete(path);
    }
    const manifest = readFilmVersions(next);
    for (const version of growing) {
      if (decodeFilm(versionFilmDocuments(next, version, manifest)).cut) {
        for (const path of edits.keys()) if (handRecord(path)?.version === version) edits.delete(path);
      }
    }
  }
  return edits;
}

interface Journal {
  save(): void;
  commit(updates: Updates, apply: () => boolean): boolean;
  dispose(): void;
}

/** The live store caches confirmed data. Keep the small unsent delta separately until confirmation. */
export function followEditRecords(
  live: Pick<LiveStore<FilmDocuments>, 'getSnapshot' | 'subscribe'>,
  restore: (edits: Updates) => boolean,
  key: string,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
): Journal {
  const pending = new Map<string, PendingRecord>();
  let stop: (() => void) | undefined;
  let writing = false;
  let disposed = false;
  let saved: string | null = null;
  try {
    saved = storage.getItem(key);
  } catch {
    // Browser storage can be unavailable in an embedded editor.
  }
  let waiting = saved !== null;
  const save = (): void => {
    if (waiting || disposed) return;
    try {
      if (storage.getItem(key) !== saved) return;
      const raw = pending.size ? JSON.stringify({ time: Date.now(), records: [...pending.values()] }) : null;
      if (raw === null || raw.length > LIMIT) {
        storage.removeItem(key);
        saved = null;
      } else {
        storage.setItem(key, raw);
        saved = raw;
      }
    } catch {
      // Saving through the live connection remains available.
    }
  };
  const sync = (): void => {
    if (disposed || writing) return;
    const { status, loadState, value } = live.getSnapshot();
    if (waiting && loadState === 'live') {
      waiting = false;
      const edits = status === 'ready' ? recoverRecords(saved, value, Date.now()) : new Map();
      if (edits.size && restore(edits)) return;
      save();
    }
    const count = pending.size;
    for (const [path, edit] of pending) {
      if (status === 'ready' || current(value, path) !== plain(edit.text)) pending.delete(path);
    }
    if (count !== pending.size) save();
    if (!pending.size && !waiting) {
      stop?.();
      stop = undefined;
    }
  };
  const listen = (): void => { stop ??= live.subscribe(sync); };
  if (waiting) {
    listen();
    queueMicrotask(sync);
  }
  return {
    save,
    commit(updates, apply) {
      const before = live.getSnapshot().value;
      writing = true;
      try {
        if (!apply()) return false;
        waiting = false;
        trackRecords(pending, before, updates);
        if (pending.size) listen();
        save();
        return true;
      } finally {
        writing = false;
        sync();
      }
    },
    dispose() {
      disposed = true;
      stop?.();
      stop = undefined;
    },
  };
}
