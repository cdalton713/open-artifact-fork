import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, nodeAt, serializeSlide, type ConnectorNode, type NodePath, type Rect, type Slide } from '@openartifactsai/slides-core';
import { ownRange, resizeBox, snapSides } from '../src/components/stage/geometry.ts';
import { arrowRoom, checkMultiResize, memberBounds, memberSpan, multiResizeLimits, ratioLockedAt, resizeMultipleNodes, selectionKeepsRatio, unionAfterEntry, type ResizeMember } from '../src/lib/multi-resize.ts';

function slideOf(...children: string[]): Slide {
  return compileSlide(`<section id="s1">${children.join('')}</section>`, { id: 's1' }).slide;
}

const box = (x: number, y: number, w: number, h: number, more = ''): string =>
  `<div style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:#000000;${more}"></div>`;
const row = (...children: string[]): string => `<div style="display:flex;flex-direction:row;gap:20px">${children.join('')}</div>`;
const picture = (style: string): string => `<img src="/_blob/abc" style="${style}">`;

function check(slide: Slide, paths: NodePath[], measured: Record<string, Rect> = {}) {
  return checkMultiResize(slide, paths, new Map(Object.entries(measured)));
}

function reasonOf(slide: Slide, paths: NodePath[], measured: Record<string, Rect> = {}): string {
  const result = check(slide, paths, measured);
  return result.ok ? '' : result.reason;
}

function styleAt(slide: Slide, path: NodePath): Record<string, string | undefined> {
  return nodeAt(slide, path)!.style;
}

describe('resizing one box', () => {
  const none = { x: 0, y: 0 };
  it('keeps the ratio down to the least side, from corners and edges alike', () => {
    const start = { x: 0, y: 0, w: 400, h: 100, rotation: 0 };
    for (const handle of [{ hx: 1, hy: 1 }, { hx: 1, hy: 0 }, { hx: 0, hy: 1 }] as const) {
      const { w, h } = resizeBox(start, handle, { x: -390, y: -95 }, { keepRatio: true, range: ownRange(start) });
      assert.deepEqual([w, h], [96, 24]);
    }
    const tight = resizeBox({ ...none, w: 100, h: 100, rotation: 0 }, { hx: 1, hy: 1 }, { x: -90, y: 30 }, { keepRatio: true, range: { min: { w: 80, h: 24 }, max: { w: Infinity, h: Infinity } } });
    assert.deepEqual([tight.w, tight.h], [80, 80]);
  });

  it('lets a box smaller than the least side keep its size', () => {
    const start = { x: 0, y: 0, w: 200, h: 6, rotation: 0 };
    assert.equal(resizeBox(start, { hx: 0, hy: 1 }, { x: 0, y: -30 }, { range: ownRange(start) }).h, 6);
  });

  it('grows both ways from the center', () => {
    const next = resizeBox({ x: 100, y: 100, w: 200, h: 100, rotation: 0 }, { hx: 1, hy: 1 }, { x: 10, y: 10 }, { fromCenter: true });
    assert.deepEqual([next.x, next.y, next.w, next.h], [90, 90, 220, 120]);
  });

  it('snaps only the sides that are dragged, and twice as far from the center', () => {
    const start = { x: 100, y: 100, w: 203, h: 100, rotation: 0 };
    const guides = { x: [300, 104], y: [] };
    const range = ownRange(start);
    assert.equal(snapSides(start, { hx: 1, hy: 0 }, guides, 6, { range }).box.w, 200);
    assert.equal(snapSides(start, { hx: 1, hy: 0 }, guides, 6, { range, fromCenter: true }).box.w, 197);
  });
});

describe('who takes part in a shared resize', () => {
  it('says why members of one group, or of a row, can not', () => {
    const group = `<div data-group style="position:absolute;left:0px;top:0px;width:300px;height:100px">${box(0, 0, 100, 100)}${box(200, 0, 100, 100)}</div>`;
    const slide = slideOf(group, row('<p>One</p>', '<p>Two</p>', '<p style="width:200px;flex:1 1 0px">Wide</p>', '<p style="width:200px;flex:1 1 0px">Wide</p>'));
    const rect = { x: 0, y: 0, w: 100, h: 40 };
    const measured = { '1.0': rect, '1.1': rect, '1.2': rect, '1.3': rect };
    assert.equal(reasonOf(slide, [[0, 0], [0, 1]]), 'Objects inside a group can\u2019t be resized together yet. Resize them one at a time, or resize the group.');
    assert.equal(reasonOf(slide, [[0, 0], [1, 0]], measured), 'These objects can\u2019t be resized together.');
    assert.equal(reasonOf(slide, [[1, 0], [1, 1]], measured), 'These can\u2019t be resized together in their row, column, or grid. Drag them out first.');
    assert.equal(reasonOf(slide, [[1, 2], [1, 3]], measured), 'These can\u2019t be resized together in their row, column, or grid. Resize them one at a time, or drag them out first.');
  });

  it('needs only one member that can change', () => {
    const slide = slideOf(row('<p>One</p>'), box(0, 300, 100, 100));
    const result = check(slide, [[0, 0], [1]], { '0.0': { x: 0, y: 0, w: 100, h: 40 } });
    assert.ok(result.ok);
    assert.deepEqual(result.items.map((item) => item.path), [[1]]);
    assert.deepEqual(result.bounds, { x: 0, y: 0, w: 100, h: 400 });
  });

  it('leaves out what a picked container or two attached ends carry along', () => {
    const slide = slideOf(row(picture('width:100px;height:100px')), box(0, 300, 100, 100, ''), box(400, 300, 100, 100), '<x-connector x1="0" y1="900" x2="500" y2="900" style="border:2px solid #000000"></x-connector>');
    const held = { ...(slide.children[3] as ConnectorNode), startTarget: { id: 'a' }, endTarget: { id: 'b' } } as ConnectorNode;
    const linked = { ...slide, children: [...slide.children.slice(0, 3), held] };
    const result = check(linked, [[1], [2], [3]]);
    assert.ok(result.ok);
    assert.deepEqual([result.items.length, result.bounds], [2, { x: 0, y: 300, w: 500, h: 100 }]);
  });

  it('counts the outer box of a turned member', () => {
    const result = check(slideOf(box(100, 100, 200, 100, 'transform:rotate(90deg)'), box(500, 100, 100, 100)), [[0], [1]]);
    assert.ok(result.ok);
    assert.deepEqual(result.bounds, { x: 150, y: 50, w: 450, h: 200 });
  });
});

describe('how far a shared resize goes', () => {
  const limits = (slide: Slide, items: ResizeMember[], bounds: Rect) => {
    const { min, max } = multiResizeLimits(slide, items, bounds);
    return [min.w, min.h, max.w, max.h].map((n) => Math.round(n * 100) / 100);
  };

  it('stops when the smallest member is down to the least side', () => {
    const free = slideOf('<p style="position:absolute;left:0px;top:0px;width:400px">Text</p>', picture('position:absolute;left:400px;top:0px;width:300px;height:200px'));
    assert.deepEqual(limits(free, [{ path: [0], rect: { x: 0, y: 0, w: 400, h: 60 } }, { path: [1], rect: { x: 400, y: 0, w: 300, h: 200 } }], { x: 0, y: 0, w: 700, h: 260 }), [56, 31.2, Infinity, Infinity]);
    const tiny = slideOf(picture('position:absolute;left:0px;top:0px;width:10px;height:8px'), picture('position:absolute;left:8px;top:11px;width:12px;height:9px'));
    assert.deepEqual(limits(tiny, [{ path: [0], rect: { x: 0, y: 0, w: 10, h: 8 } }, { path: [1], rect: { x: 8, y: 11, w: 12, h: 9 } }], { x: 0, y: 0, w: 20, h: 18 }).slice(0, 2), [20, 18]);
  });

  it('is not held back by a member that is smaller already', () => {
    const slide = slideOf(box(0, 0, 400, 20), box(0, 100, 200, 200));
    const items = [{ path: [0], rect: { x: 0, y: 0, w: 400, h: 20 } }, { path: [1], rect: { x: 0, y: 100, w: 200, h: 200 } }];
    assert.deepEqual(limits(slide, items, { x: 0, y: 0, w: 400, h: 300 }).slice(0, 2), [48, 36]);
  });

  it('counts the layers of a group', () => {
    const slide = slideOf(`<div data-group style="position:absolute;left:0px;top:0px;width:600px;height:300px">${box(0, 0, 300, 300)}${box(300, 0, 300, 200)}</div>`, box(700, 0, 500, 200));
    const result = limits(slide, [{ path: [0], rect: { x: 0, y: 0, w: 600, h: 300 } }, { path: [1], rect: { x: 700, y: 0, w: 500, h: 200 } }], { x: 0, y: 0, w: 1200, h: 300 });
    assert.deepEqual(result, [96, 36, Infinity, Infinity]);
  });

  it('keeps members of a row within the slide', () => {
    const slide = slideOf(row(picture('width:300px;height:200px'), '<p style="width:400px">Text</p>'));
    const items = [{ path: [0, 0], rect: { x: 0, y: 0, w: 300, h: 200 } }, { path: [0, 1], rect: { x: 320, y: 0, w: 400, h: 40 } }];
    assert.deepEqual(limits(slide, items, { x: 0, y: 0, w: 720, h: 200 }), [57.6, 24, 3456, 1080]);
  });
});

describe('what each member becomes', () => {
  const sized = (slide: Slide, items: ResizeMember[], from: Rect, to: Rect): Slide => resizeMultipleNodes(slide, items, from, to);

  it('maps a turned member by the size and center it is drawn with', () => {
    const slide = slideOf(box(100, 100, 300, 200, 'transform:rotate(30deg)'));
    const next = sized(slide, [{ path: [0], rect: { x: 100, y: 100, w: 300, h: 200 }, rotation: 30 }], { x: 0, y: 0, w: 1000, h: 1000 }, { x: 0, y: 0, w: 1010, h: 1010 });
    const { left, top, width, height } = styleAt(next, [0]);
    assert.deepEqual([left, top, width, height], ['101px', '101px', '303px', '202px']);
  });

  it('writes only the start of an axis that takes its size from what is inside', () => {
    const slide = slideOf('<p style="position:absolute;left:100px;top:100px;width:200px">Text</p>');
    const items = [{ path: [0], rect: { x: 100, y: 100, w: 200, h: 40 } }];
    const next = sized(slide, items, { x: 100, y: 100, w: 400, h: 400 }, { x: -100, y: -100, w: 600, h: 800 });
    assert.deepEqual(styleAt(next, [0]), { position: 'absolute', left: '-100px', top: '-100px', width: '300px' });
  });

  it('keeps the writing of an axis that does not change', () => {
    const slide = slideOf('<div style="position:absolute;left:10%;top:50px;width:20%;height:100px"></div>');
    const items = [{ path: [0], rect: { x: 192, y: 50, w: 384, h: 100 } }];
    const next = sized(slide, items, { x: 0, y: 0, w: 1920, h: 1080 }, { x: 0, y: 0, w: 1920, h: 2160 });
    assert.deepEqual(styleAt(next, [0]), { position: 'absolute', left: '10%', top: '100px', width: '20%', height: '200px' });
  });

  it('moves members of a flat box along it', () => {
    const slide = slideOf(
      '<x-connector x1="100" y1="100" x2="300" y2="100" style="border:2px solid #000000"></x-connector>',
      '<x-connector x1="500" y1="100" x2="700" y2="100" style="border:2px solid #000000"></x-connector>',
    );
    const result = checkMultiResize(slide, [[0], [1]]);
    assert.ok(result.ok);
    assert.deepEqual(result.bounds, { x: 100, y: 100, w: 600, h: 0 });
    const next = sized(slide, result.items, result.bounds, { x: 100, y: 100, w: 1200, h: 0 });
    const { x1, y1, x2, y2 } = (nodeAt(next, [1]) as ConnectorNode).points!;
    assert.deepEqual([x1.value, y1.value, x2.value, y2.value], [900, 100, 1300, 100]);
  });

  it('scales a bent connector with the box', () => {
    const slide = slideOf(box(0, 0, 100, 100), '<x-connector x1="100" y1="100" x2="300" y2="200" bend="0.5 0.2" style="border:2px solid #000000"></x-connector>');
    const items = [{ path: [0], rect: { x: 0, y: 0, w: 100, h: 100 } }, { path: [1], rect: { x: 100, y: 100, w: 200, h: 100 } }];
    const next = nodeAt(sized(slide, items, { x: 0, y: 0, w: 300, h: 200 }, { x: 0, y: 0, w: 150, h: 100 }), [1]) as ConnectorNode;
    const { x1, y1, x2, y2 } = next.points!;
    assert.deepEqual([x1.value, y1.value, x2.value, y2.value], [50, 50, 150, 100]);
    assert.deepEqual(next.bend, (slide.children[1] as ConnectorNode).bend);
  });

  it('leaves an arrow the length its heads need', () => {
    const slide = slideOf('<x-connector x1="100" y1="100" x2="300" y2="100" head-end="triangle" style="border:4px solid #000000"></x-connector>');
    const node = slide.children[0] as ConnectorNode;
    const room = arrowRoom(node);
    assert.ok(room > 0);
    const next = nodeAt(sized(slide, [{ path: [0], rect: { x: 100, y: 100, w: 200, h: 0 } }], { x: 100, y: 0, w: 200, h: 200 }, { x: 100, y: 0, w: 2, h: 200 }), [0]) as ConnectorNode;
    const { x1, x2 } = next.points!;
    assert.ok(Math.abs(x2.value - x1.value - room) < 0.02);
    assert.ok(Math.abs((x1.value + x2.value) / 2 - 101) < 0.02);
  });

  it('stretches a line by its ends and keeps its thickness', () => {
    const slide = slideOf('<x-shape kind="line" style="position:absolute;left:100px;top:100px;width:200px;height:10px;transform:rotate(45deg)"></x-shape>');
    const next = styleAt(sized(slide, [{ path: [0], rect: { x: 100, y: 100, w: 200, h: 10 }, rotation: 45 }], { x: 0, y: 0, w: 400, h: 400 }, { x: 0, y: 0, w: 800, h: 400 }), [0]);
    assert.equal(next.height, '10px');
    assert.equal(next.width, '316.23px');
    assert.equal(next.transform, 'rotate(26.57deg)');
  });

  it('never makes a line shorter than it is thick', () => {
    const slide = slideOf('<x-shape kind="line" style="position:absolute;left:100px;top:100px;width:200px;height:10px"></x-shape>', box(100, 200, 200, 200));
    const items = [{ path: [0], rect: { x: 100, y: 100, w: 200, h: 10 } }, { path: [1], rect: { x: 100, y: 200, w: 200, h: 200 } }];
    const next = styleAt(sized(slide, items, { x: 100, y: 100, w: 200, h: 300 }, { x: 100, y: 100, w: 4, h: 300 }), [0]);
    assert.deepEqual([next.width, next.height], ['10px', '10px']);
  });

  it('counts the thickness of a line in the box around it, not in what there is to drag', () => {
    const line = nodeAt(slideOf('<x-shape kind="line" style="position:absolute;left:100px;top:100px;width:200px;height:10px"></x-shape>'), [0])!;
    const flat = { path: [0], rect: { x: 100, y: 100, w: 200, h: 10 } };
    assert.deepEqual(memberBounds(line, flat), flat.rect);
    assert.deepEqual(memberSpan(line, flat), { x: 100, y: 105, w: 200, h: 0 });
    const upright = Object.values(memberBounds(line, { ...flat, rotation: 90 })).map(Math.round);
    assert.deepEqual(upright, [195, 5, 10, 200]);
  });

  it('keeps what ends up left of or above its box there after a reload', () => {
    const slide = slideOf(`<div style="position:absolute;left:300px;top:300px;width:600px;height:400px">${box(20, 10, 100, 100)}${box(200, 10, 100, 100)}</div>`);
    const items = [20, 200].map((x, index): ResizeMember => ({ path: [0, index], rect: { x: 300 + x, y: 310, w: 100, h: 100 }, host: { x: 300, y: 300, w: 600, h: 400 } }));
    const next = sized(slide, items, { x: 320, y: 310, w: 280, h: 100 }, { x: 260, y: 280, w: 340, h: 130 });
    assert.deepEqual([styleAt(next, [0, 0]).left, styleAt(next, [0, 0]).top], ['calc(0% - 40px)', 'calc(0% - 20px)']);
    const again = compileSlide(serializeSlide(next), { id: 's1' }).slide;
    assert.deepEqual(styleAt(again, [0, 0]), styleAt(next, [0, 0]));
  });

  it('writes both sides of what stays in its row, and takes it out of growing only along the row', () => {
    const slide = slideOf(row(picture('width:300px;height:200px;flex:1 1 0px'), picture('width:300px;height:200px')));
    const rect = { x: 0, y: 0, w: 300, h: 200 };
    const next = sized(slide, [{ path: [0, 0], rect }, { path: [0, 1], rect: { ...rect, x: 320 } }], { x: 0, y: 0, w: 620, h: 200 }, { x: 0, y: 0, w: 930, h: 200 });
    assert.deepEqual(styleAt(next, [0, 0]), { width: '450px', height: '200px' });
    assert.deepEqual(styleAt(next, [0, 1]), { width: '450px', height: '200px' });
  });
});

describe('keeping proportions', () => {
  const rect = { x: 0, y: 0, w: 100, h: 100 };
  const keeps = (...children: string[]): boolean => selectionKeepsRatio(slideOf(...children), children.map((_, i) => ({ path: [i], rect })));

  it('holds when a member would come out skewed', () => {
    assert.equal(keeps(box(0, 0, 100, 100), picture('position:absolute;left:0px;top:0px;width:100px;height:100px')), true);
    assert.equal(keeps(box(0, 0, 100, 100), '<p style="position:absolute;left:0px;top:0px;width:100px">Text</p>'), false);
    assert.equal(keeps(box(0, 0, 100, 100), box(0, 0, 100, 100, 'transform:rotate(10deg)')), true);
  });

  it('holds in a row for a shape of one height, not for text with room to grow', () => {
    const slide = slideOf(row('<x-shape kind="rect" data-keep-ratio style="width:200px;height:200px;min-height:200px;max-height:200px"></x-shape>', '<p data-keep-ratio style="width:200px;min-height:40px">Text</p>'));
    assert.equal(ratioLockedAt(slide, [0, 0], { w: 200, h: 200 }), true);
    assert.equal(ratioLockedAt(slide, [0, 1], { w: 200, h: 60 }), false);
  });
});

describe('a typed size for several', () => {
  const entry = (more: string, patch: Partial<Rect>): Rect => {
    const slide = slideOf(box(100, 100, 100, 100, more), box(300, 100, 200, 100));
    const result = check(slide, [[0], [1]]);
    assert.ok(result.ok);
    return unionAfterEntry(slide, result.items, result.bounds, patch);
  };

  it('sets one side and leaves the other', () => {
    assert.deepEqual(entry('', { w: 800 }), { x: 100, y: 100, w: 800, h: 100 });
    assert.deepEqual(entry('', { x: 40 }), { x: 40, y: 100, w: 400, h: 100 });
  });

  it('scales both sides when one member has to keep its shape', () => {
    const turned = entry('transform:rotate(90deg)', { h: 200 });
    assert.deepEqual([turned.w, turned.h], [800, 200]);
    const slide = slideOf(picture('position:absolute;left:0;top:0;width:200px;height:100px'), box(200, 0, 200, 100));
    const result = check(slide, [[0], [1]]);
    assert.ok(result.ok);
    assert.deepEqual(unionAfterEntry(slide, result.items, result.bounds, { w: 800 }), { x: 0, y: 0, w: 800, h: 200 });
  });

  it('stops where the smallest member has no room left', () => {
    assert.deepEqual(entry('', { w: 1, h: 1 }), { x: 100, y: 100, w: 96, h: 24 });
  });
});
