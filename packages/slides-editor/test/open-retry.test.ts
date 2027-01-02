import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { openWithRetry, useReopening } from '../src/services/open-retry.ts';
import { useDeck } from '../src/state/deck.ts';

describe('opening again after a failure', () => {
  const shown = () => {
    const { status, error } = useDeck.getState();
    return { status, error, trying: useReopening.getState().trying };
  };
  /** An opening whose attempts end when the test says so. */
  const attempts = () => {
    const ends: { ok(): void; fail(error: Error): void }[] = [];
    const retry = openWithRetry(() => new Promise<void>((resolve, reject) => {
      ends.push({ ok: () => { useDeck.setState({ status: 'ready', error: null }); resolve(); }, fail: reject });
    }));
    return { ends, retry };
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const page = globalThis as { window?: unknown };

  beforeEach(() => {
    page.window = new EventTarget();
    useDeck.setState({ status: 'loading', error: null });
  });
  afterEach(() => {
    delete page.window;
  });

  it('leaves the reason up while it tries, and takes one press at a time', async () => {
    const { ends, retry } = attempts();
    retry();
    assert.deepEqual(shown(), { status: 'loading', error: null, trying: false });
    ends[0]!.fail(new Error('Refused'));
    await settle();
    assert.deepEqual(shown(), { status: 'error', error: 'Refused', trying: false });
    retry();
    retry();
    assert.equal(ends.length, 2);
    assert.deepEqual(shown(), { status: 'error', error: 'Refused', trying: true });
    ends[1]!.fail(new Error('Refused again'));
    await settle();
    assert.deepEqual(shown(), { status: 'error', error: 'Refused again', trying: false });
    retry();
    ends[2]!.ok();
    await settle();
    assert.deepEqual(shown(), { status: 'ready', error: null, trying: false });
    retry();
    assert.equal(ends.length, 3);
  });

  it('leaves it up when it tries by itself', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { ends, retry } = attempts();
    retry();
    ends[0]!.fail(new Error('HTTP 429'));
    await settle();
    t.mock.timers.tick(2000);
    assert.equal(ends.length, 2);
    assert.deepEqual(shown(), { status: 'error', error: 'HTTP 429', trying: true });
    ends[1]!.ok();
    await settle();
    assert.equal(shown().status, 'ready');
  });
});
