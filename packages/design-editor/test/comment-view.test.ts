import { it } from 'node:test';
import assert from 'node:assert/strict';
import { atOffset, includesPoint, pageReference, sameSpot } from '../src/lib/comment-view.ts';
import { anchorHighlight, parseAnchor, pinWorld, resolveAnchor, serializeAnchor } from '../src/lib/comment-anchors.ts';

it('stores geometry in page pixels, detects real movement and includes edges', () => {
  const box = { x: 12, y: 31, w: 58, h: 40 };
  const shift = { x: 1.5, y: 74 };
  assert.deepEqual(atOffset(box, shift), { x: 13.5, y: 105, w: 58, h: 40 });
  assert.deepEqual(atOffset(atOffset(box, shift), shift, -1), box);
  assert.equal(sameSpot(box, { x: 12.28, y: 31.37 }), true);
  assert.equal(sameSpot(box, { x: 12.5, y: 31 }), false);
  assert.equal(sameSpot(box, { x: 12.4, y: 31.4 }), false);
  assert.equal(includesPoint(box, { x: 70, y: 71 }), true);
  assert.equal(includesPoint(box, { x: 70.1, y: 71 }), false);
});

it('recognizes page markers and follows the page after a scroll or resize', () => {
  for (const letter of 'vwyz') assert.ok(pageReference(letter + 'r0'.repeat(10)));
  for (const value of ['q' + 'a'.repeat(20), 'w' + 'b'.repeat(21), 'v' + 'E'.repeat(20)]) assert.equal(pageReference(value), false);
  const file = 'Forest.dc.html';
  const box = { x: 0.1, y: 0.4, w: 0.3, h: 0.1 };
  const anchor = parseAnchor(JSON.stringify({ kind: 'area', path: 'page-area:nth-of-type(1)', file, box }));
  assert.equal(anchor.kind, 'area');
  assert.deepEqual(parseAnchor(serializeAnchor(anchor)), anchor);
  const boards = { [file]: { x: 9, y: 21, w: 400, h: 280 } };
  const ctx = {
    boards, notes: {},
    noteRect() { throw new Error('not a note'); },
    content: () => ({ x: 0, y: 0, w: 400, h: 900 }),
    scroll: () => ({ x: 0, y: 250 }),
  };
  const resolved = resolveAnchor(anchor, { canvas: { boards, notes: {} }, model: () => null });
  assert.deepEqual(anchorHighlight(resolved, ctx), { x: 49, y: 131, w: 120, h: 90 });
  assert.deepEqual(pinWorld(resolved, ctx), { x: 169, y: 131 });
});
