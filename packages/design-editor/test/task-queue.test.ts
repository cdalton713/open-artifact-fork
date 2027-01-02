import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTaskQueue } from '../src/lib/task-queue.ts';
import { editingBusy } from '../src/lib/editing-busy.ts';

const tick = () => new Promise((resolve) => setImmediate(resolve));

function harness(limit: number) {
  const timers: (() => void)[] = [];
  const run = createTaskQueue(limit, 20_000, { set: (fire) => timers.push(fire), clear: () => {} });
  const started: number[] = [];
  const finish: (() => void)[] = [];
  const add = (id: number) => run(() => new Promise<number>((resolve) => { started.push(id); finish[id] = () => resolve(id); }));
  return { timers, started, finish, add };
}

describe('the queue files are read in', () => {
  it('runs no more than its limit at once, in order', async () => {
    const { started, finish, add } = harness(6);
    const all = Array.from({ length: 8 }, (_, i) => add(i));
    await tick();
    assert.deepEqual(started, [0, 1, 2, 3, 4, 5]);
    finish[0]!();
    await all[0];
    await tick();
    assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 6]);
  });

  it('gives up the place of a task that takes too long, once', async () => {
    const { timers, started, finish, add } = harness(1);
    const first = add(0);
    void add(1);
    void add(2);
    await tick();
    timers[0]!();
    await tick();
    assert.deepEqual(started, [0, 1]);
    finish[0]!();
    assert.equal(await first, 0);
    await tick();
    assert.deepEqual(started, [0, 1]);
  });

  it('goes on after a task fails', async () => {
    const run = createTaskQueue(1, 20_000);
    const failed = run(() => Promise.reject(new Error('unreadable')));
    const next = run(async () => 'read');
    await assert.rejects(failed, /unreadable/);
    assert.equal(await next, 'read');
  });
});

describe('when background changes wait', () => {
  it('waits for typing, a canvas gesture or a dragged element', () => {
    const idle = { gesture: null, textEdit: null, dragging: false };
    assert.equal(editingBusy(idle), false);
    assert.equal(editingBusy({ ...idle, textEdit: {} }), true);
    assert.equal(editingBusy({ ...idle, gesture: {} }), true);
    assert.equal(editingBusy({ ...idle, dragging: true }), true);
  });
});
