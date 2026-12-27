import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Place, fitZoom, fitted, isFitted, pinchStart, pinched, resized, settled, steppedZoom, toggledAt, viewerKeyOf, zoomLimits, zoomedAt } from '../src/code/diagram-zoom.ts';

const wide = { w: 2560, h: 640 };
const small = { w: 200, h: 80 };
const room = { w: 1280, h: 800 };
const phone = { w: 390, h: 700 };
/** The point of the diagram that is drawn at `at`. */
const under = (place: Place, at: { x: number; y: number }) => ({ x: (at.x - place.x) / place.zoom, y: (at.y - place.y) / place.zoom });
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 0.01, `${JSON.stringify(a)} is not ${JSON.stringify(b)}`);

describe('a diagram opened on its own', () => {
  it('opens whole, in the middle, clear of the buttons; a small one is drawn up to twice its size', () => {
    const place = fitted(wide, room);
    assert.equal(place.zoom, 1200 / 2560);
    assert.equal(place.x, 40);
    assert.equal(place.y, 56 + (800 - 56 - 72 - 300) / 2);
    assert.equal(fitted(small, room).zoom, 2);
    assert.equal(fitZoom({ w: 300, h: 6720 }, room), 0.1);
    assert.ok(fitted(wide, phone).zoom > 0.13);
  });

  it('zooms about the pointer, between the whole diagram and four times its size', () => {
    const at = { x: 700, y: 400 };
    const place = zoomedAt(fitted(wide, room), 2, at, wide, room);
    near(under(place, at), under(fitted(wide, room), at));
    assert.equal(zoomedAt(place, 90, at, wide, room).zoom, 4);
    assert.deepEqual(zoomedAt(place, 0.01, at, wide, room), fitted(wide, room));
    assert.deepEqual(zoomLimits(small, room), { least: 1, most: 4 });
  });

  it('steps by half and stops at its own size on the way', () => {
    assert.equal(steppedZoom(0.5, 'in'), 0.75);
    assert.equal(steppedZoom(0.9, 'in'), 1);
    assert.equal(steppedZoom(1, 'in'), 1.5);
    assert.equal(steppedZoom(1.1, 'out'), 1);
    assert.equal(steppedZoom(1.5, 'out'), 1);
    assert.ok(steppedZoom(1, 'out') < 0.67);
  });

  it('is dragged no further than its own ends, and stays in the middle where it fits', () => {
    const full = zoomedAt(fitted(wide, room), 1, { x: 640, y: 400 }, wide, room);
    assert.equal(settled({ ...full, x: 9000 }, wide, room).x, 40);
    assert.equal(settled({ ...full, x: -9000 }, wide, room).x, 1280 - 40 - 2560);
    assert.equal(settled({ ...full, y: 9000 }, wide, room).y, 56 + (800 - 56 - 72 - 640) / 2);
  });

  it('goes to its own size on a double-click and back to the whole on the next', () => {
    const at = { x: 900, y: 410 };
    const full = toggledAt(fitted(wide, room), at, wide, room);
    assert.equal(full.zoom, 1);
    near({ x: under(full, at).x, y: 0 }, { x: under(fitted(wide, room), at).x, y: 0 });
    assert.deepEqual(toggledAt(full, at, wide, room), fitted(wide, room));
    assert.equal(toggledAt(fitted(small, room), at, small, room).zoom, 4);
  });

  it('follows two fingers: the point between them stays between them, also as they move', () => {
    const start = pinchStart(zoomedAt(fitted(wide, phone), 1, { x: 195, y: 300 }, wide, phone), { x: 150, y: 300 }, { x: 250, y: 300 });
    const place = pinched(start, { x: 110, y: 320 }, { x: 310, y: 320 }, wide, phone);
    assert.equal(place.zoom, 2);
    near(under(place, { x: 210, y: 320 }), under(start.place, { x: 200, y: 300 }));
    assert.deepEqual(pinched(start, { x: 199, y: 300 }, { x: 201, y: 300 }, wide, phone), fitted(wide, phone));
  });

  it('still shows the whole after the window changes size, or else the same middle', () => {
    assert.deepEqual(resized(fitted(wide, room), wide, room, phone), fitted(wide, phone));
    const place = zoomedAt(fitted(wide, room), 1.5, { x: 640, y: 400 }, wide, room);
    const after = resized(place, wide, room, { w: 1000, h: 700 });
    assert.equal(after.zoom, 1.5);
    near(under(after, { x: 500, y: 350 }), under(place, { x: 640, y: 400 }));
    assert.ok(!isFitted(after, wide, { w: 1000, h: 700 }));
  });

  it('takes + − 0, Shift+1 wherever the layout has it, and the arrows', () => {
    const key = (k: string, more = {}) => viewerKeyOf({ key: k, shiftKey: false, altKey: false, ...more });
    assert.deepEqual([key('='), key('+', { shiftKey: true }), key('-'), key('0')], ['in', 'in', 'out', 'reset']);
    assert.equal(key('!', { shiftKey: true, code: 'Digit1' }), 'fit');
    assert.equal(key('+', { shiftKey: true, code: 'Digit1' }), 'fit');
    assert.deepEqual(key('ArrowRight'), { x: -80, y: 0 });
    assert.deepEqual(key('ArrowUp', { shiftKey: true }), { x: 0, y: 240 });
    assert.equal(key('Tab'), null);
    assert.equal(key('-', { altKey: true }), null);
  });
});
