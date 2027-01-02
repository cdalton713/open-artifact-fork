import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignDepth, type Stack } from '../src/runtime/layers/stacking.ts';
import { takeTurns } from '../src/runtime/layers/turns.ts';
import { spacingRule, type LineFit } from '../src/runtime/retouch/wrap.ts';

interface Part {
  stack: Stack;
  art: boolean;
  rank?: number;
  up: Part | null;
}
const part = (up: Part | null, level = 0, inline = false): Part =>
  ({ art: false, up, stack: { grid: false, context: level !== 0, level, raised: !inline, inline, space: inline } });

test('stacking contexts enclose z-indices while ordinary lines retain reading order', () => {
  const low = part(null, 1);
  const raised = part(low, 100);
  const high = part(null, 2);
  const line1 = part(high, 0, true);
  const line2 = part(high, 0, true);
  const cover = part(high);
  const all = [low, raised, high, line1, line2, cover];
  assignDepth(all);
  assert.deepEqual(all.map((item) => item.rank), [5, 4, 3, 1, 2, 0]);
});

test('a rotating line can vanish and move slightly, but two solid lines cannot stand at once', () => {
  const a = { x: 10, y: 20, w: 100, h: 30 };
  const b = { x: 100, y: 20, w: 80, h: 30 };
  assert.equal(takeTurns([[], [a], [], [b]]), true);
  assert.equal(takeTurns([[], [a, b], [b]]), false);
  assert.equal(takeTurns([[a], [{ ...b, x: 110 }]]), false);
  assert.equal(takeTurns([[], []]), false);
});

test('a new width preserves the anchor and surrounding layout, including percentage transforms', () => {
  const fit: LineFit = { width: 240, minimum: 60, anchor: 0.5, shift: 0, margins: [10, 15], row: false, single: true };
  assert.equal(spacingRule(fit, 0.5, 120), 'margin-left:70px!important;margin-right:75px!important;text-align:center!important;');
  assert.match(spacingRule({ ...fit, shift: -0.5 }, 0.5, 120), /margin-left:10px!important/);
  assert.equal(spacingRule({ ...fit, margins: null, row: true, single: false }, 1, 300), 'flex:none!important;');
});
