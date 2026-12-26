/** What is kept of local copies on disk: whole files for this user alone, and nothing trusted that was damaged. */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { etagOf } from '../src/link-files.ts';
import { ReplicaStore, newCopyState } from '../src/replica/store.ts';

const ID = 'art_0123456789abcdef';
const bytes = (text: string): Buffer => Buffer.from(text);
const mode = (path: string): number => statSync(path).mode & 0o777;

test('contents are kept by their hash, for this user alone, and a damaged or missing one is not there', () => {
  const home = join(tempDir('oa-replica-store-'), 'replicas');
  const store = new ReplicaStore(home);
  const one = store.put(ID, bytes('one'));
  assert.equal(one, etagOf(bytes('one')));
  assert.equal(store.put(ID, bytes('one')), one);
  store.write(ID, newCopyState());
  assert.deepEqual(readdirSync(join(home, ID)).sort(), ['base', 'state.json']);
  if (process.platform !== 'win32') {
    for (const dir of [home, join(home, ID), join(home, ID, 'base')]) assert.equal(mode(dir), 0o700, dir);
    for (const file of [join(home, ID, 'state.json'), join(home, ID, 'base', one)]) assert.equal(mode(file), 0o600, file);
  }
  assert.equal(Buffer.from(store.get(ID, one)!).toString(), 'one');
  writeFileSync(join(home, ID, 'base', one), 'two');
  assert.equal(store.get(ID, one), null);
  // Put again, it is whole again.
  store.put(ID, bytes('one'));
  assert.equal(Buffer.from(store.get(ID, one)!).toString(), 'one');
  assert.equal(store.get(ID, etagOf(bytes('never'))), null);
});

test('what is not named any more goes, with what a cut-off write left', () => {
  const home = tempDir('oa-replica-store-');
  const store = new ReplicaStore(home);
  const [a, b] = [store.put(ID, bytes('a')), store.put(ID, bytes('b'))];
  writeFileSync(join(home, ID, 'base', 'half.tmp'), 'h');
  writeFileSync(join(home, ID, 'state.json.1.tmp'), '{');
  store.collect(ID, new Set([a]));
  assert.deepEqual(readdirSync(join(home, ID, 'base')), [a]);
  assert.deepEqual(readdirSync(join(home, ID)), ['base']);
  assert.equal(store.has(ID, b), false);
  store.remove(ID);
  assert.equal(existsSync(join(home, ID)), false);
  // Nothing there is no failure.
  store.remove(ID);
  store.collect(ID, new Set());
});

test('a state that cannot be read is a new one that compares with the site first', () => {
  const home = tempDir('oa-replica-store-');
  const store = new ReplicaStore(home);
  assert.deepEqual(store.read(ID), { ...newCopyState(), look: 'unsure' });
  const etag = etagOf(bytes('x'));
  const state = { ...newCopyState(), title: 'T', people: { 'a.txt': '2026-12-20T10:00:00.000Z' }, sending: { 'a.txt': { local: etag, site: null, sent: [null, etag] } }, coming: { 'b.txt': etag, 'c.txt': null }, written: ['b.txt'] };
  store.write(ID, state);
  assert.deepEqual(store.read(ID), state);
  const file = join(home, ID, 'state.json');
  for (const damaged of ['', '{', '[]', 'null', '"x"']) {
    writeFileSync(file, damaged);
    assert.deepEqual(store.read(ID), { ...newCopyState(), look: 'unsure' }, damaged);
  }
  // Of one with wrong parts, the right ones are kept.
  writeFileSync(file, JSON.stringify({ title: 7, people: { a: 1, b: 'x' }, agents: ['p', 3], conflicts: [{ path: '' }, 4], answers: [{ path: 'a', use: 'never' }], sending: { a: 1, b: { sent: [] } }, coming: 4, written: ['z'], look: 'maybe' }));
  assert.deepEqual(store.read(ID), { ...newCopyState(), people: { b: 'x' }, agents: ['p'] });
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).title, 7);
});

test('what the syncs came to is counted for each site, and a damaged count begins again', () => {
  const home = join(tempDir('oa-replica-store-'), 'replicas');
  const store = new ReplicaStore(home);
  assert.deepEqual([...store.counts()], []);
  store.count('work', { both: false, joined: false, asked: false });
  store.count('work', { both: true, joined: true, asked: false });
  store.count('work', { both: true, joined: true, asked: true });
  store.count('home', { both: false, joined: false, asked: false });
  const counts = new ReplicaStore(home).counts();
  const { since, ...work } = counts.get('work')!;
  assert.deepEqual(work, { syncs: 3, both: 2, joined: 2, asked: 1 });
  assert.ok(Date.now() - Date.parse(since) < 60_000);
  assert.equal(counts.get('home')!.syncs, 1);
  assert.deepEqual(store.ids(), []);
  writeFileSync(join(home, 'counts.json'), JSON.stringify({ sites: { work: { since, syncs: -4, both: 'x' }, other: 3 } }));
  assert.deepEqual([...store.counts()], [['work', { since, syncs: 0, both: 0, joined: 0, asked: 0 }]]);
  writeFileSync(join(home, 'counts.json'), '{');
  store.count('work', { both: false, joined: false, asked: false });
  assert.equal(store.counts().get('work')!.syncs, 1);
});

test('only artifact ids and hashes name anything in it', () => {
  const home = tempDir('oa-replica-store-');
  const store = new ReplicaStore(home);
  for (const id of ['..', '../x', 'art_', 'art_0123456789/../../x', '']) {
    assert.throws(() => store.dirOf(id), TypeError, id);
    assert.throws(() => store.remove(id), TypeError, id);
  }
  for (const etag of ['..', '../../state.json', 'A'.repeat(64), '']) assert.throws(() => store.has(ID, etag), TypeError, etag);
  mkdirSync(join(home, 'notes'));
  store.put(ID, bytes('a'));
  assert.deepEqual(store.ids(), [ID]);
  assert.deepEqual(new ReplicaStore(join(home, 'nowhere')).ids(), []);
});
