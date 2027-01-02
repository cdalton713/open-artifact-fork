import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArtifactError } from '@openartifactsai/runtime';
import { READ_POLICY, createLoadReader, createReadTally, isAccessRefused, isServerFailure, spreadWait, createRereads } from '../src/read-retries.ts';

describe('load read retries', () => {
  it('retries what the server failed or the network dropped, nothing else', () => {
    assert.equal(isServerFailure(new ArtifactError('unavailable', 'HTTP 503')), true);
    assert.equal(isServerFailure(new ArtifactError('unavailable', 'Failed to fetch')), true);
    assert.equal(isServerFailure(new TypeError('Failed to fetch')), true);
    assert.equal(isServerFailure(new ArtifactError('unavailable', 'HTTP 400')), false);
    assert.equal(isServerFailure(new ArtifactError('not_found', 'HTTP 404')), false);
    assert.equal(isServerFailure(new ArtifactError('not_writer', 'no')), false);
    assert.equal(isServerFailure(new Error('parse')), false);
  });

  it('tells a refused access', () => {
    assert.equal(isAccessRefused(new ArtifactError('not_writer', 'no')), true);
    assert.equal(isAccessRefused(new ArtifactError('not_granted', 'no')), true);
    assert.equal(isAccessRefused(new ArtifactError('unavailable', 'HTTP 401')), true);
    assert.equal(isAccessRefused(new ArtifactError('unavailable', 'HTTP 503')), false);
    assert.equal(isAccessRefused(new TypeError('x')), false);
  });

  it('spreads each wait between half and all of its step', () => {
    assert.deepEqual(READ_POLICY.retryWaits, [250, 500, 1000, 2000, 4000]);
    assert.equal(spreadWait(1000, 0), 500);
    assert.equal(spreadWait(1000, 0.5), 750);
    assert.equal(spreadWait(4000, 0.999), 3998);
  });

  it('gives up only with more files retrying than reads at once and half the latest reads failed', () => {
    const tally = createReadTally({ ...READ_POLICY, concurrency: 2, window: 4 });
    tally.note(false);
    tally.note(true);
    assert.equal(tally.hopeless(3, 0), true, '1 of 2 failed');
    assert.equal(tally.hopeless(2, 0), false, 'no more retrying than read at once');
    assert.equal(tally.hopeless(3, 1), false, 'a read in flight counts');
    tally.note(false);
    tally.note(false);
    tally.note(false);
    // The failure left the window of four.
    assert.equal(tally.hopeless(9, 0), false);
  });

  it('starts no read once the load has ended', async () => {
    const reader = createLoadReader({ policy: { ...READ_POLICY, concurrency: 1 } });
    let release!: () => void;
    const first = reader.run('a', () => new Promise<string>((resolve) => (release = () => resolve('a'))));
    let started = false;
    const second = reader.run('b', async () => {
      started = true;
      return 'b';
    });
    reader.end(new Error('stop'));
    release();
    assert.equal(await first, 'a');
    await assert.rejects(second, /b: not read/);
    assert.equal(started, false);
  });
});

describe('reading changed files again', () => {
  const refused = new ArtifactError('unavailable', 'HTTP 403');
  const broken = new ArtifactError('unavailable', 'HTTP 503');
  const down = new TypeError('Failed to fetch');

  function harness() {
    const timers = new Map<number, { run: () => void; ms: number }>();
    let next = 0;
    let online = true;
    const read: string[] = [];
    const abandoned: string[] = [];
    const rereads = createRereads({
      read: (paths) => void read.push(...paths),
      abandoned: (paths) => void abandoned.push(...paths),
      online: () => online,
      timers: {
        set(run, ms) {
          timers.set(++next, { run, ms });
          return next;
        },
        clear: (handle) => void timers.delete(handle as number),
      },
    });
    /** Runs the one timer there is; answers its wait. */
    const tick = (): number => {
      assert.equal(timers.size, 1);
      const [[handle, { run, ms }]] = [...timers] as [[number, { run: () => void; ms: number }]];
      timers.delete(handle);
      run();
      return ms;
    };
    return { rereads, read, abandoned, timers, tick, goOffline: () => (online = false) };
  }

  /** Fails `path` until it is given up; answers the waits. */
  function waitsOf(error: Error, tookMs = 0, most = 1000): { waits: number[]; gaveUp: boolean } {
    const { rereads, tick } = harness();
    const waits: number[] = [];
    while (waits.length < most && rereads.failed('a', error, tookMs)) waits.push(tick());
    return { waits, gaveUp: waits.length < most };
  }

  it('goes through the waits once after a refusal', () => {
    assert.deepEqual(waitsOf(refused), { waits: [150, 300, 600, 1000, 2000, 2000, 2000, 2000, 2000, 2000, 2000, 2000], gaveUp: true });
  });

  it('tries four more times after a server failure and not at all when the file is not there', () => {
    assert.deepEqual(waitsOf(broken).waits, [150, 300, 600, 1000]);
    assert.deepEqual(waitsOf(new ArtifactError('not_found', 'gone')).waits, []);
  });

  it('keeps trying through an outage for six minutes', () => {
    const { waits, gaveUp } = waitsOf(down);
    assert.equal(gaveUp, true);
    assert.equal(waits.at(-1), 2000);
    const spent = waits.reduce((sum, wait) => sum + wait, 0);
    assert.ok(spent < 360_000 && spent + 2000 >= 360_000, String(spent));
  });

  it('gives up after a third read of a minute, and counts nothing while the browser is offline', () => {
    assert.equal(waitsOf(new DOMException('slow', 'TimeoutError'), 60_000).waits.length, 2);
    const { rereads, tick, goOffline } = harness();
    goOffline();
    for (let i = 0; i < 1000; i++) {
      assert.equal(rereads.failed('a', down, 60_000), true);
      tick();
    }
  });

  it('lets one file try for the others and reads them once it got through', () => {
    const { rereads, read, tick, timers } = harness();
    for (const path of ['a', 'b', 'c']) assert.equal(rereads.failed(path, down, 5), true);
    tick();
    assert.deepEqual(read, ['a']);
    rereads.settled('a');
    assert.deepEqual(read, ['a', 'b', 'c']);
    assert.equal(timers.size, 0);
  });

  it('reads the others too when the answer is an error', () => {
    const { rereads, read } = harness();
    rereads.failed('a', down, 5);
    rereads.failed('b', down, 5);
    assert.equal(rereads.failed('a', broken, 5), true);
    assert.deepEqual(read, ['b']);
  });

  it('tells which files an outage left unread, and starts over once something was read', () => {
    const { rereads, abandoned, tick } = harness();
    rereads.failed('a', down, 0);
    rereads.failed('b', down, 0);
    do tick();
    while (rereads.failed('a', down, 0));
    assert.deepEqual(abandoned, ['b']);
    assert.equal(rereads.failed('b', down, 0), false);
    rereads.settled('a');
    assert.equal(rereads.failed('b', down, 0), true);
  });

  it('starts the tries of a file over when it changes again', () => {
    const { rereads, tick } = harness();
    while (rereads.failed('a', refused, 0)) tick();
    rereads.renew('a');
    assert.equal(rereads.failed('a', refused, 0), true);
    assert.equal(tick(), 150);
  });
});
