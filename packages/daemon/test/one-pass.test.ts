/** A list reads what its items share once a turn, and other work gets its turn between (`src/one-pass.ts`). */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inOnePass, onceAPass, viewsInTurns } from '../src/one-pass.ts';

test('a pass reads each thing once for each owner, and keeps nothing after it', () => {
  const [one, other] = [{}, {}];
  let reads = 0;
  const read = (owner: object, key: string) => onceAPass(owner, key, () => ++reads);
  assert.deepEqual([read(one, 'a'), read(one, 'a')], [1, 2], 'outside a pass it always reads');
  reads = 0;
  assert.deepEqual(inOnePass(() => [read(one, 'a'), read(one, 'a'), read(one, 'b'), read(other, 'a'), inOnePass(() => read(one, 'a'))]), [1, 1, 2, 3, 1]);
  assert.equal(read(one, 'a'), 4);
  assert.throws(() => inOnePass(() => { read(one, 'a'); throw new Error('stop'); }), /stop/);
  assert.equal(read(one, 'a'), 6, 'a pass that failed keeps nothing either');
});

test('an answer of nothing is kept too', () => {
  let reads = 0;
  const owner = {};
  inOnePass(() => { for (let i = 0; i < 3; i++) onceAPass(owner, 'none', () => { reads++; return undefined; }); });
  assert.equal(reads, 1);
});

test('views come in order, without the ones left out, and other work runs between two turns', async () => {
  let others = 0;
  const other = setInterval(() => others++, 0);
  let reads = 0;
  const outside: number[] = [];
  const read = () => onceAPass(viewsInTurns, 'shared', () => ++reads);
  try {
    const views = await viewsInTurns([1, 2, 3, 4, 5], (n) => {
      read();
      if (n === 1) setImmediate(() => outside.push(read(), read()));
      const until = performance.now() + 3;
      while (performance.now() < until);
      return n === 3 ? undefined : n * 10;
    }, 1);
    assert.deepEqual(views, [10, 20, 40, 50]);
  } finally {
    clearInterval(other);
  }
  assert.ok(others > 0);
  assert.equal(outside[1]! - outside[0]!, 1, 'what runs between two turns is in no pass');
  assert.equal(reads, 3, 'and the turns share one: one read for the five of them');
  assert.deepEqual(await viewsInTurns([], () => 1), []);
});
