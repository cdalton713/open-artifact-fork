import assert from 'node:assert/strict';
import { beforeEach, afterEach, describe, it, mock } from 'node:test';
import { BARS_REST_MS, barsMayRest, restBars, type PlayingView } from '../src/lib/play-bars.ts';

describe('when the bars may rest', () => {
  const prototype: PlayingView = { playing: true, stillInFit: false, fullScreen: false, embedded: false, commenting: false, hovers: true };
  it('while a prototype plays in the window', () => assert.equal(barsMayRest(prototype), true));
  for (const [name, change] of Object.entries({
    'a stopped screen (Properties open)': { playing: false },
    'a still artboard shown whole': { stillInFit: true },
    'full screen, which has its own bar': { fullScreen: true },
    'a canvas another page shows': { embedded: true },
    'comment mode': { commenting: true },
    'a device without a hovering pointer': { hovers: false },
  } satisfies Record<string, Partial<PlayingView>>)) {
    it(`never for ${name}`, () => assert.equal(barsMayRest({ ...prototype, ...change }), false));
  }
});

describe('the resting bars', () => {
  // A window 800 high, with bars above 60 and below 740.
  const setup = () => {
    const seen = { away: false, inUse: false, released: 0 };
    const rest = restBars({
      overBars: (y) => y < 60 || y >= 740,
      inUse: () => seen.inUse,
      letGo: () => void seen.released++,
      changed: (away) => void (seen.away = away),
    });
    rest.allow(true);
    return { rest, seen };
  };
  const pass = (ms: number): void => mock.timers.tick(ms);
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
  afterEach(() => mock.timers.reset());

  it('stay until the pointer has moved', () => {
    const { rest, seen } = setup();
    pass(BARS_REST_MS * 5);
    assert.equal(seen.away, false);
    rest.pointer(400);
    pass(BARS_REST_MS - 1);
    assert.equal(seen.away, false);
    pass(1);
    assert.equal(seen.away, true);
    assert.equal(seen.released, 1);
  });

  it('count from the first move off them, not the last', () => {
    const { rest, seen } = setup();
    rest.pointer(400);
    pass(600);
    rest.pointer(420);
    pass(400);
    assert.equal(seen.away, true);
  });

  it('stay under the pointer, and go once it has left them', () => {
    const { rest, seen } = setup();
    rest.pointer(30);
    pass(BARS_REST_MS * 3);
    assert.equal(seen.away, false);
    rest.pointer(400);
    pass(BARS_REST_MS - 1);
    assert.equal(seen.away, false);
    pass(1);
    assert.equal(seen.away, true);
  });

  it('come back at the top and the bottom edge, and not between', () => {
    for (const edge of [0, 59, 740, 799]) {
      const { rest, seen } = setup();
      rest.pointer(400);
      pass(BARS_REST_MS);
      rest.pointer(60);
      assert.equal(seen.away, true);
      rest.pointer(edge);
      assert.equal(seen.away, false, `at ${edge}`);
      rest.stop();
    }
  });

  it('go when the pointer leaves the window from one of them', () => {
    const { rest, seen } = setup();
    rest.pointer(5);
    rest.pointer(null);
    pass(BARS_REST_MS);
    assert.equal(seen.away, true);
  });

  it('wait for whatever uses them', () => {
    const { rest, seen } = setup();
    seen.inUse = true;
    rest.pointer(400);
    pass(BARS_REST_MS * 3);
    assert.equal(seen.away, false);
    assert.equal(seen.released, 0);
    seen.inUse = false;
    pass(BARS_REST_MS);
    assert.equal(seen.away, true);
  });

  it('come back for the keyboard, then rest again', () => {
    const { rest, seen } = setup();
    rest.pointer(400);
    pass(BARS_REST_MS);
    rest.reached();
    assert.equal(seen.away, false);
    pass(BARS_REST_MS);
    assert.equal(seen.away, true);
  });

  it('come back when they may no longer rest, and stay', () => {
    const { rest, seen } = setup();
    rest.pointer(400);
    pass(BARS_REST_MS);
    rest.allow(false);
    assert.equal(seen.away, false);
    rest.pointer(410);
    rest.reached();
    pass(BARS_REST_MS * 2);
    assert.equal(seen.away, false);
  });

  it('do not go under a pointer that already rests on them when play starts', () => {
    const { rest, seen } = setup();
    rest.allow(false);
    rest.pointer(20);
    rest.allow(true);
    rest.pointer(null);
    pass(BARS_REST_MS - 1);
    assert.equal(seen.away, false);
    pass(1);
    assert.equal(seen.away, true);
  });
});
