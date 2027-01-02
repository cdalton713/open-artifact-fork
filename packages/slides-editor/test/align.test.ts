import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, dropShift, nodeAt, pinNode, pinnedRectOf, setSlideSize, type NodePath, type Rect, type Slide } from '@openartifactsai/slides-core';
import { alignObjects, alignSteps, canAlign, distributeObjects, distributeSteps } from '../src/lib/align.ts';
import type { ResizeMember } from '../src/lib/multi-resize.ts';

const page = (inner: string): Slide => compileSlide(`<section id="s">${inner}</section>`, { id: 's', lints: false }).slide;
const abs = (style: string, inner = ''): string => `<div style="position:absolute;background:#ccc;${style}">${inner}</div>`;
const styleAt = (slide: Slide, path: NodePath): Record<string, string | undefined> => nodeAt(slide, path)!.style;
/** What the stage measures: the element's box and the box of what holds it, in slide coordinates. */
const seen = (path: NodePath, rect: Rect, rest: Partial<ResizeMember> = {}): ResizeMember => ({ path, rect, ...rest });

describe('aligning', () => {
  it('lines one box up with the slide and several with each other', () => {
    const box = { x: 100, y: 200, w: 300, h: 100 };
    assert.deepEqual((['left', 'center', 'right', 'top', 'middle', 'bottom'] as const).map((edge) => alignSteps([box], edge)[0]), [-100, 710, 1520, -200, 290, 780]);
    const other = { x: 500, y: 240, w: 100, h: 40 };
    assert.deepEqual(alignSteps([box, other], 'right'), [200, 0]);
    assert.deepEqual(alignSteps([box, other], 'middle'), [0, -10]);
    assert.deepEqual(alignSteps([box, { ...other, x: 100.04 }], 'left'), [0, 0], 'too close to move');
    assert.deepEqual(alignSteps([{ x: 0, y: 0, w: 333.333, h: 10 }], 'center'), [793.33]);
  });

  it('lines one box up with the slide of a deck in another size', () => {
    setSlideSize('9:16');
    try {
      const box = { x: 100, y: 200, w: 300, h: 100 };
      assert.deepEqual((['right', 'bottom'] as const).map((edge) => alignSteps([box], edge)[0]), [680, 1620]);
    } finally {
      setSlideSize(undefined);
    }
  });

  it('spaces boxes out in the order of their centers', () => {
    const at = (x: number, w: number): Rect => ({ x, y: 0, w, h: 10 });
    assert.deepEqual(distributeSteps([at(0, 100), at(150, 50), at(500, 100)], 'x'), [0, 125, 0]);
    // The wide box starts first, yet its center is the second one.
    assert.deepEqual(distributeSteps([at(0, 600), at(10, 20), at(700, 100)], 'x'), [65, 0, 0]);
    assert.deepEqual(distributeSteps([at(0, 10), at(40, 10)], 'x'), [0, 0]);
  });

  it('moves an object in an unseen box by where the slide shows it', () => {
    const slide = page('<div style="position:absolute;left:300px;top:200px;width:800px;height:400px">' + abs('left:50px;top:40px;width:200px;height:100px') + '</div>');
    assert.equal(canAlign(slide, [[0, 0]]), true);
    const next = alignObjects(slide, [seen([0, 0], { x: 350, y: 240, w: 200, h: 100 }, { host: { x: 300, y: 200, w: 800, h: 400 } })], 'right');
    // 300 + 1420 + 200 is the right edge of the slide.
    assert.equal(styleAt(next, [0, 0]).left, '1420px');
    assert.equal(styleAt(next, [0, 0]).top, '40px');
  });

  it('lines an upright rule up by its thickness', () => {
    const slide = page('<x-shape kind="line" style="position:absolute;left:100px;top:300px;width:200px;height:10px;transform:rotate(90deg)"></x-shape>');
    const next = alignObjects(slide, [seen([0], { x: 100, y: 300, w: 200, h: 10 }, { rotation: 90 })], 'right');
    // Ten wide around its center, which goes to 1915.
    assert.equal(styleAt(next, [0]).left, '1815px');
  });

  it('centers a text without a written height, and leaves it unwritten', () => {
    const slide = page('<p style="position:absolute;left:100px;top:100px;width:400px">Words</p>');
    assert.equal(canAlign(slide, [[0]]), true);
    const next = alignObjects(slide, [seen([0], { x: 100, y: 100, w: 400, h: 60 })], 'middle');
    assert.equal(styleAt(next, [0]).top, '510px');
    assert.equal(styleAt(next, [0]).height, undefined);
  });

  it('keeps a footer on the side it is held by', () => {
    const slide = page('<p style="position:absolute;right:128px;bottom:64px;width:400px">Source</p>');
    const footer = seen([0], { x: 1392, y: 976, w: 400, h: 40 });
    const left = styleAt(alignObjects(slide, [footer], 'left'), [0]);
    assert.deepEqual([left.right, left.bottom, left.left, left.top], ['1520px', '64px', undefined, undefined]);
    assert.equal(styleAt(alignObjects(slide, [footer], 'bottom'), [0]).bottom, '0px');
  });

  it('lines a turned object up by what is drawn of it', () => {
    const slide = page(abs('left:100px;top:100px;width:200px;height:100px;transform:rotate(90deg)'));
    const next = alignObjects(slide, [seen([0], { x: 100, y: 100, w: 200, h: 100 }, { rotation: 90 })], 'left');
    assert.equal(styleAt(next, [0]).left, 'calc(0% - 50px)');
  });

  it('lines a bent line up by its curve', () => {
    const slide = page('<x-connector x1="200" y1="100" x2="500" y2="100" bend="0.5"></x-connector>');
    assert.equal(canAlign(slide, [[0]]), true);
    const node = nodeAt(alignObjects(slide, [seen([0], { x: 200, y: 100, w: 300, h: 80 })], 'center'), [0]);
    assert.ok(node?.kind === 'connector');
    assert.deepEqual([node.points?.x1.value, node.points?.x2.value], [810, 1110]);
  });

  it('shifts one object in the flow without touching the others', () => {
    const slide = page('<p style="width:400px">One</p><p style="width:400px;transform:translate(-50%, 8px) rotate(10deg)">Two</p>');
    assert.equal(canAlign(slide, [[0]]), true);
    assert.equal(canAlign(slide, [[0], [1]]), false);
    const one = alignObjects(slide, [seen([0], { x: 128, y: 100, w: 400, h: 60 })], 'center');
    assert.equal(styleAt(one, [0]).transform, 'translateX(632px)');
    assert.equal(nodeAt(one, [1]), nodeAt(slide, [1]));
    const two = alignObjects(slide, [seen([1], { x: 100, y: 200, w: 400, h: 60 })], 'left');
    assert.equal(styleAt(two, [1]).transform, 'translate(-300px, 8px) rotate(10deg)');
  });

  it('leaves out objects that reach across the slide', () => {
    const slide = page(
      '<div style="position:absolute;left:0;right:0;top:0;height:80px;background:#ccc"></div>' + abs('left:100px;top:200px;width:100px;height:100px') + abs('left:300px;top:240px;width:100px;height:100px'),
    );
    const members = [seen([0], { x: 0, y: 0, w: 1920, h: 80 }), seen([1], { x: 100, y: 200, w: 100, h: 100 }), seen([2], { x: 300, y: 240, w: 100, h: 100 })];
    assert.equal(styleAt(alignObjects(slide, members, 'left'), [2]).left, '100px');
    assert.equal(nodeAt(alignObjects(slide, members, 'left'), [0]), nodeAt(slide, [0]));
    assert.equal(styleAt(alignObjects(slide, members, 'top'), [2]).top, '0px', 'its height is its own');
  });

  it('changes nothing when everything is in place', () => {
    const slide = page(abs('left:0;top:20px;width:100px;height:100px'));
    assert.equal(alignObjects(slide, [seen([0], { x: 0, y: 20, w: 100, h: 100 })], 'left'), slide);
    assert.equal(distributeObjects(slide, [seen([0], { x: 0, y: 20, w: 100, h: 100 })], 'x'), slide);
  });
});

describe('what can be aligned', () => {
  const single = (inner: string, path: NodePath = [0]): boolean => canAlign(page(inner), [path]);

  it('refuses an object that covers the slide, on its own', () => {
    assert.equal(single(abs('left:0;top:0;width:1920px;height:1080px')), false);
    assert.equal(single(abs('left:0;top:0;width:100%;height:100%')), false);
    assert.equal(single(abs('left:0;top:0;width:1920px;height:500px')), true);
    const two = page(abs('left:0;top:0;width:1920px;height:1080px') + abs('left:10px;top:10px;width:100px;height:100px'));
    assert.equal(canAlign(two, [[0], [1]]), true);
  });

  it('refuses a line held by an object, on its own', () => {
    const slide = page(`${abs('left:0;top:0;width:100px;height:100px').replace('<div', '<div id="a"')}<x-connector from="a" x1="100" y1="50" x2="500" y2="50"></x-connector>`);
    const line = nodeAt(slide, [1]);
    assert.ok(line?.kind === 'connector' && line.startTarget);
    assert.equal(canAlign(slide, [[1]]), false);
  });

  it('refuses one inside a container that is seen, a group, a layered or a turned box', () => {
    const inside = (style: string, attrs = ''): boolean => single(`<div${attrs} style="display:flex;flex-direction:row;${style}"><p style="width:200px">A</p><p>B</p></div>`, [0, 0]);
    assert.equal(inside(''), true);
    assert.equal(inside('background:#eee'), false);
    assert.equal(inside('border:1px solid #000'), false);
    assert.equal(inside('transform:rotate(10deg)'), false);
    assert.equal(inside('', ' data-group'), false);
    assert.equal(single('<div style="position:relative;height:400px"><p style="position:absolute;left:0;top:0;width:100px">A</p></div>', [0, 0]), false);
  });

  it('aligns several members of a group with each other', () => {
    const slide = page(`<div data-group style="position:absolute;left:100px;top:100px;width:400px;height:300px">${abs('left:0;top:0;width:100px;height:300px')}${abs('left:300px;top:0;width:100px;height:100px')}</div>`);
    assert.equal(canAlign(slide, [[0, 0], [0, 1]]), true);
    assert.equal(canAlign(slide, [[0, 0]]), false);
  });
});

describe('pinning where an element is drawn', () => {
  it('leaves the offsets that put it there behind', () => {
    const slide = page('<p style="width:300px;margin-top:24px;transform:translate(40px, 10px)">Moved</p><p style="transform:translateY(5px) rotate(20deg)">Turned</p>');
    const drawn = { x: 168, y: 134, w: 300, h: 60 };
    const pinned = pinNode(dropShift(nodeAt(slide, [0])!), drawn);
    assert.deepEqual(pinnedRectOf(pinned), drawn);
    assert.equal(pinned.style.transform, undefined);
    assert.equal(pinned.style.margin, undefined);
    assert.equal(dropShift(nodeAt(slide, [1])!).style.transform, 'rotate(20deg)');
  });
});
