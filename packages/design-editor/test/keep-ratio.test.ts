import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseTemplate } from '@openartifactsai/dc';
import { dragKeepsRatio, elementRatio, isFullyRound, shapeRatioLocked, shapeSize, sizeWrite, type ElementRatio } from '../src/lib/keep-ratio.ts';
import { resizeRect } from '../src/lib/resize-rect.ts';

const ratio = (extra: Partial<ElementRatio> = {}): ElementRatio => ({
  chosen: true, round: false, size: [100, 50], edges: [0, 0], min: [0, 0], max: [Infinity, Infinity], main: undefined, shrinks: false, ...extra,
});

describe('setting a side of a locked element', () => {
  it('scales the other side', () => {
    assert.deepEqual(sizeWrite(ratio(), null, 'width', '200px')?.patch, { width: '200px', height: '100px' });
  });

  it('stops where a maximum stops', () => {
    const write = sizeWrite(ratio({ max: [Infinity, 80] }), null, 'width', '200px')!;
    assert.deepEqual(write.patch, { width: '160px', height: '80px' });
    assert.equal(write.said, 160);
  });

  it('keeps the ratio of the box with its padding and border', () => {
    const write = sizeWrite(ratio({ edges: [20, 20] }), null, 'width', '220px')!;
    // 120×70 outside becomes 240×140.
    assert.deepEqual(write.patch, { width: '220px', height: '120px' });
    assert.equal(write.said, 240);
  });

  it('holds one ratio through a run of edits', () => {
    const first = sizeWrite(ratio({ size: [300, 100] }), null, 'width', '10px')!;
    assert.deepEqual(first.patch, { width: '10px', height: '3.33px' });
    const second = sizeWrite(ratio({ size: [10, 3.33] }), first.memo, 'width', '300px')!;
    assert.deepEqual(second.patch, { width: '300px', height: '100px' });
  });

  it('writes nothing when nothing changes, and stops a flex parent squeezing it', () => {
    assert.equal(sizeWrite(ratio(), null, 'width', '100px'), null);
    assert.equal(sizeWrite(ratio({ shrinks: true, main: 'width' }), null, 'width', '200px')!.patch['flex-shrink'], '0');
    assert.deepEqual(sizeWrite(ratio({ main: 'width' }), null, 'width', '50%')!.patch, { width: '50%', 'flex-shrink': null });
    assert.deepEqual(sizeWrite(ratio({ main: 'width' }), null, 'height', 'auto')!.patch, { height: 'auto' });
  });

  it('locks a full circle that has no choice of its own', () => {
    const write = sizeWrite(ratio({ chosen: undefined, round: true, size: [60, 60] }), null, 'width', '80px')!;
    assert.deepEqual(write.patch, { width: '80px', height: '80px' });
  });

  it('changes one side only for a circle turned off', () => {
    assert.deepEqual(sizeWrite(ratio({ chosen: false, round: true, size: [60, 60] }), null, 'width', '80px')!.patch, { width: '80px' });
  });

  it('does not lock an oval whose sides come to match', () => {
    const oval = ratio({ chosen: undefined, round: true, size: [80, 60] });
    assert.equal(sizeWrite(oval, null, 'width', '60px')!.keep, 'false');
    assert.equal(sizeWrite(oval, null, 'width', '90px')!.keep, null);
  });
});

describe('where Lock ratio is offered', () => {
  const read = (markup: string, computed: Record<string, string> = {}, parentDisplay = 'block') => {
    const model = parseTemplate(markup);
    const element = model.elements.at(-1)!;
    const inline = Object.fromEntries((element.attrs.find((a) => a.name === 'style')?.value ?? '').split(';').filter(Boolean).map((d) => d.split(':').map((s) => s.trim()) as [string, string]));
    return elementRatio({ model, element, inline, computed, parentDisplay, parentDirection: 'column' });
  };
  const sized = 'style="width: 40px; height: 20px"';

  it('needs both sides written in px on a plain box', () => {
    assert.ok(read(`<div ${sized}></div>`));
    assert.equal(read('<div style="width: 40px"></div>'), null);
    assert.equal(read('<div style="width: 40px; height: 50%"></div>'), null);
    for (const markup of [`<img ${sized}>`, `<div data-dc-group ${sized}></div>`, `<x-import component="Chart" ${sized}></x-import>`, `<svg><rect ${sized}></rect></svg>`]) assert.equal(read(markup), null, markup);
    assert.equal(read(`<div ${sized}></div>`, { 'flex-grow': '1' }, 'flex'), null);
  });

  it('reads the choice, the box edges and the flex parent', () => {
    const state = read(`<div data-keep-ratio="" ${sized}></div>`, { 'padding-left': '4px', 'border-right-width': '2px', 'flex-shrink': '1', position: 'static' }, 'flex')!;
    assert.equal(state.chosen, true);
    assert.deepEqual(state.edges, [6, 0]);
    assert.equal(state.main, 'height');
    assert.equal(state.shrinks, true);
  });

  it('knows a full circle', () => {
    assert.equal(isFullyRound('50%'), true);
    assert.equal(isFullyRound('9999px'), true);
    assert.equal(isFullyRound('49%'), false);
    assert.equal(isFullyRound('12px'), false);
  });
});

describe('a locked shape', () => {
  const note = (kind: 'rect' | 'oval' | 'sticky', w: number, h: number, extra: object = {}) => ({ kind, w, h, ...extra });

  it('is a circle until a choice is made', () => {
    assert.equal(shapeRatioLocked(note('oval', 100, 100)), true);
    assert.equal(shapeRatioLocked(note('oval', 200, 100)), false);
    assert.equal(shapeRatioLocked(note('rect', 100, 100)), false);
    assert.equal(shapeRatioLocked(note('rect', 100, 100, { css: { 'border-radius': '50%' } })), true);
    assert.equal(shapeRatioLocked(note('oval', 100, 100, { keepRatio: false })), false);
    assert.equal(shapeRatioLocked(note('sticky', 100, 100, { keepRatio: true })), false);
  });

  it('frees with ⌘ or Ctrl unless Shift holds it', () => {
    assert.equal(dragKeepsRatio(true, { shift: false, meta: false }), true);
    assert.equal(dragKeepsRatio(true, { shift: false, meta: true }), false);
    assert.equal(dragKeepsRatio(true, { shift: true, meta: true }), true);
    assert.equal(dragKeepsRatio(false, { shift: true, meta: false }), true);
  });

  it('keeps its proportions from a corner or an edge', () => {
    const circle = { x: 0, y: 0, w: 100, h: 100 };
    assert.deepEqual(resizeRect(circle, 'e', 50, 0, 16, true), { x: 0, y: -25, w: 150, h: 150 });
    assert.deepEqual(resizeRect(circle, 'e', 50, 0, 16, false), { x: 0, y: 0, w: 150, h: 100 });
    const rect = { x: 0, y: 0, w: 200, h: 100 };
    assert.deepEqual(resizeRect(rect, 'se', 100, 20, 16, true), { x: 0, y: 0, w: 300, h: 150 });
    assert.deepEqual(resizeRect(rect, 'nw', -100, 0, 16, true), { x: -100, y: -50, w: 300, h: 150 });
    assert.deepEqual(resizeRect(rect, 'se', -500, -500, 16, true), { x: 0, y: 0, w: 32, h: 16 });
  });

  it('takes a typed side the same way, up to 8000', () => {
    assert.deepEqual(shapeSize(note('rect', 200, 100, { keepRatio: true }), 'w', 300), { w: 300, h: 150 });
    assert.deepEqual(shapeSize(note('rect', 200, 100, { keepRatio: true }), 'h', 8000), { w: 8000, h: 4000 });
    assert.deepEqual(shapeSize(note('rect', 200, 100), 'w', 9000), { w: 8000 });
  });
});
