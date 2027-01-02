import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CanvasNote } from '@openartifactsai/design-core';
import { flipAnnotation, flipAnnotations, type FlipAxis, hasDrawing } from '../src/lib/flip-annotation.ts';

const flipped = (note: CanvasNote, axis: FlipAxis): CanvasNote => {
  const out = flipAnnotation(note, axis);
  assert.ok(out && 'note' in out);
  return out.note;
};
const arrow: CanvasNote = { kind: 'arrow', x: 0, y: 0, points: [[0, 0], [100, 50]] };

describe('mirroring canvas drawings', () => {
  it('swaps the ends of a straight line along the axis', () => {
    assert.deepEqual(flipped(arrow, 'x').points, [[100, 0], [0, 50]]);
    assert.deepEqual(flipped(arrow, 'y').points, [[0, 50], [100, 0]]);
  });

  it('toggles a shape and turns it the other way, and back again', () => {
    const shape: CanvasNote = { kind: 'rect', x: 0, y: 0, w: 10, h: 10, rotate: 30 };
    const once = flipped(shape, 'x');
    assert.equal(once.flipX, true);
    assert.equal(once.rotate, -30);
    assert.deepEqual(flipped(once, 'x'), shape);
    assert.equal(flipped({ ...shape, rotate: 180 }, 'y').rotate, 180);
  });

  it('bends a curved line the other way and keeps it where it is', () => {
    const bent: CanvasNote = { ...arrow, points: [[0, 0], [100, 0]], bendU: 0.5, bendV: -0.2 };
    const across = flipped(bent, 'x');
    assert.equal(across.bendV, 0.2);
    assert.deepEqual(across.points, [[100, 0], [0, 0]]);
    const over = flipped(bent, 'y');
    assert.equal(over.bendV, 0.2);
    assert.notEqual(over.points![0]![1], 0);
    assert.deepEqual(flipped(over, 'y').points, bent.points);
  });

  it('mirrors the points and nodes of a stroke', () => {
    const pen: CanvasNote = { kind: 'pen', x: 5, y: 5, points: [[0, 0], [10, 4], [30, 2]], nodes: [{ x: 0, y: 0, out: [3, 1] }, { x: 30, y: 2, in: [-2, 0] }] };
    const out = flipped(pen, 'x');
    assert.deepEqual(out.points, [[30, 0], [20, 4], [0, 2]]);
    assert.deepEqual(out.nodes, [{ x: 30, y: 0, out: [-3, 1] }, { x: 0, y: 2, in: [2, 0] }]);
  });

  it('says why some cannot be flipped, and when nothing would change', () => {
    assert.deepEqual(flipAnnotation({ x: 0, y: 0, text: 'a' }, 'x'), { refused: 'note' });
    assert.deepEqual(flipAnnotation({ kind: 'title1', x: 0, y: 0 }, 'x'), { refused: 'note' });
    assert.deepEqual(flipAnnotation({ kind: 'link', x: 0, y: 0 }, 'x'), { refused: 'link' });
    assert.deepEqual(flipAnnotation({ kind: 'pen', x: 0, y: 0, d: 'M0 0L1 1' }, 'x'), { refused: 'path' });
    assert.equal(flipAnnotation({ kind: 'section', x: 0, y: 0 }, 'x'), null);
    const level: CanvasNote = { kind: 'line', x: 0, y: 0, points: [[0, 0], [50, 0]] };
    assert.equal(flipAnnotation(level, 'y'), null);
    assert.equal(flipAnnotations([['l', level]], 'y').unchanged, true);
    const some = flipAnnotations([['a', arrow], ['s', { x: 0, y: 0 }]], 'x');
    assert.deepEqual([some.notes.length, some.refused, some.unchanged], [1, 'note', false]);
  });
});

describe('whether the selection holds a drawing', () => {
  it('counts what a flip can turn or refuse, and leaves sections out', () => {
    const notes = { s: { kind: 'section', x: 0, y: 0 }, r: { kind: 'rect', x: 0, y: 0 } } as const;
    assert.equal(hasDrawing(notes, ['s']), false);
    assert.equal(hasDrawing(notes, ['s', 'r']), true);
    assert.equal(hasDrawing(notes, ['gone']), false);
  });
});
