import assert from 'node:assert/strict';
import { it } from 'node:test';
import { whileRunning } from '../src/services/export/stopping.ts';

it('waits for the work of an export that goes on', async () => {
  assert.equal(await whileRunning(Promise.resolve(3), undefined), 3);
  assert.equal(await whileRunning(Promise.resolve(3), new AbortController().signal), 3);
  await assert.rejects(whileRunning(Promise.reject(new Error('broken')), new AbortController().signal), /broken/);
});

it('gives up what an export waits for as soon as it is stopped', async () => {
  const stop = new AbortController();
  const waiting = whileRunning(new Promise(() => {}), stop.signal);
  stop.abort(new Error('stopped'));
  await assert.rejects(waiting, /stopped/);
  await assert.rejects(whileRunning(new Promise(() => {}), stop.signal), /stopped/);
});
