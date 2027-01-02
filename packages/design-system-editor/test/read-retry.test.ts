import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createFileReader, READ_RETRY_DELAYS_MS } from '../src/sync/read-retry.ts';

class ServerDown extends Error {}
const transient = (error: unknown): boolean => error instanceof ServerDown;

describe('createFileReader', () => {
  it('retries a server failure after half to all of each delay, then succeeds', async () => {
    const waits: number[] = [];
    const read = createFileReader({ transient, wait: async (ms) => void waits.push(ms), random: () => 0.5 });
    let calls = 0;
    const text = await read(async () => {
      calls++;
      if (calls < 3) throw new ServerDown();
      return 'ok';
    });
    assert.equal(text, 'ok');
    assert.equal(calls, 3);
    assert.deepEqual(waits, [187.5, 375]);
  });

  it('gives up after the last delay', async () => {
    const waits: number[] = [];
    const read = createFileReader({ transient, wait: async (ms) => void waits.push(ms), random: () => 0 });
    let calls = 0;
    await assert.rejects(read(async () => {
      calls++;
      throw new ServerDown();
    }), ServerDown);
    assert.equal(calls, READ_RETRY_DELAYS_MS.length + 1);
    assert.deepEqual(waits, READ_RETRY_DELAYS_MS.map((ms) => ms / 2));
  });

  it('does not retry other failures', async () => {
    const read = createFileReader({ transient, wait: async () => assert.fail('no wait') });
    let calls = 0;
    await assert.rejects(read(async () => {
      calls++;
      throw new Error('not found');
    }), /not found/);
    assert.equal(calls, 1);
  });

  it('runs at most `limit` reads at once', async () => {
    const read = createFileReader({ transient, limit: 2 });
    let running = 0;
    let most = 0;
    const one = async (): Promise<number> => {
      running++;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return 1;
    };
    const results = await Promise.all(Array.from({ length: 7 }, () => read(one)));
    assert.equal(results.length, 7);
    assert.equal(most, 2);
  });

  it('stops retrying when more files wait to retry than may run and most recent reads failed', async () => {
    let waits = 0;
    const read = createFileReader({ transient, limit: 2, wait: async () => void waits++ });
    const failing = Array.from({ length: 6 }, () => read(async () => {
      throw new ServerDown();
    }));
    const settled = await Promise.allSettled(failing);
    assert.ok(settled.every((result) => result.status === 'rejected'));
    // Without giving up each read would wait five times.
    assert.ok(waits < 6 * READ_RETRY_DELAYS_MS.length, `waited ${waits} times`);
  });
});
