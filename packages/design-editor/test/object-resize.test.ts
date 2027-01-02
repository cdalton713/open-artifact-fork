import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Canvas, CanvasNote } from '@openartifactsai/design-core';
import { objectMembers, objectsKeepRatio, resizeObjects } from '../src/lib/resize-rect.ts';

const still = { shift: false, alt: false };

function canvas(notes: Record<string, CanvasNote>, boards: Canvas['boards'] = {}): Canvas {
  return { v: 1, createdAt: '', pages: [], boards, order: Object.keys(boards), notes, designSystems: [] } as unknown as Canvas;
}

const members = (of: Canvas) => objectMembers(of, Object.keys(of.boards), Object.keys(of.notes), () => undefined);
const rect = (x: number, extra: Partial<CanvasNote> = {}): CanvasNote => ({ kind: 'rect', x, y: 0, w: 100, h: 50, ...extra });

describe('resizing several canvas objects', () => {
  it('stretches two rectangles along the dragged edge', () => {
    const before = canvas({ a: rect(0), b: rect(100) });
    assert.equal(objectsKeepRatio(before, members(before)), false);
    const after = resizeObjects(before, members(before), 'e', 200, 0, still);
    assert.deepEqual(after.notes.a, { kind: 'rect', x: 0, y: 0, w: 200, h: 50 });
    assert.deepEqual(after.notes.b, { kind: 'rect', x: 200, y: 0, w: 200, h: 50 });
  });

  it('keeps proportions for a locked shape, a turned object or a picture', () => {
    const locked: Record<string, CanvasNote>[] = [
      { a: rect(0, { keepRatio: true }), b: { kind: 'sticky', x: 100, y: 0, w: 100, h: 100 } as CanvasNote },
      { a: rect(0), b: rect(100, { rotate: 30 }) },
      { a: rect(0), b: { kind: 'image', x: 100, y: 0, w: 100, h: 100 } as CanvasNote },
      { a: rect(0, { w: 50, kind: 'oval' }) },
    ];
    for (const notes of locked) {
      assert.equal(objectsKeepRatio(canvas(notes), members(canvas(notes))), true);
    }
    const before = canvas({ a: rect(0, { keepRatio: true }), s: { kind: 'sticky', x: 100, y: 0, w: 100, h: 50 } });
    const after = resizeObjects(before, members(before), 'se', 200, 0, still);
    assert.deepEqual(after.notes.a, { kind: 'rect', keepRatio: true, x: 0, y: 0, w: 200, h: 100 });
    // A sticky only moves.
    assert.deepEqual(after.notes.s, { kind: 'sticky', x: 200, y: 0, w: 100, h: 50 });
  });

  it('moves a frameless artboard, stretches lines by their ends and stops at the first limit', () => {
    const boards = { 'A.dc.html': { x: 0, y: 0, w: 100, h: 100 }, 'B.dc.html': { x: 100, y: 0, w: 100, h: 100, frameless: true } };
    const before = canvas({ l: { kind: 'line', x: 0, y: 100, points: [[0, 0], [200, 100]] } }, boards);
    const after = resizeObjects(before, members(before), 'se', 200, 200, still);
    assert.deepEqual(after.boards['A.dc.html'], { x: 0, y: 0, w: 200, h: 200 });
    assert.deepEqual(after.boards['B.dc.html'], { x: 200, y: 0, w: 100, h: 100, frameless: true });
    assert.deepEqual(after.notes.l, { kind: 'line', x: 0, y: 200, points: [[0, 0], [400, 200]] });
    assert.equal(resizeObjects(before, members(before), 'e', -500, 0, still).boards['A.dc.html']!.w, 40);
  });

  it('leaves locked objects out, and grows about the middle with Alt', () => {
    const before = canvas({ a: rect(0), b: rect(100), c: rect(400, { locked: true }) });
    assert.deepEqual(members(before).map((member) => member.id), ['a', 'b']);
    const after = resizeObjects(before, members(before), 'e', 100, 0, { ...still, alt: true });
    assert.deepEqual([after.notes.a!.x, after.notes.a!.w, after.notes.b!.x, after.notes.b!.w], [-100, 200, 100, 200]);
    assert.equal(resizeObjects(before, members(before), 'e', 0, 0, still), before);
  });
});
