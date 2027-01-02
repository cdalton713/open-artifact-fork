import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runOnceUncovered } from '../src/page/uncover.ts';

/** Frames run one by one; `coveredFor` checks after the first report something in the way. */
function play(coveredFor: number) {
  const queue: (() => void)[] = [];
  const log = { escapes: [] as number[], runs: 0, frames: 0, cancelled: 0 };
  let checks = 0;
  const cancel = runOnceUncovered({
    covered: () => checks++ < coveredFor,
    escape: () => void log.escapes.push(log.frames),
    run: () => void (log.runs += 1),
    soon: (task) => void queue.push(task),
    nextFrame: (task) => {
      queue.push(task);
      return queue.length;
    },
    cancelFrame: () => void (log.cancelled += 1),
  });
  const step = (): boolean => {
    const task = queue.shift();
    if (!task) return false;
    task();
    log.frames += 1;
    return true;
  };
  return { log, cancel, step, drain: () => { while (step()); } };
}

describe('opening past an overlay', () => {
  it('runs at once when nothing is in the way', () => {
    const { log } = play(0);
    assert.equal(log.runs, 1);
    assert.deepEqual(log.escapes, []);
  });

  it('sends Escape and runs as soon as the overlay is gone', () => {
    const { log, drain } = play(3);
    assert.equal(log.runs, 0);
    drain();
    assert.equal(log.runs, 1);
    assert.deepEqual(log.escapes, [0]);
  });

  it('runs after what the overlay does as it closes', () => {
    const tasks: (() => void)[] = [];
    const order: string[] = [];
    let open = true;
    runOnceUncovered({
      covered: () => open,
      escape: () => void tasks.push(() => {
        open = false;
        tasks.push(() => void order.push('focus given back'));
      }),
      run: () => void order.push('run'),
      soon: (task) => void tasks.push(task),
      nextFrame: () => 0,
      cancelFrame: () => undefined,
    });
    for (let task = tasks.shift(); task; task = tasks.shift()) task();
    assert.deepEqual(order, ['focus given back', 'run']);
  });

  it('repeats Escape every six frames for a while, then gives up after forty tries', () => {
    const { log, drain } = play(Infinity);
    drain();
    assert.deepEqual(log.escapes, [0, 6, 12, 18]);
    assert.equal(log.frames, 40);
    assert.equal(log.runs, 0);
  });

  it('stops when given up', () => {
    const { log, cancel, step, drain } = play(5);
    step();
    cancel();
    drain();
    assert.equal(log.runs, 0);
    assert.equal(log.cancelled, 1);
  });
});
