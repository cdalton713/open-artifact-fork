import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, nodeAt, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { HANDLES, holdsPoint } from '../src/components/stage/geometry.ts';
import { fitContent } from '../src/lib/fit-content.ts';
import { grabEdges, handlesFor, isSmall } from '../src/lib/selection-frame.ts';

const box = { x: 100, y: 100, w: 400, h: 200 };

describe('the edges of a selection box', () => {
  it('can all be dragged when what lies on them is large', () => {
    assert.deepEqual(grabEdges(box, [{ x: 100, y: 100, w: 150, h: 200 }, { x: 300, y: 150, w: 200, h: 50 }], 1), ['n', 'e', 's', 'w']);
  });

  it('leave a thin object on them free to be pressed', () => {
    assert.deepEqual(grabEdges(box, [box, { x: 100, y: 298, w: 400, h: 2 }], 1), ['n', 'e', 'w']);
    assert.deepEqual(grabEdges(box, [box, { x: 495, y: 100, w: 5, h: 200 }], 1), ['n', 's', 'w']);
    // Away from the edge it is in nobody's way.
    assert.deepEqual(grabEdges(box, [box, { x: 100, y: 200, w: 400, h: 2 }], 1), ['n', 'e', 's', 'w']);
  });

  it('count thinness on the screen, at the zoom of the stage', () => {
    const strip = { x: 100, y: 290, w: 400, h: 10 };
    assert.deepEqual(grabEdges(box, [strip], 1), ['n', 'e', 'w']);
    assert.deepEqual(grabEdges(box, [strip], 2), ['n', 'e', 's', 'w']);
  });

  it('keep clear of the arrowheads beside a line', () => {
    const line = { points: [[100, 112], [500, 112]] as const, reach: 0 };
    assert.deepEqual(grabEdges(box, [line], 1), ['n', 'e', 's', 'w']);
    assert.deepEqual(grabEdges(box, [{ ...line, reach: 12 }], 1), ['e', 's', 'w']);
  });

  it('go when they are too short to be told from their handles', () => {
    assert.deepEqual(grabEdges({ x: 0, y: 0, w: 20, h: 100 }, [], 1), ['e', 'w']);
    assert.deepEqual(grabEdges({ x: 0, y: 0, w: 20, h: 100 }, [], 2), ['n', 'e', 's', 'w']);
    assert.deepEqual(grabEdges({ x: 0, y: 0, w: 20, h: 100 }, [], 0.2), []);
  });

  it('a box with no height only has the handles that change its width', () => {
    const ids = (size: { w: number; h: number }): string[] => handlesFor(HANDLES, size).map((handle) => handle.id);
    assert.equal(ids({ w: 10, h: 10 }).length, 8);
    assert.deepEqual(ids({ w: 300, h: 0 }).sort(), ['e', 'w']);
    assert.deepEqual(ids({ w: 0, h: 300 }).sort(), ['n', 's']);
  });
});

describe('a press on what is selected', () => {
  it('goes to an object drawn small rather than to the edge over it', () => {
    assert.equal(isSmall({ x: 0, y: 0, w: 300, h: 11 }, 1), true);
    assert.equal(isSmall({ x: 0, y: 0, w: 23, h: 23 }, 1), true);
    assert.equal(isSmall({ x: 0, y: 0, w: 24, h: 12 }, 1), false);
    assert.equal(isSmall({ x: 0, y: 0, w: 40, h: 40 }, 0.5), true);
  });

  it('is measured in the box as it is turned', () => {
    const flat = { x: 0, y: 0, w: 200, h: 20, rotation: 0 };
    assert.equal(holdsPoint(flat, { x: 10, y: 10 }), true);
    assert.equal(holdsPoint(flat, { x: 100, y: 80 }), false);
    assert.equal(holdsPoint({ ...flat, rotation: 90 }, { x: 10, y: 10 }), false);
    assert.equal(holdsPoint({ ...flat, rotation: 90 }, { x: 100, y: 80 }), true);
  });
});

describe('fit an element to its content', () => {
  const slide = (source: string): Slide => compileSlide(`<section id="f">${source}</section>`, { id: 'f', lints: false }).slide;
  const fitted = (source: string, handle: { hx: -1 | 0 | 1; hy: -1 | 0 | 1 }, path: NodePath = [0]): Record<string, string | undefined> | null => {
    const next = fitContent(slide(source), path, handle);
    return next && { ...nodeAt(next, path)!.style };
  };

  it('drops the size on the axis of the edge only', () => {
    const text = '<p style="position:absolute;left:10px;top:20px;width:400px;height:200px">Words</p>';
    const right = fitted(text, { hx: 1, hy: 0 })!;
    assert.equal(right.width, undefined);
    assert.equal(right.height, '200px');
    const corner = fitted(text, { hx: 1, hy: 1 })!;
    assert.equal(corner.width, undefined);
    assert.equal(corner.height, undefined);
    assert.equal(corner.left, '10px');
  });

  it('keeps the side a pinned element is placed from', () => {
    const style = fitted('<p style="position:absolute;left:10px;right:30px;top:20px">Words</p>', { hx: -1, hy: 0 })!;
    assert.equal(style.left, '10px');
    assert.equal(style.right, undefined);
  });

  it('stops growing along a row and stretching across it', () => {
    const row = '<div style="display:flex;flex-direction:row;height:300px"><p style="flex:1;height:120px">Words</p></div>';
    assert.equal(fitted(row, { hx: 1, hy: 0 }, [0, 0])!.flex, undefined);
    const across = fitted(row, { hx: 0, hy: 1 }, [0, 0])!;
    assert.equal(across.height, undefined);
    assert.equal(across['align-self'], 'start');
    assert.equal(across.flex, '1');
  });

  it('does nothing to what has no size of its own, and nothing twice', () => {
    assert.equal(fitted('<img src="a.png" alt="" style="position:absolute;left:0;top:0;width:100px;height:100px">', { hx: 1, hy: 0 }), null);
    assert.equal(fitted('<p style="position:absolute;left:10px;top:20px">Words</p>', { hx: 1, hy: 1 }), null);
  });
});
