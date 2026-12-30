import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DocumentValue, LiveChange, LiveSnapshot } from '@openartifactsai/live-store';
import { FILM_VERSIONS_PATH, MAX_MODULES } from '@openartifactsai/motion-core';
import type { FilmDocuments } from '../src/host/live-film.ts';
import { followEditRecords, recoverRecords, trackRecords, type PendingRecord } from '../src/host/edit-recovery.ts';

const path = 'version-edits/vnight1.retyped.json';
const other = 'version-edits/vday001.retyped.json';
const edits = (n: number) => ({ kind: 'json', text: JSON.stringify({ v: 1, about: 'abc', edits: [n] }), of: 'vnight1' });
const versions = () => new Map<string, DocumentValue>([
  [FILM_VERSIONS_PATH, { v: 1 }],
  ['versions/vnight1', { v: 1, name: 'Night', n: 2 }],
  ['versions/vday001', { v: 1, name: 'Day', n: 3 }],
]);

test('A resaved variant keeps its earlier bases. Shared media, code and mixed writes stay out.', () => {
  const docs = versions();
  const pending = new Map<string, PendingRecord>();
  trackRecords(pending, docs, new Map([[path, edits(1)]]));
  docs.set(path, edits(1));
  trackRecords(pending, docs, new Map([[path, edits(2)]]));
  trackRecords(pending, docs, new Map([[other, edits(3)]]));
  trackRecords(pending, docs, new Map([['modules/clip-music.json', edits(4)]]));
  assert.equal(pending.size, 2);
  assert.deepEqual(pending.get(path)?.previous, [null, '{"v":1,"edits":[1]}']);
  const stored = JSON.stringify({ time: 5, records: [...pending.values()] });
  const onDisk = recoverRecords(stored, docs, 10005);
  assert.deepEqual(onDisk.get(path), edits(2));
  assert.equal(onDisk.get(other)?.of, 'vday001');
  assert.deepEqual(recoverRecords(stored, docs, 10006), new Map());
  docs.set(path, edits(9));
  docs.delete('versions/vday001');
  assert.deepEqual(recoverRecords(stored, docs, 10), new Map());
  trackRecords(pending, docs, new Map<string, DocumentValue | null>([[path, edits(5)], ['assets/deleted', null]]));
  assert.equal(pending.has(path), false);
  assert.equal(pending.has(other), true);
});

test('A new module can use the last free slot without blocking a different version', () => {
  const docs = versions();
  for (let i = 0; i < MAX_MODULES; i++) docs.set('modules/piece-' + i + '.js', { kind: 'js', text: '1' });
  const records = [
    { path: 'modules/retyped.json', previous: [null], text: edits(1).text },
    { path, previous: [null], text: edits(2).text },
    { path: other, previous: [null], text: '{"v":9}' },
  ];
  const saved = JSON.stringify({ time: 1, records });
  assert.deepEqual([...recoverRecords(saved, docs, 2).keys()], [path]);
  docs.delete('modules/piece-0.js');
  assert.deepEqual([...recoverRecords(saved, docs, 2).keys()], ['modules/retyped.json', path]);
});

test('Pending edit history stays bounded, even while the server is offline', () => {
  const docs = versions();
  const pending = new Map<string, PendingRecord>();
  for (let i = 0; i < 130; i++) {
    trackRecords(pending, docs, new Map([[path, edits(i)]]));
    docs.set(path, edits(i));
  }
  assert.equal(pending.get(path)?.previous.length, 64);
  assert.equal(pending.get(path)?.previous[0], null);
  trackRecords(pending, docs, new Map([[path, null]]));
  assert.deepEqual(recoverRecords(JSON.stringify({ time: 1, records: [...pending.values()] }), docs, 2), new Map([[path, null]]));
});

test('A confirmed or externally replaced edit lets go of its listener. Reload restores only an unconfirmed write.', async () => {
  let value = versions();
  let status: LiveSnapshot<FilmDocuments>['status'] = 'ready';
  const listeners = new Set<(change: LiveChange<FilmDocuments>) => void>();
  const live = {
    getSnapshot: (): LiveSnapshot<FilmDocuments> => ({
      value, status, loadState: 'live', message: '', retryable: false, readOnly: false, pending: status === 'ready' ? 0 : 1, flights: 0,
    }),
    subscribe(fn: (change: LiveChange<FilmDocuments>) => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
  };
  const tell = (previous: FilmDocuments): void => {
    for (const cb of listeners) cb({ previous, valueChanged: previous !== value, remote: false });
  };
  let stored: string | null = null;
  const cache = {
    getItem: () => stored,
    setItem: (_key: string, text: string) => { stored = text; },
    removeItem: () => { stored = null; },
  };
  let journal: ReturnType<typeof followEditRecords>;
  function write(changes: ReadonlyMap<string, DocumentValue | null>): boolean {
    return journal.commit(changes, () => {
      const before = value;
      value = new Map(before);
      for (const [name, data] of changes) {
        if (data) value.set(name, data);
        else value.delete(name);
      }
      status = 'saving';
      tell(before);
      return true;
    });
  }
  journal = followEditRecords(live, write, 'film', cache);
  write(new Map([[path, edits(1)]]));
  write(new Map([[path, edits(2)]]));
  assert.equal(listeners.size, 1);
  assert.ok(stored);
  status = 'ready';
  tell(value);
  assert.equal(stored, null);
  assert.equal(listeners.size, 0);
  write(new Map([[path, edits(3)]]));
  const before = value;
  value = versions();
  tell(before);
  assert.equal(stored, null);
  assert.equal(listeners.size, 0);
  write(new Map([[path, edits(4)]]));
  journal.dispose();
  assert.equal(listeners.size, 0);
  value = versions();
  status = 'ready';
  journal = followEditRecords(live, write, 'film', cache);
  await Promise.resolve();
  assert.deepEqual(value.get(path), edits(4));
  status = 'ready';
  tell(value);
  assert.equal(stored, null);
  assert.equal(listeners.size, 0);
  journal.dispose();
});
