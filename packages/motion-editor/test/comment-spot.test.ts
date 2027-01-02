import assert from 'node:assert/strict';
import test from 'node:test';
import { centerSpot, describeSpot, stepSpot } from '../src/comments/spot.ts';
import { stretchText } from '../src/comments/stage-focus.ts';

test('a picked spot and a drawn area say where they are on the picture', () => {
  assert.equal(describeSpot(centerSpot), 'Spot 50% across and 50% down');
  const area = stepSpot(centerSpot, 'ArrowRight', true)!;
  assert.equal(describeSpot(area), 'Area 5% wide and 5% tall, from 50% across and 50% down');
});

test('the keyboard chip names the stretch marked so far', () => {
  assert.equal(stretchText(2, 2), null);
  assert.equal(stretchText(5, 1), '0:01\u20130:05');
  assert.equal(stretchText(1.2, 1.7), '0:01.2\u20130:01.7');
});
