import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import { trackReads, useFeedback } from '../src/services/save-feedback.ts';

function track(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  useFeedback.setState({ read: null });
  const calls: string[] = [];
  const reads = trackReads(async () => { calls.push('scan'); }, () => calls.push('resume'));
  return { ...reads, calls, notice: () => useFeedback.getState().read, wait: (ms: number) => t.mock.timers.tick(ms) };
}

describe('files the sync could not read', () => {
  it('wait for the sync while it is still reading them again', (t) => {
    const { reading, blocked, calls, notice, wait } = track(t);
    reading('project/deck.json', 'pending');
    reading('project/deck.json', 'retrying');
    assert.equal(notice(), 'failed');
    assert.equal(blocked(), true);
    wait(60_000);
    assert.deepEqual(calls, []);
    reading('project/deck.json', 'done');
    assert.equal(notice(), null);
    assert.equal(blocked(), false);
    assert.deepEqual(calls, ['resume']);
  });

  it('are looked for in a full read once the sync gave them up', (t) => {
    const { reading, blocked, calls, notice, wait } = track(t);
    reading('project/slides/s1.html', 'retrying');
    reading('project/slides/s1.html', 'failed', new Error('unavailable'));
    assert.equal(blocked(), false);
    wait(1999);
    assert.deepEqual(calls, []);
    wait(1);
    assert.deepEqual(calls, ['scan']);
    assert.equal(notice(), 'failed');
    reading('project/slides/s1.html', 'done');
    assert.equal(notice(), null);
  });
});
