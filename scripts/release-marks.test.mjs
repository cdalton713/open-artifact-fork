/**
 * `scripts/release-marks.mjs`: the marks a person sets on a release, as the published package.json says them.
 *
 * Run: node --test scripts/release-marks.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releaseMarks } from './release-marks.mjs';

const none = { importantSince: null, minDesktop: null };

test('no mark is no field; a mark is a release up to this one', () => {
  assert.deepEqual(releaseMarks('0.45.0', none), {});
  assert.deepEqual(releaseMarks('0.45.0', { importantSince: '0.44.2', minDesktop: null }), { importantSince: '0.44.2' });
  assert.deepEqual(releaseMarks('0.45.0', { importantSince: '0.45.0', minDesktop: '0.44.0' }), { importantSince: '0.45.0', requires: { desktop: '0.44.0' } });
});

test('a mark that is anything else stops the build', () => {
  for (const key of ['importantSince', 'minDesktop']) {
    for (const mark of ['0.45', 'v0.45.0', '0.45.0-rc.1', '', 45, true, undefined, {}]) assert.throws(() => releaseMarks('1.0.0', { ...none, [key]: mark }), new RegExp(`${key} is .*null or the version`), `${key}: ${JSON.stringify(mark)}`);
    assert.throws(() => releaseMarks('0.45.0', { ...none, [key]: '0.45.1' }), /newer than this release/);
    // 0.45.0 is not out yet when its pre-release is.
    assert.throws(() => releaseMarks('0.45.0-rc.0', { ...none, [key]: '0.45.0' }), /newer than this release/);
  }
  assert.throws(() => releaseMarks('0.45.0', { ...none, importantsince: '0.44.0' }), /unknown mark importantsince/);
});

test('the marks in the repository hold for the version here', async () => {
  const { default: pkg } = await import('../packages/daemon/package.json', { with: { type: 'json' } });
  releaseMarks(pkg.version);
});
