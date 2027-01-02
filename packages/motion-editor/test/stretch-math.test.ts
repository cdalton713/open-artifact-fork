import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { pinOverCards } from '../src/comments/timeline-place.ts';
import { draggedStretch, keepWithin, sameMoment, stretchBetween, stretchUnder, worthOffering } from '../src/timeline/stretch-math.ts';

describe('selecting a stretch on the scene cards', () => {
  it('starts once the drag has gone a few pixels, either way', () => {
    assert.equal(draggedStretch(2, 2.1, 5), null);
    assert.deepEqual(draggedStretch(2, 3, 6), { from: 2, to: 3 });
    assert.deepEqual(draggedStretch(2, 1, -40), { from: 1, to: 2 });
    assert.deepEqual(stretchBetween(4, 1), { from: 1, to: 4 });
  });

  it('is offered only when wide enough to see and long enough to comment on', () => {
    assert.equal(worthOffering({ from: 1, to: 2 }, 100, null), true);
    assert.equal(worthOffering({ from: 1, to: 1.1 }, 100, null), false, 'shorter than a comment\'s stretch');
    assert.equal(worthOffering({ from: 1, to: 2 }, 5, null), false, 'five pixels of a long film');
  });

  it('tells a rest from a step of one frame', () => {
    assert.equal(sameMoment(1, 1.01, 30), true);
    assert.equal(sameMoment(1, 1 + 1 / 30, 30), false);
  });

  it('opens the comment whose stretch was pressed: the open one, then an unresolved one', () => {
    const marks = [{ id: 'moment', from: 0.3, to: null }, { id: 'done', from: 0.2, to: 0.5 }, { id: 'todo', from: 0.3, to: 0.6 }];
    const open = new Set(['moment', 'todo']);
    assert.equal(stretchUnder(marks, 0.4, null, open)?.id, 'todo');
    assert.equal(stretchUnder(marks, 0.4, 'done', open)?.id, 'done');
    assert.equal(stretchUnder(marks, 0.25, null, open)?.id, 'done');
    assert.equal(stretchUnder(marks, 0.7, null, open), null);
  });

  it('keeps its buttons inside the part of the timeline in view', () => {
    assert.equal(keepWithin(500, 100, 1000), 500);
    assert.equal(keepWithin(20, 100, 1000), 100);
    assert.equal(keepWithin(990, 100, 1000), 900);
    assert.equal(keepWithin(20, 100, 150), 75);
  });

  it('puts a comment being written over its moment, its card opening upward', () => {
    const cards = { left: 10, right: 1010, top: 700 };
    assert.deepEqual(pinOverCards(0.5, cards, { left: 10, right: 1010 }), { left: 512, top: 654, flip: false, up: true });
    assert.equal(pinOverCards(1, cards, { left: 10, right: 1010 }).left, 974);
    assert.equal(pinOverCards(0, { ...cards, left: -990 }, { left: 10, right: 1010 }).left, 10, 'scrolled out of view');
  });
});
