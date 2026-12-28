import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { defaultConcurrency, FIRST_GUESS, keepTimes, longestFirst, readTimes, runAll } from '../e2e/lib/schedule.mjs';

it('the longest suites start first: by the last times, then by the first guess, then by name', () => {
  assert.deepEqual(longestFirst(['b', 'a', 'slides', 'quick'], { quick: 1, slides: 200 }), ['slides', 'a', 'b', 'quick']);
  assert.deepEqual(longestFirst(['pwa', 'design']), ['design', 'pwa']);
});

it('every suite of the first guess is a file in e2e/', () => {
  const missing = Object.keys(FIRST_GUESS).filter((suite) => !fs.existsSync(path.join(import.meta.dirname, '..', 'e2e', `${suite}.test.mjs`)));
  assert.deepEqual(missing, []);
});

it('runs so many at once, holds back a kind that has its most, and lets the others go ahead', async () => {
  const running = new Set();
  const order = [];
  let most = 0;
  let kind = 0;
  await runAll(['w1', 'w2', 'w3', 'a', 'b', 'c'], 3, async (suite) => {
    order.push(suite);
    running.add(suite);
    most = Math.max(most, running.size);
    kind = Math.max(kind, [...running].filter((s) => s.startsWith('w')).length);
    await new Promise((resolve) => setImmediate(resolve));
    running.delete(suite);
  }, [{ of: /^w/, most: 2 }]);
  assert.deepEqual(order.toSorted(), ['a', 'b', 'c', 'w1', 'w2', 'w3']);
  assert.deepEqual(order.slice(0, 3), ['w1', 'w2', 'a']);
  assert.equal(most, 3);
  assert.equal(kind, 2);
});

it('a run with nothing to do ends, and a suite that cannot be started ends the run', async () => {
  await runAll([], 4, () => assert.fail('nothing to start'));
  await assert.rejects(runAll(['a', 'b'], 1, async () => { throw new Error('no such file'); }), /no such file/);
});

it('takes two thirds of the cores, no more than the memory holds, 2 to 12', () => {
  assert.deepEqual([1, 4, 8, 18, 64].map((cores) => defaultConcurrency(cores)), [2, 2, 5, 12, 12]);
  assert.deepEqual([4, 16, 32, 128].map((gigabytes) => defaultConcurrency(18, gigabytes * 2 ** 30)), [2, 5, 10, 12]);
});

it('keeps the times beside earlier ones, and reads a broken file as none', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-times-'));
  try {
    const file = path.join(dir, 'deep', 'times.json');
    assert.deepEqual(readTimes(file), {});
    keepTimes(file, { a: 3 });
    keepTimes(file, { b: 4 });
    assert.deepEqual(readTimes(file), { a: 3, b: 4 });
    fs.writeFileSync(file, 'not json');
    assert.deepEqual(readTimes(file), {});
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
