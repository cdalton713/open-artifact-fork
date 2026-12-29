import { it } from 'node:test';
import assert from 'node:assert/strict';
import { starterTips } from '../src/lib/starter-tips.ts';

it('shows the full starter tips by default, with device and permission filters on shared designs', () => {
  assert.deepEqual(starterTips(false, true), starterTips(false, false));
  assert.equal(starterTips(false, true).length, 9);
  assert.equal(starterTips(true, true).length, 7);
  const shared = starterTips(false, true, true);
  assert.equal(shared.length, 8);
  assert.ok(shared.some(line => line.includes('@')));
  const limited = starterTips(true, false, true);
  assert.equal(limited.length, 4);
  assert.ok(limited.every(line => !/image|invite|@|share|double-click/i.test(line)));
});
