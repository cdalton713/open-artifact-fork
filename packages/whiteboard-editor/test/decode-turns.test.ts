import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeInTurn } from '../src/lib/decode-turns.ts';

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Starts `count` decodes that each last until their `end`. */
function decodes(count: number) {
  const started: number[] = [];
  const ends: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  const results = Array.from({ length: count }, (_, index) =>
    decodeInTurn(
      () =>
        new Promise<number>((resolve, reject) => {
          started.push(index);
          ends[index] = { resolve: () => resolve(index), reject };
        }),
    ),
  );
  return { started, ends, results };
}

describe('decoding in turns', () => {
  it('runs six at a time and the rest in the order they came', async () => {
    const { started, ends, results } = decodes(20);
    await settled();
    assert.deepEqual(started, [0, 1, 2, 3, 4, 5]);
    ends[3]!.resolve();
    ends[0]!.resolve();
    await settled();
    assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 6, 7]);
    for (let index = 0; index < 20; index += 1) {
      ends[index]!.resolve();
      await settled();
    }
    assert.deepEqual(await Promise.all(results), Array.from({ length: 20 }, (_, index) => index));
  });

  it('gives the room of a failed one to the next, and hands its error on', async () => {
    const { started, ends, results } = decodes(7);
    await settled();
    ends[0]!.reject(new Error('broken file'));
    await assert.rejects(results[0]!, /broken file/);
    await settled();
    assert.equal(started.length, 7);
    for (const end of ends) end.resolve();
    await Promise.all(results.slice(1));
  });

  it('makes room too when a decode throws before it waits for anything', async () => {
    const broken = (): Promise<never> => {
      throw new Error('at once');
    };
    for (let index = 0; index < 8; index += 1) await assert.rejects(decodeInTurn(broken), /at once/);
    const { started, ends, results } = decodes(7);
    await settled();
    assert.equal(started.length, 6);
    for (let index = 0; index < 7; index += 1) {
      ends[index]!.resolve();
      await settled();
    }
    await Promise.all(results);
  });

  it('stops counting one after twenty seconds, but lets it finish', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { started, ends, results } = decodes(9);
    await settled();
    assert.equal(started.length, 6);
    ends[1]!.resolve();
    await settled();
    assert.equal(started.length, 7);
    t.mock.timers.tick(19_999);
    await settled();
    assert.equal(started.length, 7);
    t.mock.timers.tick(1);
    await settled();
    assert.equal(started.length, 9);
    // The late ones end without making room a second time.
    for (const index of [0, 2, 3, 4, 5]) ends[index]!.resolve();
    await settled();
    const more = decodes(6);
    await settled();
    assert.equal(more.started.length, 4);
    for (const end of [...ends, ...more.ends]) end.resolve();
    await settled();
    for (const end of more.ends) end.resolve();
    assert.equal((await Promise.all([...results, ...more.results])).length, 15);
  });
});
