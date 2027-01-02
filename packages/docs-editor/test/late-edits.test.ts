import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DocVersion } from '@openartifactsai/runtime/doc-api';
import { lateVersion, suggestedAt, worthTelling } from '../src/offline/late-edits.ts';

const HOUR = 3_600_000;
const now = Date.UTC(2031, 5, 1, 12);

describe('others’ offline edits that come late', () => {
  it('are told of when they are an hour old and the person wrote here since', () => {
    assert.equal(worthTelling(now - 2 * HOUR, now - HOUR / 2, now), true);
    assert.equal(worthTelling(now - HOUR, now, now), true);
    assert.equal(worthTelling(now - HOUR + 1, now, now), false, 'made less than an hour ago');
    assert.equal(worthTelling(now - 2 * HOUR, now - 3 * HOUR, now), false, 'made after the person last wrote');
    assert.equal(worthTelling(now - 2 * HOUR, 0, now), false, 'the person never wrote here');
  });

  it('are found among the versions by when they were made, with whose they are', () => {
    const version = (rev: number, user: string, more: Partial<DocVersion> = {}): DocVersion => ({ rev, by: 'human', user, at: new Date(now).toISOString(), ...more });
    const versions = [version(9, 'ana'), version(8, 'ben', { name: 'Ben', typedOffline: [5, 7] }), version(7, 'ana', { typedOffline: [1, 2] }), version(6, 'cy', { typedOffline: [3, 4] })];
    assert.deepEqual(lateVersion(versions, 5, 'ana'), { version: versions[1], name: 'Ben' });
    assert.equal(lateVersion(versions, 1, 'ana'), null, 'the person’s own, from another window');
    assert.deepEqual(lateVersion(versions, 3, 'ana'), { version: versions[3] }, 'a name not known');
    assert.equal(lateVersion(versions, 6, 'ana'), null);
  });

  it('date the suggestions saved with them, within 15 seconds', () => {
    const late = { ben: { madeAt: now - 2 * HOUR, savedAt: now } };
    const at = (ms: number) => new Date(now + ms).toISOString();
    assert.equal(suggestedAt('ben', at(15_000), late), at(-2 * HOUR));
    assert.equal(suggestedAt('ben', at(-15_000), late), at(-2 * HOUR));
    assert.equal(suggestedAt('ben', at(15_001), late), at(15_001));
    assert.equal(suggestedAt('ana', at(0), late), at(0));
  });
});
