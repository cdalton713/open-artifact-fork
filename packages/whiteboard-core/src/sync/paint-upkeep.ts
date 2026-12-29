import { drawingEdits, elementPath, type DocumentMap, type DocumentValue, type OrderCarry } from '../codec.ts';
import { persistedElementByDerived } from '../derived.ts';
import { canonicalValuesEqual } from '../json.ts';
import {
  PAINT_COLLECTION, STRAY_PAINT_TTL_MS, namedPaintKeys, namedPaintPaths, paintPath, paintPlaceOfPath,
  strayPaintUpkeep, typeHasPaint, type PaintReferences,
} from '../paint-docs.ts';
import type { Board, BoardElement } from '../schema.ts';
import { documentSha256 } from './doc-hash.ts';
import type { LiveStore } from './engine.ts';
import type { SyncTimers, SyncTransport, SyncWrite } from './transport.ts';

const BATCH = 10;
const RETRY_MS = 15000;
const PAINT = PAINT_COLLECTION + '/';

/** Read both records at the point of use. A listing alone may predate undo in another tab. */
export async function currentPaint(path: string, read: SyncTransport['get']) {
  const record = await read(path);
  const place = paintPlaceOfPath(path);
  const owner = place ? await read(elementPath(place.id)) : undefined;
  return { record, referenced: !!place && namedPaintKeys(owner ?? undefined).includes(place.key) };
}

export function paintStillExpired(paint: Awaited<ReturnType<typeof currentPaint>>, now: number): boolean {
  return paint.record !== null && strayPaintUpkeep(paint.record, paint.referenced, now) === null;
}

export function paintNeedsRestore(paint: Awaited<ReturnType<typeof currentPaint>>): boolean {
  return paint.record === null && paint.referenced;
}

export function refusalOnBoard(items: readonly BoardElement[], paths: readonly string[]): boolean {
  const ids = new Set(items.map(item => item.id));
  return paths.some(path => {
    const owner = paintPlaceOfPath(path)?.id;
    if (owner) return ids.has(owner);
    return path.startsWith('elements/') && ids.has(path.slice('elements/'.length));
  });
}

/** Track the interval between removing an owner and removing the detached strokes. */
export function paintUpkeep(getStore: () => LiveStore<Board>, transport: SyncTransport, clock: SyncTimers) {
  let documents: DocumentMap = new Map();
  let refs: PaintReferences | undefined;
  let lastCopy: PaintReferences | undefined;
  const saved = new Map<string, DocumentValue>();
  const attempts = new Map<string, number>();
  let timeout: unknown;
  let disposed = false;
  let running = false;

  function later(ms = 1000 + 2000 * clock.random()) {
    if (disposed) return;
    clock.clearTimeout(timeout);
    timeout = clock.setTimeout(tick, ms);
  }

  function referenced() {
    const paths = namedPaintPaths(documents);
    for (const [id, keys] of refs?.known ?? []) for (const key of keys) paths.add(paintPath(id, key));
    return paths;
  }

  function remember(paths: Set<string>) {
    for (const [path, value] of documents) {
      if (!path.startsWith(PAINT)) continue;
      if (!paths.has(path)) {
        const { gone: _gone, ...fields } = value;
        saved.set(path, fields);
      } else if (typeof value.gone !== 'number') {
        saved.delete(path);
        attempts.delete(path);
      }
    }
  }

  function updates(store: LiveStore<Board>, refused: string[]): SyncWrite[] {
    const queue: SyncWrite[] = [];
    const canPaint = refused.length === 0 || refused.some(path => path.startsWith(PAINT));
    const allowed = (path: string) => (attempts.get(path) ?? 0) < BATCH;
    const named = referenced();
    remember(named);
    let strays = false;
    for (const [path, value] of documents) {
      if (!path.startsWith(PAINT)) continue;
      const used = named.has(path);
      if (!used) strays = true;
      const patch = strayPaintUpkeep(value, used, clock.now());
      if (patch === undefined || (patch?.gone !== null && !(canPaint && allowed(path)))) continue;
      const ifMatch = documentSha256(value);
      queue.push(patch ? { op: 'update', path, patch, ifMatch } : { op: 'delete', path, ifMatch });
    }
    for (const path of namedPaintPaths(documents)) {
      const data = saved.get(path);
      if (!documents.has(path) && data && allowed(path)) queue.push({ op: 'set', path, data, ifMatch: null });
    }
    for (const element of store.value().content.elements) {
      if (!typeHasPaint(element.type) || persistedElementByDerived.has(element)) continue;
      const path = elementPath(element.id);
      const raw = documents.get(path);
      if (!raw) continue;
      const patch: DocumentValue = {};
      const known = refs?.known.get(element.id);
      if (known?.some(key => !namedPaintKeys(raw).includes(key))) patch.paint = Object.fromEntries(known.map(key => [key, true]));
      const summary = drawingEdits(element);
      if (!refused.length && allowed(path) && !canonicalValuesEqual(summary, raw.edits)) patch.edits = summary ?? null;
      if (Object.keys(patch).length) queue.push({ op: 'update', path, patch, ifMatch: documentSha256(raw) });
    }
    if (strays) later(STRAY_PAINT_TTL_MS + 1000);
    return queue;
  }

  async function confirm(write: SyncWrite): Promise<boolean> {
    if (write.op === 'update') return true;
    const paint = await currentPaint(write.path, path => transport.get(path));
    if (write.op === 'set') return paintNeedsRestore(paint);
    return paintStillExpired(paint, clock.now()) && documentSha256(paint.record) === write.ifMatch;
  }

  async function tick() {
    const store = getStore();
    const status = store.getSnapshot();
    if (disposed || status.loadState !== 'live' || !store.canEdit()) return;
    const blocked = store.refusedPaths();
    if (running || status.pending > blocked.length || status.flights) return later();
    const batch = updates(store, blocked);
    if (batch.length > BATCH) later();
    if (refs?.borrowed.size && refs !== lastCopy) {
      const board = store.value();
      // The first decomposition preserves the old keys. The next one can allocate new ones.
      if (!refs.firstSave) lastCopy = refs;
      store.commit({ ...board, content: { ...board.content } });
      later();
      return;
    }
    if (!batch.length) return;
    running = true;
    try {
      const writes: SyncWrite[] = [];
      for (const write of batch.slice(0, BATCH)) {
        if (!await confirm(write)) continue;
        attempts.set(write.path, 1 + (attempts.get(write.path) ?? 0));
        writes.push(write);
      }
      if (disposed || !store.canEdit() || !writes.length) return;
      await store.writeNow(writes);
    } catch {
      later(RETRY_MS);
    } finally {
      running = false;
    }
  }

  return {
    stage(next: DocumentMap) {
      // A local acknowledgment can match exactly and skip composition. Keep the
      // same map as the editor so a delayed check uses the current image hash.
      documents = next;
    },
    observe(next: DocumentMap, carry: OrderCarry) {
      documents = next;
      refs = carry.paint;
      remember(referenced());
      later();
    },
    stop() {
      disposed = true;
      clock.clearTimeout(timeout);
      saved.clear();
    },
  };
}
