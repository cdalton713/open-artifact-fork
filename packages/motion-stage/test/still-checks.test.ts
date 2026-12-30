import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StillChecks } from '../src/tools/still-checks.ts';

test('a reading pass is paid once and the first draw stops influencing the estimate', () => {
  const sheet = new StillChecks(true);
  assert.ok(sheet.include(82_000, 10));
  sheet.record(3500);
  assert.ok(sheet.include(86_000, 6));
  sheet.record(2000);
  assert.ok(sheet.include(88_000, 5));
  sheet.record(1800);
  assert.ok(sheet.include(90_050, 3));
  assert.equal(sheet.include(90_051, 3), false);
  assert.equal(sheet.include(90_200, 1), false);
});

test('without a final scan the check has 18 seconds more', () => {
  for (const [scan, limit] of [[true, 92_000], [false, 110_000]] as const) {
    const sheet = new StillChecks(scan);
    assert.ok(sheet.include(limit - 1000, 1));
    sheet.record(250);
    assert.ok(sheet.include(limit, 1));
    assert.equal(sheet.include(limit + 1, 1), false);
  }
});
