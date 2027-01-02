import assert from 'node:assert/strict';
import { it } from 'node:test';
import { suitsJpeg } from '../src/services/export/still-format.ts';

const opaque = () => new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]);

it('writes a large opaque still as a JPEG, and one with a see-through pixel as a PNG', () => {
  assert.equal(suitsJpeg(2_000_000, opaque), true);
  assert.equal(suitsJpeg(2_000_000, () => new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 254])), false);
});

it('keeps a PNG whose address is 1048576 characters or less', () => {
  const unread = () => assert.fail('a small still is not read');
  assert.equal(suitsJpeg(786_414, unread), false);
  assert.equal(suitsJpeg(786_417, opaque), true);
});
