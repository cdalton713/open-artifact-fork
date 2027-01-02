import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type Slide } from '@openartifactsai/slides-core';
import { clickTriggers, firingsAt, firingsLeft, ownStepsDone, playOrder } from '../src/services/click-triggers.ts';
import { buildNumbers, buildPhases, buildSteps } from '../src/services/present.ts';
import { wordsBroughtIn } from '../src/services/words-brought-in.ts';

const at = 'position:absolute;left:0;top:0;width:100px;height:60px;background:#ff0000';
const slide = (...builds: string[]): Slide =>
  compileSlide(`<section id="s"><div id="map" style="${at}"></div><div id="key" style="${at}"></div>${builds.map((build) => `<div style="${at}" ${build}></div>`).join('')}</section>`, { id: 's' }).slide;
const entering = (steps: ReturnType<typeof buildSteps>): number[] => steps.map((step) => step.enter[0] ?? step.exit[0]!);

const LIST = '<li>One</li><li>Two</li><li>Three</li>';
const listed = (build: string, rest = ''): Slide =>
  compileSlide(`<section id="s"><div id="map" style="${at}"></div><ul data-build-in="${build}" style="${at}">${LIST}</ul>${rest}</section>`, { id: 's' }).slide;
const parts = (phases: ReturnType<typeof buildPhases>, child = 1) => {
  const phase = phases.get(child);
  return phase && typeof phase === 'object' ? [phase.whole, ...phase.parts.values()] : phase;
};

describe('a list that comes in line by line when an element is clicked', () => {
  it('brings in a line a click, and starts over after the last', () => {
    const deck = listed('fade 2 lines on:map', `<p data-build-in="fade 1" style="${at}">First</p>`);
    assert.deepEqual(clickTriggers(deck).map((t) => [t.id, t.groups.map((group) => group.map((step) => step.pieces))]), [['map', [[[[1, 0]]], [[[1, 1]]], [[[1, 2]]]]]]);
    const fired = (clicks: number) => playOrder(deck, Array.from({ length: clicks }, (_, i) => ({ id: 'map', after: i }))).steps;
    assert.deepEqual(fired(0).map((step) => step.enter), [[2]]);
    const phases = (clicks: number, done = clicks) => parts(buildPhases(deck, fired(clicks), done, true));
    assert.deepEqual(phases(0), ['shown', 'before', 'before', 'before']);
    assert.deepEqual(phases(1), ['shown', 'entering', 'before', 'before']);
    assert.deepEqual(phases(2), ['shown', 'shown', 'entering', 'before']);
    assert.deepEqual(phases(4), ['shown', 'entering', 'shown', 'shown']);
    assert.deepEqual(parts(buildPhases(deck, fired(2), 3, false)), ['shown', 'shown', 'shown', 'before']);
  });

  it('brings all of them in on one click when they follow by themselves', () => {
    const [trigger] = clickTriggers(listed('fade auto lines on:map'));
    assert.deepEqual(trigger!.groups.map((group) => group.flatMap((step) => step.pieces)), [[[1, 0], [1, 1], [1, 2]]]);
  });

  it('starts over when it comes back after leaving', () => {
    const deck = compileSlide(`<section id="s"><div id="map" style="${at}"></div><ul data-build-in="fade 1 lines on:map" data-build-out="fade 5 on:map" style="${at}"><li>One</li><li>Two</li></ul></section>`, { id: 's' }).slide;
    const { steps } = playOrder(deck, [0, 1, 2, 3].map((after) => ({ id: 'map', after })));
    assert.deepEqual(parts(buildPhases(deck, steps, 3, false)), ['gone', 'shown', 'shown']);
    assert.deepEqual(parts(buildPhases(deck, steps, 4, false)), ['shown', 'shown', 'before']);
  });

  it('counts only the slide\u2019s own steps as the step it is on', () => {
    const order = playOrder(listed('fade 2 lines on:map', `<p data-build-in="fade 1" style="${at}">First</p>`), [0, 1].map((after) => ({ id: 'map', after })));
    assert.deepEqual([0, 1, 2, 3].map((done) => ownStepsDone(order, done)), [0, 0, 0, 1]);
  });

  it('says each line as it comes', () => {
    const deck = listed('fade lines on:map');
    const { steps } = playOrder(deck, [0, 1].map((after) => ({ id: 'map', after })));
    assert.deepEqual([wordsBroughtIn(deck, steps, 0, 1), wordsBroughtIn(deck, steps, 1, 2)], ['One', 'Two']);
    const boxed = compileSlide(`<section id="s"><div id="map" style="${at}"></div><div data-build-in="fade lines on:map" style="${at}"><p style="margin:0">Left</p><p style="margin:0">Right</p></div></section>`, { id: 's' }).slide;
    const order = playOrder(boxed, [0, 1].map((after) => ({ id: 'map', after }))).steps;
    assert.deepEqual([wordsBroughtIn(boxed, order, 0, 1), wordsBroughtIn(boxed, order, 1, 2)], ['Left', 'Right']);
  });
});

describe('builds without a number that wait for a click on an element', () => {
  const numbers = (deck: Slide) => buildSteps(deck).map(({ order, enter, trigger }) => [order, enter, trigger]);

  it('take no number from the ones after them, and share no step with them', () => {
    const deck = slide('data-build-in="fade"', 'data-build-in="fade on:map"', 'data-build-in="fade"', 'data-build-in="fade on:map"', 'data-build-in="fade"');
    assert.deepEqual(numbers(deck), [[1, [2], undefined], [2, [3], 'map'], [2, [4], undefined], [3, [5], 'map'], [3, [6], undefined]]);
    const { places, last } = buildNumbers(deck);
    assert.deepEqual([[...places.values()].slice(2), last], [[1, 2, 2, 3, 3], 3]);
    assert.deepEqual(playOrder(deck).steps.map((step) => step.order), [1, 2, 3]);
    assert.deepEqual(clickTriggers(deck).map((t) => t.groups.map(entering)), [[[3], [5]]]);
  });

  it('keep the way in and the way out of one object, and the lines of another, apart', () => {
    const deck = listed('fade lines on:map', `<div data-build-in="fade on:map" data-build-out="fade on:map" style="${at}"></div><div data-build-in="fade" style="${at}"></div>`);
    const steps = buildSteps(deck);
    assert.deepEqual(steps.map(({ enter, exit, pieces }) => [enter, exit, pieces ?? []]), [
      [[], [], [[1, 0]]], [[], [], [[1, 1]]], [[], [], [[1, 2]]], [[2], [], []], [[], [2], []], [[3], [], []],
    ]);
    assert.equal(steps.at(-1)!.order, 1);
  });

  it('are numbered like any other when the id names nothing', () => {
    const deck = slide('data-build-in="fade on:nowhere"', 'data-build-in="fade"');
    assert.deepEqual(numbers(deck), [[1, [2], undefined], [2, [3], undefined]]);
  });

  it('wait no more once their settings have them play with the slide', () => {
    const deck = slide('data-build-in="fade 2 on:map" data-timing="step:0"');
    assert.deepEqual(clickTriggers(deck), []);
    assert.deepEqual(numbers(deck).map(([, , trigger]) => trigger), [undefined]);
  });
});

describe('builds played by clicking an element', () => {
  it('stay out of the slide steps, an automatic one going with the click before it', () => {
    const deck = slide('data-build-in="fade 1"', 'data-build-in="fade 2 on:map"', 'data-build-in="fade 3 auto"', 'data-build-in="fade 4 on:map"', 'data-build-in="fade 5"');
    const triggers = clickTriggers(deck);
    assert.deepEqual(triggers.map((t) => [t.id, t.path, t.groups.map(entering)]), [['map', [0], [[3, 4], [5]]]]);
    assert.deepEqual(entering(playOrder(deck).steps), [2, 6]);
  });

  it('play where the show is, one group a click, and start over after the last', () => {
    const deck = slide('data-build-in="fade 1"', 'data-build-in="fade 2 on:map"', 'data-build-in="fade 3 on:map"');
    const fire = (...after: number[]) => entering(playOrder(deck, after.map((n) => ({ id: 'map', after: n }))).steps);
    assert.deepEqual(fire(0), [3, 2]);
    assert.deepEqual(fire(1), [2, 3]);
    assert.deepEqual(fire(0, 1, 2), [3, 4, 3, 2]);
  });

  it('are undone by stepping back past the click, and count as done after leaving the slide', () => {
    const deck = slide('data-build-in="fade 1"', 'data-build-in="fade 2 on:map"');
    const fired = [{ id: 'map', after: 1 }];
    assert.deepEqual(firingsAt(fired, 2), fired);
    assert.deepEqual(firingsAt(fired, 1), []);
    const order = playOrder(deck, firingsLeft(fired));
    assert.deepEqual([entering(order.past), entering(order.steps)], [[3], [2]]);
    const phases = buildPhases(deck, [...order.past, ...order.steps], order.past.length, false);
    assert.deepEqual([phases.get(2), phases.get(3)], ['before', 'shown']);
  });

  it('keep separate groups per trigger, and the usual order when the id names nothing', () => {
    const two = slide('data-build-in="fade 1 on:map"', 'data-build-in="fade 2 on:key"', 'data-build-out="fade 3 on:map"');
    assert.deepEqual(clickTriggers(two).map((t) => [t.id, t.groups.map(entering)]), [['map', [[2], [4]]], ['key', [[3]]]]);
    const dangling = slide('data-build-in="fade 1 on:nowhere"', 'data-build-in="fade 2"');
    assert.deepEqual(clickTriggers(dangling), []);
    assert.deepEqual(entering(playOrder(dangling, [{ id: 'nowhere', after: 0 }]).steps), [2, 3]);
  });
});
