import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ArtifactError } from '@openartifactsai/runtime';
import { Revisions } from '../src/sync/revisions.ts';

it('ignores a slow read after another revision and after leaving the live view', async () => {
  const finishes: (() => void)[] = [];
  const seen: (string | null)[] = [];
  const changes = new Revisions(async (_path, hash, current) => {
    await new Promise<void>((resolve) => finishes.push(resolve));
    if (current()) seen.push(hash);
  }, () => {});
  const first = changes.update({ file: 'A' });
  const second = changes.update({ file: 'B' });
  finishes[1]!();
  await second;
  finishes[0]!();
  await first;
  assert.deepEqual(seen, ['B']);
  const last = changes.update({ file: 'A' });
  assert.deepEqual(changes.take(), { file: 'A' });
  finishes[2]!();
  await last;
  assert.deepEqual(seen, ['B']);
  assert.equal(changes.has('file'), false);
});

it('retries only failures, clearing the pending state after success', async () => {
  const seen: string[] = [];
  const status: string[] = [];
  let ready = false;
  const changes = new Revisions(async (path) => {
    seen.push(path);
    if (path === 'a' && !ready) throw new Error('busy');
  }, (state) => status.push(state));
  await changes.update({ a: 'x', b: 'y' });
  assert.equal(status.at(-1), 'failed');
  assert.ok(changes.has('a'));
  assert.equal(changes.has('b'), false);
  ready = true;
  await changes.retry();
  assert.deepEqual(seen, ['a', 'b', 'a']);
  assert.equal(status.at(-1), 'idle');
});

it('keeps reading a changed file for as long as the server fails, and gives up on one that is gone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let error = new ArtifactError('unavailable', 'HTTP 503');
  let reads = 0;
  let ready = false;
  const status: string[] = [];
  const changes = new Revisions(async () => {
    reads++;
    if (!ready) throw error;
  }, (state) => status.push(state));
  const pass = async (ms: number): Promise<void> => {
    t.mock.timers.tick(ms);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  await changes.update({ file: 'A' });
  for (const wait of [300, 600, 1000, 2000, 4000, 30_000, 30_000]) await pass(wait);
  assert.equal(reads, 8);
  assert.equal(status.at(-1), 'failed');
  ready = true;
  await pass(30_000);
  assert.equal(status.at(-1), 'idle');
  assert.equal(changes.has('file'), false);

  ready = false;
  error = new ArtifactError('not_found', 'No such file');
  reads = 0;
  await changes.update({ file: 'B' });
  for (const wait of [300, 600, 1000, 2000, 4000, 30_000, 30_000]) await pass(wait);
  assert.equal(reads, 6);
  assert.equal(status.at(-1), 'failed');
});
