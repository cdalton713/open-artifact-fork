import assert from 'node:assert/strict';
import { it } from 'node:test';
import { moreEdges } from '../src/scroll-edges.ts';

it('says which ends of a scroller hide something, and takes an end that is all but reached as reached', () => {
  const at = (scrollLeft: number, scrollWidth = 200) => moreEdges({ scrollLeft, scrollWidth, clientWidth: 100 });
  assert.deepEqual(at(0), { start: false, end: true });
  assert.deepEqual(at(1), { start: false, end: true });
  assert.deepEqual(at(1.2), { start: true, end: true });
  assert.deepEqual(at(97.9), { start: true, end: true });
  assert.deepEqual(at(98), { start: true, end: false });
  assert.deepEqual(at(98.6), { start: true, end: false });
  assert.deepEqual(at(0, 100), { start: false, end: false });
  assert.deepEqual(at(0, 102), { start: false, end: false });
});
