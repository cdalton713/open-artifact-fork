/**
 * A page shown inside another artifact: how far it scrolls its own boxes for an element (client/page/stays-inside.ts),
 * the height a scroll of it asks for (page-around.ts) and how its calls pass through (browser-calls.ts).
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { goThrough } from '../src/frame/client/page/browser-calls.ts';

type ShiftInto = typeof import('../src/frame/client/page/stays-inside.ts').shiftInto;
let shiftInto: ShiftInto;
let heightAsked: typeof import('../src/frame/client/page/page-around.ts').heightAsked;

before(async () => {
  // The page modules read these as they load.
  const page = { parent: null, frameElement: null, name: '', addEventListener: () => undefined };
  Object.assign(globalThis, { window: page, document: { readyState: 'complete' }, location: { pathname: '/', hash: '' } });
  ({ shiftInto } = await import('../src/frame/client/page/stays-inside.ts'));
  ({ heightAsked } = await import('../src/frame/client/page/page-around.ts'));
});

describe('scrolling an element into a box', () => {
  const view = { start: 100, end: 300 };
  it("puts its start, its end or its middle on the box's", () => {
    const box = { start: 350, end: 400 };
    assert.equal(shiftInto(view, box, 'start'), 250);
    assert.equal(shiftInto(view, box, 'end'), 100);
    assert.equal(shiftInto(view, box, 'center'), 175);
  });
  it('nearest: not at all when it is in view or fills the box, else by the shorter way', () => {
    assert.equal(shiftInto(view, { start: 120, end: 180 }, 'nearest'), 0);
    assert.equal(shiftInto(view, { start: 100, end: 300 }, 'nearest'), 0);
    assert.equal(shiftInto(view, { start: 50, end: 500 }, 'nearest'), 0);
    assert.equal(shiftInto(view, { start: 280, end: 340 }, 'nearest'), 40, 'below: its end comes in');
    assert.equal(shiftInto(view, { start: 40, end: 140 }, 'nearest'), -60, 'above: its start does');
    assert.equal(shiftInto(view, { start: 250, end: 700 }, 'nearest'), 150, 'taller than the box and below: its start');
    assert.equal(shiftInto(view, { start: -400, end: 150 }, 'nearest'), -150, 'taller and above: its end');
  });
});

describe('the height a scroll asks for', () => {
  it('is the second number, or `top`; none when the call leaves it', () => {
    const calls: [unknown[], number | null][] = [
      [[0, 650], 650], [[{ top: 650 }], 650], [[{ top: 0, behavior: 'smooth' }], 0], [[0, -20], -20],
      [[{ left: 5 }], null], [[], null], [[0, NaN], null], [[0, '650'], null], [[null], null],
    ];
    for (const [args, height] of calls) assert.equal(heightAsked(args), height, JSON.stringify(args));
  });
});

describe('a browser function the page calls', () => {
  it('passes through with its object and arguments, a method and a read property alike, and keeps its name', () => {
    const seen: unknown[] = [];
    const box = {
      base: 2,
      add(n: number): number { return this.base + n; },
      get size(): number { return this.base * 10; },
    };
    goThrough(box, 'add', (browser, on, args) => (seen.push([on === box, args]), Number(browser(...args)) + 100));
    goThrough(box, 'size', (browser) => (seen.push('size'), browser()));
    assert.deepEqual([box.add(1), box.size, box.add.name], [103, 20, 'add']);
    assert.deepEqual(seen, [[true, [1]], 'size']);
    const fixed = Object.freeze({ add: () => 1 });
    goThrough(fixed, 'add', () => 2);
    goThrough(fixed, 'missing', () => 2);
    assert.equal(fixed.add(), 1);
  });
});
