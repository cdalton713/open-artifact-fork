import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArtifactError } from '@openartifactsai/runtime';
import { READ_POLICY, createLoadReader, createReadTally, isAccessRefused, isServerFailure, spreadWait } from '../src/read-retries.ts';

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
