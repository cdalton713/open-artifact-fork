/**
 * The inner shell's agent-activity polling (`client/shell.ts` `pollActivity`), in a vm with deterministic fake timers:
 * zero reads before a page asks, eight concurrent asks collapse into a single 10 s polling loop, superseded reads are
 * ignored, and polling stops when no agent is available.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { innerShell, json, turns } from './inner-shell-vm.ts';

function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; ms: number; fn: () => void }>();
  return {
    now: () => now,
    /** Pending timers with delay === ms (e.g. 10_000 for activity polling). */
    countAt: (ms: number) => [...timers.values()].filter((t) => t.ms === ms).length,
    timers: {
      setTimeout: (fn: () => void, ms = 0) => {
        const id = nextId++;
        timers.set(id, { at: now + ms, ms, fn });
        return id;
      },
      clearTimeout: (id: unknown) => {
        if (typeof id === 'number') timers.delete(id);
      },
    },
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, entry] = due;
        timers.delete(id);
        now = entry.at;
        entry.fn();
        await turns(4);
      }
      now = target;
    },
  };
}

describe('inner shell agent activity polling (client/shell.ts)', () => {
  it('makes zero /api/frame/activity reads when a page never asks', async () => {
    const clock = fakeClock();
    let reads = 0;
    const shell = await innerShell(
      {
        activity: () => {
          reads += 1;
          return json({ working: true });
        },
      },
      { session: { agent: { available: true, name: 'Turner' } }, timers: clock.timers },
    );

    await clock.advance(60_000);
    assert.equal(reads, 0);
    assert.deepEqual(
      shell.toPage.filter((m) => m?.__frame_agent_activity === true),
      [],
    );
    assert.equal(clock.countAt(10_000), 0);
  });

  it('collapses eight overlapping asks into one single 10 s polling loop and delivers working/idle transitions', async () => {
    const clock = fakeClock();
    const pending: Array<(res: Response) => void> = [];
    let reads = 0;
    const shell = await innerShell(
      {
        activity: () => {
          reads += 1;
          return new Promise<Response>((resolve) => pending.push(resolve));
        },
      },
      { session: { agent: { available: true, name: 'Turner' } }, timers: clock.timers },
    );

    const heard = () => shell.toPage.filter((m) => m?.__frame_agent_activity === true).map((m) => m.working);

    for (let i = 0; i < 8; i++) shell.page({ __frame_agent_activity_ask: true });
    await turns(2);
    assert.equal(reads, 8);

    // Earlier overlapping reads finish first and must be ignored (no notifications, no duplicate timers).
    for (let i = 0; i < 7; i++) {
      pending[i]!(json({ working: false }));
      await turns(2);
    }
    assert.deepEqual(heard(), [], 'superseded reads do not notify the page');
    assert.equal(clock.countAt(10_000), 0, 'superseded reads do not arm timers');

    // Only the latest read settles, notifies the page, and arms a single 10 s poll.
    pending[7]!(json({ working: true }));
    await turns(4);
    assert.deepEqual(heard(), [true]);
    assert.equal(clock.countAt(10_000), 1, 'exactly one 10 s timer is armed');

    // Asks past the cap of 8 do not start extra reads.
    shell.page({ __frame_agent_activity_ask: true });
    await turns(2);
    assert.equal(reads, 8);

    // Over 25 s (2.5 × 10 s), only two scheduled reads fire.
    const before = reads;
    await clock.advance(10_000);
    assert.equal(reads, before + 1);
    pending.at(-1)!(json({ working: true }));
    await turns(4);
    assert.deepEqual(heard(), [true], 'unchanged working state does not re-emit');

    await clock.advance(10_000);
    assert.equal(reads, before + 2);
    pending.at(-1)!(json({ working: false }));
    await turns(4);
    assert.deepEqual(heard(), [true, false]);
    assert.equal(clock.countAt(10_000), 1);

    await clock.advance(5_000);
    assert.equal(reads, before + 2, 'no extra poll before next 10 s tick');
  });

  it('does not re-arm polling when no agent is available', async () => {
    const clock = fakeClock();
    let reads = 0;
    const shell = await innerShell(
      {
        activity: () => {
          reads += 1;
          return json({ working: false });
        },
      },
      { session: { agent: { available: false, name: null } }, timers: clock.timers },
    );

    shell.page({ __frame_agent_activity_ask: true });
    await turns(4);
    assert.equal(reads, 1);
    assert.equal(clock.countAt(10_000), 0);
    await clock.advance(30_000);
    assert.equal(reads, 1);
  });
});
