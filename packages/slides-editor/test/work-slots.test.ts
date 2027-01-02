import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { workSlots } from '../src/lib/work-slots.ts';

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('jobs run six at a time, in order', async () => {
  const run = workSlots(6, 20_000);
  const finish: (() => void)[] = [];
  const started: number[] = [];
  const jobs = Array.from({ length: 8 }, (_, n) =>
    run(() => {
      started.push(n);
      return new Promise<number>((resolve) => finish.push(() => resolve(n)));
    }),
  );
  await settle();
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5]);
  finish[2]!();
  await settle();
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 6]);
  finish.forEach((done) => done());
  await settle();
  finish.forEach((done) => done());
  assert.deepEqual(await Promise.all(jobs), [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('one that never ends lets the next in after 20 seconds, and a late answer still counts', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const run = workSlots(1, 20_000);
    let answer: (value: string) => void = () => {};
    const stuck = run(() => new Promise<string>((resolve) => (answer = resolve)));
    let next = false;
    const after = run(async () => (next = true));
    mock.timers.tick(19_999);
    assert.equal(next, false);
    mock.timers.tick(1);
    assert.equal(await after, true);
    answer('late');
    assert.equal(await stuck, 'late');
  } finally {
    mock.timers.reset();
  }
});

test('a job that fails gives its place up', async () => {
  const run = workSlots(1, 20_000);
  await assert.rejects(run(() => Promise.reject(new Error('no'))), /no/);
  assert.equal(await run(async () => 'next'), 'next');
});
