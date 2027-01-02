import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FIRST_PAGE_ID, normalizeElement, type BoardElement } from '@openartifactsai/whiteboard-core';
import { boardToScreen, type Camera, type Rect } from '../src/lib/camera.ts';
import {
  dragPansBoard,
  fitInline,
  frameShape,
  holdInFrame,
  inlineKeyAction,
  isClick,
  itemsShownAt,
  pageShownAt,
  showsWholePage,
  takesTyping,
  tallPart,
  typingZoom,
  wheelZoomsBoard,
  zoomToField,
} from '../src/lib/inline-view.ts';

const box = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const element = (value: Record<string, unknown>): BoardElement => {
  const made = normalizeElement(value);
  assert.ok(made, JSON.stringify(value));
  return made;
};

describe('the frame an embedded board asks for', () => {
  it('follows the shape of the board, neither too flat nor too tall', () => {
    assert.equal(frameShape(box(0, 0, 1600, 900), false), 0.5625);
    assert.equal(frameShape(box(0, 0, 3000, 600), false), 0.45);
    assert.equal(frameShape(box(0, 0, 600, 2000), false), 0.75);
  });

  it('follows one place on the board as it is', () => {
    assert.equal(frameShape(box(0, 0, 3000, 600), true), 0.2);
    assert.equal(frameShape(box(0, 0, 600, 2000), true), 2000 / 600);
  });

  it('reports side margins and available height for a tall part at its own scale', () => {
    assert.equal(tallPart(0.75, 800, 492), undefined);
    assert.deepEqual(tallPart(2, 768, 480), { shape: 2, across: 0.125, room: 0.5 });
    assert.deepEqual(tallPart(2, 240, 120), { shape: 2, across: 0.4, room: 0.1 });
  });

  it('has no shape without content', () => {
    assert.equal(frameShape(undefined, false), undefined);
    assert.equal(frameShape(box(4, 4, 0, 90), false), undefined);
  });
});

describe('the view of an embedded board', () => {
  it('shows all of the content in the middle, 48 px from the edges', () => {
    const camera = fitInline(box(100, 50, 1408, 792), 800, 492);
    assert.equal(camera.zoom, 0.5);
    assert.deepEqual(boardToScreen(camera, { x: 100, y: 50 }), { x: 48, y: 48 });
  });

  it('enlarges a small board to 200% and no further', () => {
    assert.equal(fitInline(box(0, 0, 40, 40), 800, 480).zoom, 2);
  });

  const content = box(0, 0, 1000, 1000);
  it('keeps half the view on the board on every side', () => {
    assert.deepEqual(holdInFrame({ x: 5000, y: 0, zoom: 1 }, content, 400, 200), { x: 800, y: 0, zoom: 1 });
    assert.deepEqual(holdInFrame({ x: -5000, y: 0, zoom: 1 }, content, 400, 200), { x: -200, y: 0, zoom: 1 });
    assert.deepEqual(holdInFrame({ x: 0, y: 5000, zoom: 2 }, content, 400, 200), { x: 0, y: 950, zoom: 2 });
    assert.deepEqual(holdInFrame({ x: 0, y: -5000, zoom: 2 }, content, 400, 200), { x: 0, y: -50, zoom: 2 });
  });

  it('keeps a board smaller than that whole in view', () => {
    assert.deepEqual(holdInFrame({ x: 900, y: -900, zoom: 1 }, box(0, 0, 100, 40), 400, 200), { x: 0, y: -160, zoom: 1 });
  });

  it('leaves a view that is within reach alone', () => {
    const edge: Camera = { x: 800, y: -100, zoom: 1 };
    assert.equal(holdInFrame(edge, content, 400, 200), edge);
  });
});

describe('gestures on an embedded board', () => {
  it('scrolls the page with the wheel, and zooms with Command or Ctrl (a pinch)', () => {
    assert.equal(wheelZoomsBoard({ ctrlKey: false, metaKey: false }), false);
    assert.equal(wheelZoomsBoard({ ctrlKey: true, metaKey: false }), true);
    assert.equal(wheelZoomsBoard({ ctrlKey: false, metaKey: true }), true);
  });

  it('drags the view once it has moved, and with the middle button always', () => {
    assert.equal(dragPansBoard(0, false), false);
    assert.equal(dragPansBoard(0, true), true);
    assert.equal(dragPansBoard(1, false), true);
    assert.equal(dragPansBoard(2, true), false);
  });

  it('counts a press as a click within 4 px', () => {
    assert.equal(isClick({ x: 10, y: 10 }, { x: 14, y: 10 }), true);
    assert.equal(isClick({ x: 10, y: 10 }, { x: 13, y: 13 }), false);
  });

  const key = (value: string, mods: Partial<Record<'altKey' | 'ctrlKey' | 'metaKey', boolean>> = {}) => ({ key: value, altKey: false, ctrlKey: false, metaKey: false, ...mods });
  it('zooms and resets by key', () => {
    assert.deepEqual(inlineKeyAction(key('+'), false), { kind: 'zoom', factor: 1.25 });
    assert.deepEqual(inlineKeyAction(key('='), false), { kind: 'zoom', factor: 1.25 });
    assert.deepEqual(inlineKeyAction(key('-'), false), { kind: 'zoom', factor: 0.8 });
    assert.deepEqual(inlineKeyAction(key('0'), true), { kind: 'reset' });
  });

  it('moves by arrow key only once the view has moved', () => {
    assert.equal(inlineKeyAction(key('ArrowDown'), false), undefined);
    assert.deepEqual(inlineKeyAction(key('ArrowDown'), true), { kind: 'pan', dx: 0, dy: -96 });
    assert.deepEqual(inlineKeyAction(key('ArrowLeft'), true), { kind: 'pan', dx: 96, dy: 0 });
  });

  it('leaves chords and other keys to the page', () => {
    assert.equal(inlineKeyAction(key('0', { metaKey: true }), true), undefined);
    assert.equal(inlineKeyAction(key('+', { ctrlKey: true }), true), undefined);
    assert.equal(inlineKeyAction(key('toString'), true), undefined);
  });
});

describe('typing in an embedded board', () => {
  it('zooms in on words too small to read', () => {
    assert.equal(typingZoom(6), 2.5);
    assert.equal(typingZoom(12), undefined);
    assert.equal(typingZoom(10), undefined);
    assert.equal(typingZoom(0), undefined);
  });

  it('zooms around the point clicked', () => {
    const before: Camera = { x: 0, y: 0, zoom: 0.4 };
    const at = { x: 400, y: 200 };
    const after = zoomToField(before, 2.5, at, box(380, 190, 60, 30), 800, 480);
    assert.equal(after.zoom, 1);
    assert.deepEqual(boardToScreen(after, { x: 1000, y: 500 }), at);
  });

  it('brings a field at the edge back into view', () => {
    const before: Camera = { x: 0, y: 0, zoom: 0.4 };
    const after = zoomToField(before, 2.5, { x: 20, y: 470 }, box(10, 460, 60, 16), 800, 480);
    // The field starts at board (25, 1150) and is 150 × 40 there.
    assert.deepEqual(boardToScreen(after, { x: 25, y: 1150 }), { x: 16, y: 424 });
  });

  it('leaves a field wider than the view where the click put it', () => {
    const after = zoomToField({ x: 0, y: 0, zoom: 1 }, 2, { x: 700, y: 240 }, box(100, 230, 650, 20), 800, 480);
    assert.equal(boardToScreen(after, { x: 700, y: 0 }).x, 700);
  });

  it('types into items with words, not into locked ones, web content or a bare arrow', () => {
    assert.equal(takesTyping(element({ id: 'n', type: 'note', x: 0, y: 0, text: 'A' })), true);
    assert.equal(takesTyping(element({ id: 'n', type: 'note', x: 0, y: 0, text: 'A', locked: true })), false);
    assert.equal(takesTyping(element({ id: 'c', type: 'container', x: 0, y: 0, w: 400, h: 300, text: 'A' })), true);
    assert.equal(takesTyping(element({ id: 'h', type: 'html', x: 0, y: 0, w: 400, h: 300, html: '<p>A</p>' })), false);
    assert.equal(takesTyping(element({ id: 'a', type: 'arrow', from: [0, 0], to: [90, 90] })), false);
    assert.equal(takesTyping(element({ id: 'a', type: 'arrow', from: [0, 0], to: [90, 90], label: 'yes' })), true);
  });
});

describe('what an address shows', () => {
  const note = (id: string, x: number, y: number, more: Record<string, unknown> = {}) => element({ id, type: 'note', x, y, text: id, ...more });
  const section = element({ id: 'plan', type: 'container', x: 0, y: 0, w: 1000, h: 800, text: 'Plan' });
  const inside = note('inside', 100, 100);
  const second = note('second', 500, 100, { groups: ['pair'] });
  const outside = note('outside', 3000, 100, { groups: ['pair'] });
  const among = element({ id: 'among', type: 'arrow', from: 'inside', to: 'second' });
  const leaving = element({ id: 'leaving', type: 'arrow', from: 'inside', to: 'outside' });
  const loose = element({ id: 'loose', type: 'arrow', from: [0, 0], to: [1000, 800] });
  const past = element({ id: 'past', type: 'arrow', from: [10, 10], to: [1001, 800] });
  const all = [section, inside, second, outside, among, leaving, loose, past];
  const ids = (hash: string) => itemsShownAt(hash, all).map((each) => each.id);

  it('shows a section with what is in it and the arrows among them', () => {
    assert.deepEqual(ids('#element=plan'), ['plan', 'inside', 'second', 'among', 'loose']);
  });

  it('shows an arrow with what it joins', () => {
    assert.deepEqual(ids('#element=leaving'), ['inside', 'outside', 'leaving']);
  });

  it('shows a group, or one item alone', () => {
    assert.deepEqual(ids('#group=pair'), ['second', 'outside']);
    assert.deepEqual(ids('#element=outside'), ['outside']);
  });

  it('shows everything when the place is not there', () => {
    assert.equal(itemsShownAt('#element=gone', all), all);
    assert.equal(itemsShownAt('#group=gone', all), all);
    assert.equal(itemsShownAt('', all), all);
  });

  it('opens the page an item or group is on', () => {
    const whole = { elements: all, paged: { inside: 'two', outside: 'two' } };
    assert.equal(pageShownAt('#element=inside', whole), 'two');
    assert.equal(pageShownAt('#element=plan', whole), FIRST_PAGE_ID);
    assert.equal(pageShownAt('#group=pair', whole), FIRST_PAGE_ID);
    assert.equal(pageShownAt('#page-two', whole), 'two');
    assert.equal(pageShownAt('#element=gone', whole), undefined);
    assert.equal(pageShownAt('', whole), undefined);
  });

  it('opens other pages only from an address of the board or a page', () => {
    assert.equal(showsWholePage(''), true);
    assert.equal(showsWholePage('#page-plan'), true);
    assert.equal(showsWholePage('#element=plan'), false);
    assert.equal(showsWholePage('#group=pair'), false);
  });
});
