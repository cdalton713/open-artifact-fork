import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptyCanvas, type BoardEntry, type Canvas } from '@openartifactsai/design-core';
import { afterFullscreenLoss, BLUR_ENDS_MS, editorHidden, ESCAPE_ENDS_MS, presentingTurn, screenTurn, scrollsFurther, scrollsSideways, settleTime, turnOrder, turnTarget } from '../src/lib/full-screen.ts';
import { screenCamera, NO_INSET } from '../src/lib/prototype-screens.ts';

const board = (x: number, more: Partial<BoardEntry> = {}): BoardEntry => ({ x, y: 0, w: 100, h: 100, ...more });
const canvasOf = (boards: Record<string, BoardEntry>): Canvas => ({ ...emptyCanvas(), boards, order: Object.keys(boards) });

describe('playing full screen', () => {
  it('hides the editor at once from a title, and from the toolbar once the browser answered', () => {
    assert.equal(editorHidden({ state: 'off', held: false }), false);
    assert.equal(editorHidden({ state: 'asking', held: false }), true);
    assert.equal(editorHidden({ state: 'asking', held: true }), false);
    assert.equal(editorHidden({ state: 'screen', held: true }), true);
    assert.equal(editorHidden({ state: 'window', held: true }), true);
  });

  it('tells the end a person asked for from one the browser made', () => {
    const settled = { sinceEntered: 5_000, sinceEscape: Infinity, sinceBlur: Infinity, settle: settleTime(true), focused: true, inFrame: false };
    assert.equal(afterFullscreenLoss(settled), 'leave');
    assert.equal(afterFullscreenLoss({ ...settled, sinceEntered: Infinity }), 'window', 'it never started');
    assert.equal(afterFullscreenLoss({ ...settled, sinceEntered: 999 }), 'window', 'ended while the window was still moving');
    assert.equal(afterFullscreenLoss({ ...settled, sinceEntered: 999, settle: settleTime(false) }), 'leave');
    assert.equal(afterFullscreenLoss({ ...settled, sinceEntered: 100, sinceEscape: ESCAPE_ENDS_MS - 1 }), 'leave', 'Escape always leaves');
    assert.equal(afterFullscreenLoss({ ...settled, focused: false }), 'window', 'another app took the screen');
    assert.equal(afterFullscreenLoss({ ...settled, focused: false, sinceBlur: BLUR_ENDS_MS - 1 }), 'wait');
    assert.equal(afterFullscreenLoss({ ...settled, focused: false, inFrame: true }), 'wait');
  });

  it('turns with the keys of a slide show on a still artboard, and with the arrows on any', () => {
    assert.deepEqual(presentingTurn(' ', false), { dir: 1 });
    assert.deepEqual(presentingTurn(' ', true), { dir: -1 });
    assert.deepEqual(presentingTurn('Home', false), { dir: -1, toEnd: true });
    assert.deepEqual(presentingTurn('End', false), { dir: 1, toEnd: true });
    assert.equal(presentingTurn('ArrowRight', false), null);
    assert.deepEqual(screenTurn('ArrowRight'), { dir: 1 });
    assert.deepEqual(screenTurn('PageUp'), { dir: -1 });
    assert.equal(screenTurn(' '), null);
  });

  it('goes through the artboards of the page in reading order, past prototypes while presenting', () => {
    const canvas = canvasOf({ c: board(400), a: board(0), b: board(200, { is_interactive: true }), loose: board(300, { frameless: true }) });
    assert.deepEqual(turnOrder(canvas, 'a', false), ['a', 'b', 'c']);
    assert.deepEqual(turnOrder(canvas, 'a', true), ['a', 'c']);
    assert.deepEqual(turnOrder(canvas, 'gone', true), []);
    const order = ['a', 'b', 'c'];
    assert.equal(turnTarget(order, 'a', { dir: 1 }), 'b');
    assert.equal(turnTarget(order, 'c', { dir: 1 }), null, 'it does not go round');
    assert.equal(turnTarget(order, 'a', { dir: -1 }), null);
    assert.equal(turnTarget(order, 'a', { dir: 1, toEnd: true }), 'c');
    assert.equal(turnTarget(order, 'c', { dir: 1, toEnd: true }), null);
    assert.equal(turnTarget(order, 'x', { dir: 1 }), null);
  });

  it('leaves a key to a page that still scrolls that way', () => {
    assert.equal(scrollsFurther({ scrollTop: 0, scrollHeight: 624, clientHeight: 600 }, 1), false);
    assert.equal(scrollsFurther({ scrollTop: 0, scrollHeight: 625, clientHeight: 600 }, 1), true);
    assert.equal(scrollsFurther({ scrollTop: 1, scrollHeight: 625, clientHeight: 600 }, -1), true);
    assert.equal(scrollsFurther({ scrollTop: 0, scrollHeight: 900, clientHeight: 600 }, -1), false);
    assert.equal(scrollsSideways({ scrollWidth: 424, clientWidth: 400 }), false);
    assert.equal(scrollsSideways({ scrollWidth: 425, clientWidth: 400 }), true);
  });

  it('fits the artboard to the edges, never above its own size', () => {
    const viewport = { width: 1000, height: 500 };
    assert.deepEqual(screenCamera({ x: 0, y: 0, w: 2000, h: 500 }, viewport, 0.02, NO_INSET), { zoom: 0.5, x: 0, y: 125 });
    assert.equal(screenCamera({ x: 0, y: 0, w: 100, h: 100 }, viewport, 0.02, NO_INSET).zoom, 1);
  });
});
