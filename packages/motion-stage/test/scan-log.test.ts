import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ScanLog } from '../src/runtime/scan-log.ts';

test('diagnostic draws limit repeat output independently for warnings and scene failures', () => {
  const log = new ScanLog();
  assert.equal(log.allows('log', 'quiet'), false);
  assert.equal(log.allows('info', 'quiet'), false);
  for (let i = 0; i <= 8; i++) {
    assert.equal(log.allows('warn', 'warning ' + i), i < 8);
    assert.equal(log.allows('warn', 'warning ' + i), false);
  }
  for (let i = 0; i <= 20; i++) assert.equal(log.allows('error', 'oops ' + i), i < 20);
  for (let i = 0; i <= 24; i++) {
    assert.equal(log.allows('error', 'scene shot' + i + ': first'), i < 24);
    assert.equal(log.allows('error', 'scene shot' + i + ': second'), false);
  }
});
