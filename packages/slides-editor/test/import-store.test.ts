import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DECK_PATH, newDeckIndex, parseDeckIndex, slideIdFromPath, slidePath, type DeckIndex } from '@openartifactsai/slides-core';
import { sha256Hex } from '@openartifactsai/live-store/doc-hash';
import { ArtifactError, type PublishBatch } from '@openartifactsai/runtime';
import { storeBatch, withRetries, type ImportTarget, type Retrying } from '../src/import/import-store.ts';

const hashOf = (text: string): string => sha256Hex(new TextEncoder().encode(text));
const page = (n: number) => ({ path: slidePath(`slide-${n}`), content: `<section id="slide-${n}"></section>` });

function patience(stopped = false): Retrying & { waits: number[] } {
  const waits: number[] = [];
  return { waits, wait: async (ms) => void waits.push(ms), stopped: () => stopped };
}

/** A host over a map of files, and a page that knows the outline it last read. */
function host(order: string[], first = false) {
  const files = new Map<string, string>();
  const base: DeckIndex = newDeckIndex('Budget');
  if (!first) files.set(DECK_PATH, JSON.stringify({ ...base, order }));
  let known = first ? base : parseDeckIndex(files.get(DECK_PATH)!).index;
  let knownHash = first ? null : hashOf(files.get(DECK_PATH)!);
  const before: ((batch: PublishBatch) => void)[] = [];
  const after: (() => void)[] = [];
  const sent: string[][] = [];
  const target: ImportTarget = {
    first,
    settle: async () => {},
    list: async () => Object.fromEntries([...files].map(([path, text]) => [path, { sha256: hashOf(text) }])),
    async publish(batch) {
      sent.push(Object.keys(batch));
      before.shift()?.(batch);
      const stale = Object.entries(batch).filter(([path, file]) => {
        const text = files.get(path);
        return file && file.ifMatch !== undefined && file.ifMatch !== (text === undefined ? null : hashOf(text));
      });
      if (stale.length) throw new ArtifactError('conflict', 'Files changed', stale.map(([path, file]) => ({ path, expected: file?.ifMatch ?? null, actual: files.has(path) ? hashOf(files.get(path)!) : null })));
      for (const [path, file] of Object.entries(batch)) if (file) files.set(path, file.content);
      after.shift()?.();
      return { hashes: Object.fromEntries(Object.keys(batch).map((path) => [path, hashOf(files.get(path)!)])) };
    },
    outline: () => ({ index: first ? { ...known, order } : known, hash: knownHash }),
    async readOutline(hash) {
      knownHash = hash;
      if (hash !== null) known = parseDeckIndex(files.get(DECK_PATH)!).index;
    },
  };
  return { target, files, sent, before, after };
}

const fail = (code: 'conflict' | 'unavailable' | 'not_writer' | 'invalid', message = 'no') => (): never => {
  throw new ArtifactError(code, message);
};

describe('tries of a write', () => {
  it('goes through on the fourth try, waiting longer each time', async () => {
    const retrying = patience();
    let calls = 0;
    const answer = await withRetries(async () => {
      if (++calls < 4) throw new ArtifactError(calls === 2 ? 'conflict' : 'unavailable', 'HTTP 429');
      return 'saved';
    }, retrying);
    assert.equal(answer, 'saved');
    assert.equal(calls, 4);
    assert.deepEqual(retrying.waits, [1000, 2000, 4000]);
  });

  it('gives up after four', async () => {
    let calls = 0;
    await assert.rejects(withRetries(async () => { calls++; return fail('unavailable', 'HTTP 503')(); }, patience()), /503/);
    assert.equal(calls, 4);
  });

  it('stops at once when another try can\u2019t help', async () => {
    for (const error of [
      new ArtifactError('not_writer', 'no'), new ArtifactError('invalid', 'no'), new ArtifactError('unavailable', 'HTTP 413'), new TypeError('bug'),
    ]) {
      const retrying = patience();
      await assert.rejects(withRetries(async () => { throw error; }, retrying), (thrown) => thrown === error);
      assert.deepEqual(retrying.waits, []);
    }
  });

  it('stops when the deck turns read-only during the wait', async () => {
    let calls = 0;
    await assert.rejects(withRetries(async () => { calls++; return fail('conflict')(); }, patience(true)));
    assert.equal(calls, 1);
  });
});

describe('a batch of imported slides', () => {
  it('is saved after three conflicts', async () => {
    const { target, files, sent, before } = host(['slide-1', 'slide-2']);
    before.push(fail('conflict'), fail('conflict'), fail('conflict'));
    const stored = await storeBatch(target, [page(1), page(2)], patience());
    assert.equal(sent.length, 4);
    assert.equal(files.get(page(2).path), page(2).content);
    assert.deepEqual(stored.alreadyThere, []);
    assert.deepEqual(Object.keys(stored.hashes).sort(), [DECK_PATH, page(1).path, page(2).path].sort());
  });

  it('never replaces a slide someone wrote in between', async () => {
    const { target, files, sent, before } = host(['slide-1', 'slide-2']);
    before.push(() => files.set(page(1).path, 'theirs'));
    const stored = await storeBatch(target, [page(1), page(2)], patience());
    assert.equal(files.get(page(1).path), 'theirs');
    assert.equal(files.get(page(2).path), page(2).content);
    assert.deepEqual(sent, [[DECK_PATH, page(1).path, page(2).path], [DECK_PATH, page(2).path]]);
    assert.deepEqual(stored.alreadyThere, [page(1).path]);
    assert.equal(page(1).path in stored.hashes, false);
  });

  it('is taken as saved when only the answer was lost', async () => {
    const { target, sent, after } = host(['slide-1']);
    after.push(fail('unavailable'));
    const stored = await storeBatch(target, [page(1)], patience());
    assert.equal(sent.length, 1);
    assert.equal(stored.contents.get(page(1).path), page(1).content);
    assert.equal(stored.hashes[DECK_PATH], hashOf(stored.contents.get(DECK_PATH)!));
    assert.deepEqual(stored.alreadyThere, []);
  });

  it('goes over an outline changed in between, and leaves out a slide taken from it', async () => {
    const { target, files, before } = host(['slide-1', 'slide-2']);
    before.push(() => files.set(DECK_PATH, JSON.stringify({ ...newDeckIndex('Renamed'), order: ['slide-2'] })));
    await storeBatch(target, [page(1), page(2)], patience());
    const saved = parseDeckIndex(files.get(DECK_PATH)!).index;
    assert.equal(saved.title, 'Renamed');
    assert.deepEqual([...files.keys()].flatMap((path) => slideIdFromPath(path) ?? []), ['slide-2']);
  });

  it('ends a first import into a deck that got slides meanwhile', async () => {
    const { target, files, sent, before } = host(['slide-1'], true);
    before.push(() => {
      files.set(slidePath('cover'), 'theirs');
      fail('unavailable')();
    });
    await assert.rejects(storeBatch(target, [page(1)], patience()), /no longer empty/);
    assert.equal(sent.length, 1);
    assert.equal(files.has(page(1).path), false);
  });
});
