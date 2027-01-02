import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, insertNodes, nodeAt, pinNode, removeNodes, type BoxNode, type NodePath, type Rect, type Slide } from '@openartifactsai/slides-core';
import { HANDLES } from '../src/components/stage/geometry.ts';
import { resizeMultipleNodes, type ResizeMember } from '../src/lib/multi-resize.ts';
import { flowStays, leaveFlow, type Pin } from '../src/lib/union-resize.ts';

const card = (text: string, style = 'width:300px;height:200px'): string => `<div style="${style};background:#eeeeee"><p>${text}</p></div>`;
const slideOf = (body: string): Slide => compileSlide(`<section id="s1">${body}</section>`, { id: 's1' }).slide;
const row = (...items: string[]): string => `<div style="display:flex;flex-direction:row;gap:20px">${items.join('')}</div>`;
const pinned = (x: number, y: number): string => `<div style="position:absolute;left:${x}px;top:${y}px;width:100px;height:100px;background:#111111"></div>`;

/** Pins on top of the slide, with the first `pushed` where the row they came from stands. */
const pin: Pin = (slide, paths, rects, pushed = 0) => {
  const nodes = paths.map((path, i) => pinNode(nodeAt(slide, path)!, rects[i]!));
  const place = pushed ? paths[0]![0]! + 1 : 0;
  const under = insertNodes(removeNodes(slide, paths), [], place, nodes.slice(0, pushed));
  const at = under.children.length;
  return { slide: insertNodes(under, [], at, nodes.slice(pushed)), paths: nodes.map((_, i) => (i < pushed ? [place + i] : [at + i - pushed])) };
};

const text = (slide: Slide, path: NodePath): string => {
  const node = nodeAt(slide, path) as BoxNode;
  return JSON.stringify(node.children[0]).match(/[A-Z]\b/)![0];
};

describe('members leaving their row', () => {
  const slide = slideOf(row(card('A'), card('B'), card('C')) + pinned(1500, 100) + pinned(1700, 100));
  const rect = (i: number): Rect => ({ x: 100 + i * 320, y: 100, w: 300, h: 200 });
  const free: ResizeMember = { path: [2], rect: { x: 1700, y: 100, w: 100, h: 100 } };
  const plan = { container: [0], size: { w: 1720, h: 200 }, pushed: [{ path: [0, 2], rect: rect(2) }] };

  it('takes the siblings it would push along and follows everything else', () => {
    const items: ResizeMember[] = [{ path: [0, 1], rect: rect(1), host: { x: 100, y: 100, w: 1720, h: 200 } }, free];
    const out = leaveFlow(slide, items, [[0, 1], [2]], new Map([['0.1', plan]]), pin);
    assert.equal(text(out.slide, [0, 0]), 'A');
    assert.equal(text(out.slide, [1]), 'C');
    assert.equal(text(out.slide, out.paths[0]!), 'B');
    assert.equal(nodeAt(out.slide, out.paths[1]!)!.style.left, '1700px');
    assert.deepEqual(out.items.map((m) => m.path), out.paths);
    assert.deepEqual([nodeAt(out.slide, [0])!.style.width, nodeAt(out.slide, [0])!.style.height], ['1720px', '200px']);
    const { left, top, width } = nodeAt(out.slide, out.paths[0]!)!.style;
    assert.deepEqual([left, top, width], ['420px', '100px', '300px']);
  });

  it('takes members of one row together, without pushing one of them', () => {
    const items: ResizeMember[] = [0, 2].map((i) => ({ path: [0, i], rect: rect(i) }));
    const plans = new Map([['0.0', { ...plan, pushed: [1, 2].map((i) => ({ path: [0, i], rect: rect(i) })) }], ['0.2', { ...plan, pushed: [] }]]);
    const out = leaveFlow(slide, items, items.map((m) => m.path), plans, pin);
    assert.deepEqual(out.paths.map((path) => text(out.slide, path)), ['A', 'C']);
    assert.equal((nodeAt(out.slide, [0]) as BoxNode).children.length, 0);
    assert.equal(out.slide.children.length, 6);
  });

  it('takes a member out of a box that is pushed itself', () => {
    const nested = slideOf(row(card('A'), `<div style="display:flex;flex-direction:row">${card('B')}${card('C')}</div>`) + pinned(1700, 100));
    const items: ResizeMember[] = [{ path: [0, 0], rect: rect(0) }, { path: [0, 1, 1], rect: rect(2) }];
    const plans = new Map([
      ['0.0', { container: [0], size: null, pushed: [{ path: [0, 1], rect: { ...rect(1), w: 620 } }] }],
      ['0.1.1', { container: [0, 1], size: { w: 620, h: 200 }, pushed: [] }],
    ]);
    const out = leaveFlow(nested, items, items.map((m) => m.path), plans, pin);
    assert.deepEqual(out.paths.map((path) => text(out.slide, path)), ['A', 'C']);
    const box = nodeAt(out.slide, [1]) as BoxNode;
    assert.deepEqual([box.style.left, box.style.width, box.children.length], ['420px', '620px', 1]);
  });

  it('leaves the height of plain text to its words', () => {
    const words = slideOf(row('<p style="width:300px">A</p>', card('B')));
    const out = leaveFlow(words, [{ path: [0, 0], rect: rect(0) }], [], new Map([['0.0', { container: [0], size: null, pushed: [] }]]), pin);
    const { width, height } = nodeAt(out.slide, out.items[0]!.path)!.style;
    assert.deepEqual([width, height], ['300px', undefined]);
  });

  it('leaves however many pinned elements the slide has', () => {
    const many = slideOf(row(card('A'), card('B')) + pinned(0, 0).repeat(60));
    const out = leaveFlow(many, [{ path: [0, 0], rect: rect(0) }], [], new Map([['0.0', { ...plan, pushed: [] }]]), pin);
    assert.equal(out.slide.children.length, 62);
    assert.equal(text(out.slide, out.items[0]!.path), 'A');
  });
});

describe('members staying in their row', () => {
  const handle = (id: string) => HANDLES.find((h) => h.id === id)!;
  const host = { x: 100, y: 100, w: 1000, h: 200 };
  const member = (x: number, w: number, over: Partial<ResizeMember> = {}): ResizeMember => ({ path: [0, 0], rect: { x, y: 100, w, h: 200 }, host, ...over });

  it('stay while the sides away from the pointer do', () => {
    assert.equal(flowStays([member(100, 300)], [member(100, 340)], handle('e')), true);
    assert.equal(flowStays([member(100, 300)], [member(80, 340)], handle('e')), false);
    assert.equal(flowStays([member(100, 300)], [member(100, 340)], handle('w')), false);
    assert.equal(flowStays([member(100, 300)], [member(60, 340)], handle('w')), true);
    assert.equal(flowStays([member(100, 300)], [member(80, 340)], handle('s')), true);
  });

  it('count together, and each container by itself', () => {
    const two = (gap: number): ResizeMember[] => [member(100, 300), member(500 + gap, 300, { path: [0, 1] })];
    assert.equal(flowStays(two(0), two(40), handle('e')), true);
    const other = (x: number): ResizeMember => member(x, 300, { path: [1, 0], host: { x: 400, y: 400, w: 1000, h: 200 } });
    assert.equal(flowStays([member(100, 300), other(500)], [member(100, 300), other(480)], handle('e')), false);
  });

  it('start from the size of a turned one before it is turned', () => {
    const slide = slideOf(row(card('A', 'width:300px;height:200px;transform:rotate(30deg)')) + pinned(1500, 100));
    const next = resizeMultipleNodes(slide, [member(100, 300, { rotation: 30 })], { x: 0, y: 0, w: 800, h: 800 }, { x: 0, y: 0, w: 808, h: 808 });
    const { width, height } = nodeAt(next, [0, 0])!.style;
    assert.deepEqual([width, height], ['303px', '202px']);
  });
});
