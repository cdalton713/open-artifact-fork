/** The tabs a person deleted, as this browser remembers them until they are told that one is back. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type DeletionStore, noteDeletion, ownDeletions } from '../src/offline/own-deletions.ts';

function storeOf(first: Record<string, string> = {}): DeletionStore & { kept: Record<string, string> } {
  const kept = { ...first };
  return { kept, getItem: key => kept[key] ?? null, setItem: (key, value) => void (kept[key] = value) };
}

const ada = { me: 'u1', doc: 'd1' };

describe('the tabs a person deleted', () => {
  it('are kept for each person and doc, the last deleted last', () => {
    const store = storeOf();
    noteDeletion(store, ada, 'one', true);
    noteDeletion(store, ada, 'two', true);
    noteDeletion(store, { ...ada, doc: 'd2' }, 'three', true);
    noteDeletion(store, { ...ada, me: 'u2' }, 'four', true);
    noteDeletion(store, ada, 'one', true);
    assert.deepEqual(ownDeletions(store, ada), ['two', 'one']);
    assert.deepEqual(ownDeletions(store, { ...ada, doc: 'd2' }), ['three']);
  });

  it('are forgotten once told, or when someone else deleted the tab since', () => {
    const store = storeOf();
    noteDeletion(store, ada, 'one', true);
    noteDeletion(store, ada, 'two', true);
    noteDeletion(store, ada, 'one', false);
    noteDeletion(store, ada, 'never known', false);
    assert.deepEqual(ownDeletions(store, ada), ['two']);
  });

  it('are the last fifty', () => {
    const store = storeOf();
    for (let n = 1; n <= 53; n++) noteDeletion(store, ada, `t${n}`, true);
    assert.equal(ownDeletions(store, ada).length, 50);
    assert.equal(ownDeletions(store, ada)[0], 't4');
  });

  it('are none in a browser that keeps nothing, or something else', () => {
    assert.deepEqual(ownDeletions(undefined, ada), []);
    noteDeletion(undefined, ada, 'one', true);
    const full: DeletionStore = { getItem: () => null, setItem: () => { throw new Error('full'); } };
    noteDeletion(full, ada, 'one', true);
    const store = storeOf();
    noteDeletion(store, ada, 'one', true);
    const [key] = Object.keys(store.kept);
    for (const other of ['{', '{"a":1}', '[1,["u1"],["u1","d1",2]]']) assert.deepEqual(ownDeletions(storeOf({ [key!]: other }), ada), []);
  });
});
