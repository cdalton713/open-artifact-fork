import { elementIdOfPath, type DocumentMap, type DocumentValue } from '../codec.ts';
import { canonicalValuesEqual } from '../json.ts';
import type { Board } from '../schema.ts';
import { joinedBranches, textBranches, textChangeSize, type TextBranch } from '../text/offline-merge.ts';
import { documentSha256 } from './doc-hash.ts';
import type { LiveStore } from './engine.ts';
import { RecoveryWindow, type BoardConnection } from './room-link.ts';
import type { SyncTimers, SyncTransport } from './transport.ts';

const QUIET = 15000;
const CHECK = 3000;
const LIMIT = 10;
const editable = (doc: DocumentValue) => doc.type === 'note' || doc.type === 'text' || doc.type === 'shape';
const words = (doc: DocumentValue) => String(doc.text ?? '');

interface PendingText {
  base: string;
  versions: TextBranch[];
  visible: string;
  since: Map<string, number>;
  edited: number;
}

function sameText(doc: DocumentValue, state: PendingText): boolean {
  return words(doc) === state.base && editable(doc) && canonicalValuesEqual(textBranches(doc), state.versions);
}

/** Identify which version the open text field continued editing after a remote merge. */
function basedOn(next: string, visible: string, saved: string, original: string): boolean {
  if (visible === original) return visible !== saved;
  return textChangeSize(next, original) < textChangeSize(next, visible);
}

/** The board displays joined words, but an unrelated edit must retain the individual records. */
export function textRecovery(clock: SyncTimers, link?: BoardConnection, key = 'late_' + Math.random().toString(36).slice(2, 10)) {
  const waiting = new Map<string, PendingText>();
  const newNotes = new Set<string>();
  const writing = new Set<string>();
  const line = new RecoveryWindow(link, () => clock.now(), () => {
    newNotes.clear();
    writing.clear();
  });

  const remember = (path: string, doc: DocumentValue, versions: TextBranch[], visible: string, local = false): void => {
    const old = waiting.get(path);
    const base = words(doc);
    const since = new Map<string, number>();
    const previous = new Map(old?.versions);
    for (const [name, texts] of versions) {
      const keep = canonicalValuesEqual(previous.get(name), texts);
      since.set(name, (keep ? old?.since.get(name) : undefined) ?? clock.now());
    }
    const changed = local || (old && old.base !== base && !line.offline());
    waiting.set(path, { base, versions, visible, since, edited: changed ? clock.now() : old?.edited ?? -Infinity });
  };

  function read(docs: DocumentMap): void {
    for (const [path, doc] of docs) {
      if (!editable(doc) || elementIdOfPath(path) === undefined) continue;
      const versions = textBranches(doc);
      if (versions.length) remember(path, doc, versions, joinedBranches(words(doc), versions));
      else waiting.delete(path);
    }
    for (const path of waiting.keys()) {
      const doc = docs.get(path);
      if (!doc || !editable(doc)) waiting.delete(path);
    }
  }

  function save(records: Map<string, DocumentValue>, before?: DocumentMap) {
    const offline = line.offline();
    for (const path of offline ? records.keys() : waiting.keys()) {
      const next = records.get(path);
      if (!next || !editable(next) || elementIdOfPath(path) === undefined) {
        waiting.delete(path);
        continue;
      }
      const old = before?.get(path);
      if (!old) {
        newNotes.add(path);
        continue;
      }
      if (!editable(old)) continue;
      const current = waiting.get(path);
      const base = current?.base ?? words(old);
      const visible = current?.visible ?? base;
      const versions = current?.versions ?? [];
      const text = words(next);
      if (text === visible) {
        if (current) {
          const kept = { ...next, text: base, ...Object.fromEntries(versions) };
          records.set(path, canonicalValuesEqual(old, kept) ? old : kept);
        }
        continue;
      }
      const own = versions.find(([name]) => name === key)?.[1];
      const joined = joinedBranches(base, versions);
      const fromOwn = own && (own.includes(text, 1) || basedOn(text, visible, joined, own[0]!));
      const fromBase = !fromOwn && text !== base && basedOn(text, visible, joined, base);
      const branches = new Map(versions);
      let storeText = text;
      if ((offline || fromOwn) && !newNotes.has(path)) {
        const history = own && (fromOwn || writing.has(path)) ? own.slice(1)
          : fromBase ? [base] : [base, visible, ...versions.map(([, version]) => version[0]!)];
        branches.set(key, [text, ...new Set(history)]);
        storeText = base;
        writing.add(path);
      } else if (fromBase) branches.delete(key);
      else branches.clear();
      if (branches.size === 0) {
        waiting.delete(path);
        continue;
      }
      const record = { ...next, text: storeText, ...Object.fromEntries(branches) };
      records.set(path, record);
      remember(path, record, textBranches(record), text, true);
    }
    return records;
  }

  /** Only one still-active writer should compact a record. Others wait for the text to settle. */
  function ready(path: string): ((doc: DocumentValue) => DocumentValue | undefined) | undefined {
    const state = waiting.get(path);
    if (!state || line.offline()) return;
    const now = clock.now();
    const settled = (name: string) => now - (state.since.get(name) ?? now) >= QUIET;
    const first = state.versions.find(([name]) => !settled(name));
    if (first && first[0] !== key) return;
    const known = state.versions.find(([name]) => name === key)?.[1].slice(1) ?? [];
    if (!known.includes(state.base) && now - state.edited < CHECK) return;
    const batch = state.versions.filter(([name, [text]]) => name === key || known.includes(text!) || settled(name));
    const patch: DocumentValue = { text: joinedBranches(state.base, batch) };
    for (const [name] of batch) patch[name] = null;
    return doc => {
      const current = waiting.get(path);
      if (!current || line.offline() || !sameText(doc, state) || !sameText(doc, current)) return;
      return patch;
    };
  }
  return { line, read, save, ready, waiting };
}

export type TextRecovery = ReturnType<typeof textRecovery>;

/** Retry independent records separately so a conflict on one note never delays all the others. */
export function watchPendingText(store: LiveStore<Board>, db: SyncTransport, text: TextRecovery, clock: SyncTimers) {
  const retries = new Map<string, { count: number; at: number }>();
  const active = new Set<string>();
  let timer: unknown;
  let stopped = false;
  let refreshing = false;
  let load = store.getSnapshot().loadState;
  if (load === 'cached') text.line.cached();

  function schedule(): void {
    if (stopped || !store.canEdit() || timer !== undefined || !text.waiting.size) return;
    timer = clock.setTimeout(check, CHECK);
  }

  async function merge(path: string, prepare: (doc: DocumentValue) => DocumentValue | undefined) {
    active.add(path);
    try {
      const record = await db.get(path);
      if (!record || stopped || !store.canEdit() || store.getSnapshot().pending > 0) return;
      const patch = prepare(record);
      if (!patch) return;
      retries.set(path, { count: (retries.get(path)?.count ?? 0) + 1, at: clock.now() });
      await store.writeNow([{ op: 'update', path, patch, ifMatch: documentSha256(record) }]);
    } catch {
      // A version changed or the store went away. Check the current versions on the next pass.
    } finally {
      active.delete(path);
    }
  }

  async function confirmFresh(): Promise<void> {
    refreshing = true;
    try {
      await db.list('elements');
      const status = store.getSnapshot();
      if (!stopped && status.loadState === 'live') text.line.snapshot(status.pending > 0);
    } catch {
      // Keep the separate versions until the first successful read.
    } finally {
      refreshing = false;
    }
  }

  function check(): void {
    timer = undefined;
    if (stopped || !store.canEdit()) return;
    schedule();
    const status = store.getSnapshot();
    if (status.loadState !== 'live' || status.pending > 0) return;
    if (text.line.needsSnapshot()) {
      if (!refreshing) void confirmFresh();
      return;
    }
    const refused = new Set(store.refusedPaths());
    for (const path of text.waiting.keys()) {
      if (active.size >= LIMIT) break;
      if (refused.has(path) || active.has(path)) continue;
      const last = retries.get(path);
      if (last && (last.count >= LIMIT || clock.now() - last.at < QUIET)) continue;
      const prepare = text.ready(path);
      if (prepare) void merge(path, prepare);
    }
  }

  const stop = store.subscribe(change => {
    const { loadState, pending } = store.getSnapshot();
    if (loadState === 'cached' || loadState === 'failed') text.line.cached();
    if (loadState === 'live' && (load !== loadState || change.remote)) text.line.snapshot(pending > 0);
    if (loadState === 'live' && !pending && !refreshing && text.line.needsSnapshot()) void confirmFresh();
    load = loadState;
    for (const path of retries.keys()) if (!text.waiting.has(path)) retries.delete(path);
    schedule();
  });
  schedule();
  return () => {
    stopped = true;
    clock.clearTimeout(timer);
    stop();
    text.line.dispose();
  };
}
