import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AWAITED_AT_ONCE, createStillQueue, STILLS_AT_ONCE, STILLS_WHILE_WORKING } from '../src/lib/still-queue.ts';

/** A queue on a clock of its own, and pictures that are done when told. */
function queueOnClock() {
  let now = 0;
  const timers = new Set<{ at: number; run: () => void }>();
  const state = { held: false, working: false };
  const begun: string[] = [];
  const finish = new Map<string, () => void>();
  const queue = createStillQueue({
    now: () => now,
    later(run, ms) {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    held: () => state.held,
    working: () => state.working,
  });
  return {
    state,
    begun,
    join: (name: string, awaited = false) =>
      queue.join(() => {
        begun.push(name);
        return new Promise((resolve) => finish.set(name, resolve));
      }, awaited),
    async done(name: string) {
      finish.get(name)!();
      await new Promise((resolve) => setImmediate(resolve));
    },
    pass(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers.delete(next);
        now = Math.max(now, next.at);
        next.run();
      }
      now = end;
    },
  };
}

const names = (count: number): string[] => Array.from({ length: count }, (_, i) => `p${i}`);

describe('stills nobody waits for', () => {
  it('begin 1000 ms after the first is asked for, and then one every 300 ms', () => {
    const { join, pass, begun } = queueOnClock();
    names(3).forEach((name) => join(name));
    pass(999);
    assert.deepEqual(begun, []);
    pass(1);
    assert.deepEqual(begun, ['p0']);
    pass(299);
    assert.equal(begun.length, 1);
    pass(1);
    assert.equal(begun.length, 2);
    pass(300);
    assert.equal(begun.length, 3);
  });

  it('are at most 8 at once, and 2 while the person is doing something', async () => {
    const { state, join, pass, done, begun } = queueOnClock();
    names(20).forEach((name) => join(name));
    state.working = true;
    pass(10_000);
    assert.equal(begun.length, STILLS_WHILE_WORKING);
    assert.equal(STILLS_WHILE_WORKING, 2);
    state.working = false;
    pass(10_000);
    assert.equal(begun.length, STILLS_AT_ONCE);
    assert.equal(STILLS_AT_ONCE, 8);
    await done('p0');
    pass(300);
    assert.equal(begun.length, 9);
  });

  it('stop while held, and go on afterwards', () => {
    const { state, join, pass, begun } = queueOnClock();
    state.held = true;
    names(2).forEach((name) => join(name));
    pass(60_000);
    assert.deepEqual(begun, []);
    state.held = false;
    pass(600);
    assert.deepEqual(begun, ['p0', 'p1']);
  });

  it('give up their turn until it has come', () => {
    const { join, pass, begun } = queueOnClock();
    const first = join('p0');
    const second = join('p1');
    pass(1000);
    assert.equal(first.leave(), false);
    assert.equal(second.leave(), true);
    pass(1000);
    assert.deepEqual(begun, ['p0']);
  });
});

describe('stills something waits for', () => {
  it('begin at once, held or not, 4 together', async () => {
    const { state, join, done, begun } = queueOnClock();
    state.held = true;
    names(6).forEach((name) => join(name, true));
    assert.equal(begun.length, AWAITED_AT_ONCE);
    assert.equal(AWAITED_AT_ONCE, 4);
    await done('p1');
    assert.deepEqual(begun, names(5));
  });

  it('can be one that was taking its turn, and that keeps it', () => {
    const { state, join, begun } = queueOnClock();
    state.held = true;
    join('p0');
    const wanted = join('p1');
    wanted.hurry();
    assert.deepEqual(begun, ['p1']);
    names(4).forEach((name) => join(`more ${name}`, true));
    const late = join('late');
    late.hurry();
    assert.equal(late.leave(), false);
  });
});
