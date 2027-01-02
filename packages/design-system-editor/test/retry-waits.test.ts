import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArtifactError } from '@openartifactsai/runtime';
import { mayPassLater, retryWait } from '../src/sync/retry-waits.ts';

describe('trying again after a failure', () => {
  it('starts quickly, slows down to every 30 s and never ends', () => {
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 500].map(retryWait), [200, 2000, 5000, 10_000, 20_000, 30_000, 30_000, 30_000]);
  });

  it('stops only for a save the server would refuse again', () => {
    for (const code of ['unavailable', 'conflict'] as const) assert.ok(mayPassLater(new ArtifactError(code, 'no')), code);
    assert.ok(mayPassLater(new TypeError('Failed to fetch')));
    for (const code of ['invalid', 'not_found'] as const) assert.equal(mayPassLater(new ArtifactError(code, 'no')), false, code);
  });
});
