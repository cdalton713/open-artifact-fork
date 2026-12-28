import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HERE_KEY, hereFor, keepHere, usualWayHere, type HereView } from '../src/lib/work-here.ts';

const HERE = { origin: 'http://127.0.0.1:4800', key: 'one' };

function storage(): Pick<Storage, 'getItem' | 'setItem'> {
  const kept = new Map<string, string>();
  return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) };
}

test('the computer a page came from is kept for the person signed in, with a key for each artifact', () => {
  const store = storage();
  assert.equal(hereFor(store, 'ann', 'art_1'), null);
  keepHere(store, 'ann', 'art_1', HERE);
  keepHere(store, 'ann', 'art_2', { ...HERE, key: 'two' });
  assert.deepEqual(hereFor(store, 'ann', 'art_1'), HERE);
  assert.deepEqual(hereFor(store, 'ann', 'art_2'), { ...HERE, key: 'two' });
  // One opened by its link: the same computer, which then asks.
  assert.deepEqual(hereFor(store, 'ann', 'art_3'), { ...HERE, key: '' });
  assert.equal(hereFor(store, 'bob', 'art_1'), null, 'another account in this browser');
  keepHere(store, 'ann', 'art_3', { origin: 'http://localhost:4801', key: 'three' });
  assert.deepEqual(hereFor(store, 'ann', 'art_1'), { origin: 'http://localhost:4801', key: '' }, 'a key of another daemon is of no use');
});

test('what is not ours in the storage counts as nothing, and a full or closed storage breaks nothing', () => {
  for (const raw of ['', 'null', '[]', '{"user":"ann"}', '{"user":"ann","origin":"https://evil.example","keys":{}}', '{"user":"ann","origin":"javascript:alert(1)"}']) {
    assert.equal(hereFor({ getItem: () => raw, setItem: () => undefined }, 'ann', 'art_1'), null, raw);
  }
  assert.deepEqual(hereFor({ getItem: () => JSON.stringify({ user: 'ann', origin: HERE.origin, keys: 7 }), setItem: () => undefined }, 'ann', 'constructor'), { ...HERE, key: '' });
  const closed = { getItem: () => { throw new Error('closed'); }, setItem: () => { throw new Error('closed'); } };
  keepHere(closed, 'ann', 'art_1', HERE);
  assert.equal(hereFor(closed, 'ann', 'art_1'), null);
});

test('it does not grow without end', () => {
  const store = storage();
  for (let i = 0; i < 80; i++) keepHere(store, 'ann', `art_${i}`, { ...HERE, key: `k${i}` });
  assert.equal(Object.keys(JSON.parse(store.getItem(HERE_KEY)!).keys).length, 50);
  assert.equal(hereFor(store, 'ann', 'art_79')?.key, 'k79');
  assert.equal(hereFor(store, 'ann', 'art_0')?.key, '');
});

test('a page that does not know the computer offers the usual address there, but not on a phone or in a frame', () => {
  const view = (touch: boolean, framed = false): HereView => {
    const it = { top: null as unknown, matchMedia: (query: string) => ({ matches: touch && query === '(hover: none) and (pointer: coarse)' }) };
    it.top = framed ? {} : it;
    return it;
  };
  assert.equal(usualWayHere(view(false), 'art_1', '#slide-2'), 'http://127.0.0.1:4800/a/art_1?open_artifacts_work=local#slide-2');
  assert.equal(usualWayHere(view(true), 'art_1'), null, 'no daemon runs on a phone');
  assert.equal(usualWayHere(view(false, true), 'art_1'), null, 'another page shows this one');
});
