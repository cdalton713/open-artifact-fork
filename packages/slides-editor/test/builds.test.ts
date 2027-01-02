import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, readSourceSlide, type Slide } from '@openartifactsai/slides-core';
import { buildPieces, keepsOwnLayer, leavesByItself, objectBuilds, ownAnimations, ownMotionSteps } from '../src/services/builds.ts';
import { deckMotionRules } from '../src/services/deck-motion.ts';
import { readMotionRules } from '../src/services/motion.ts';
import { autoRun, buildNumbers, buildPhases, buildSteps, playbackOptions, playedNumber, restingPhases } from '../src/services/present.ts';

const AT = 'position:absolute;left:10px;top:10px;width:300px;height:60px';
const inline = (body: string): Slide => compileSlide(`<section id="s">${body}</section>`, { id: 's', lints: false }).slide;

const KEYFRAMES = ['@keyframes fadeAway { from { opacity: 1 } to { opacity: 0 } }', '@keyframes rise { from { opacity: 0 } to { opacity: 1 } }', '@keyframes spin { to { transform: rotate(360deg) } }'];
const { keyframes } = readMotionRules(KEYFRAMES);
const deck = createSourceDeck(`${KEYFRAMES.join('\n')}
.away { animation: fadeAway 1s both }
.rise { animation: rise 600ms 100ms both }
.spin { animation: spin 2s linear infinite }`);
const source = (body: string): Slide => readSourceSlide(`<section id="s">${body}</section>`, deck, { id: 's', index: 0, lints: false }).slide;
const box = (attrs: string): string => `<div ${attrs} style="${AT};background:#fff"></div>`;

describe('objects that leave', () => {
  it('fades one without an animation away on its step', () => {
    const slide = source(box('data-timing="exit:true;step:1"'));
    const steps = buildSteps(slide);
    assert.deepEqual(steps.map(({ enter, exit, play }) => ({ enter, exit, play })), [{ enter: [], exit: [0], play: undefined }]);
    assert.equal(buildPhases(slide, steps, 0, false).get(0), 'shown');
    assert.equal(buildPhases(slide, steps, 1, true).get(0), 'exiting');
    assert.equal(buildPhases(slide, steps, 1, false).get(0), 'gone');
  });

  it('plays the animation the page gave it, instead of a fade over it', () => {
    const slide = source(box('class="away" data-timing="exit:true;step:2"'));
    const node = slide.children[0]!;
    const steps = buildSteps(slide);
    assert.deepEqual(steps.map(({ exit, play, order, ms }) => ({ exit, play, order, ms })), [{ exit: [], play: [0], order: 2, ms: 1000 }]);
    assert.deepEqual(ownMotionSteps(slide, node, steps), { starts: 0 });
    assert.equal(leavesByItself(slide, node, keyframes), true);
    assert.equal(restingPhases(slide).has(0), false);
  });

  it('lets a loop run from the start and fades it away on the step', () => {
    const slide = source(box('class="spin" data-timing="exit:true;step:2"'));
    const node = slide.children[0]!;
    const steps = buildSteps(slide);
    assert.deepEqual(steps.map(({ exit, play }) => ({ exit, play })), [{ exit: [0], play: undefined }]);
    assert.deepEqual(ownMotionSteps(slide, node, steps), { leaves: 0 });
    assert.equal(leavesByItself(slide, node, keyframes), false);
  });

  it('keeps a loop that does not leave out of the steps', () => {
    assert.deepEqual(buildSteps(source(box('class="spin" data-timing="step:2"'))), []);
  });

  it('has nothing leave as the slide appears', () => {
    assert.deepEqual(objectBuilds(inline(box('data-timing="effect:fade;exit:true;step:0"')).children[0]!), {});
  });

  it('comes in and leaves again', () => {
    const order = (attrs: string) => {
      const { in: enter, out } = objectBuilds(inline(box(attrs)).children[0]!);
      return [enter?.order, out?.order, out?.auto];
    };
    assert.deepEqual(order('data-build-in="rise 2" data-build-out="fade 4"'), [2, 4, false]);
    // Moved behind its exit, the exit follows on a click of its own.
    assert.deepEqual(order('data-build-in="rise 2" data-build-out="fade 4 auto" data-timing="step:4"'), [4, 5, false]);
    assert.deepEqual(order('data-build-in="rise 2" data-build-out="fade 4" data-timing="effect:scale;leaves:0"'), [2, undefined, undefined]);
    assert.deepEqual(order('data-timing="effect:scale;step:1;leaves:3"'), [1, 3, false]);
  });

  it('draws everything on a slide at rest, also what has left', () => {
    const slide = inline(box('data-build-out="fade 1"') + box('data-build-in="rise 2"') + `<p data-build-in="fade lines" data-build-out="fade" style="${AT}">a<br>b</p>`);
    const steps = buildSteps(slide);
    assert.equal(buildPhases(slide, steps, steps.length, false).get(0), 'gone');
    const resting = restingPhases(slide);
    assert.equal(resting.get(0), 'shown');
    assert.equal(resting.get(1), 'shown');
    const lines = resting.get(2);
    assert.ok(typeof lines === 'object');
    assert.equal(lines.whole, 'shown');
    assert.deepEqual([...lines.parts], [[0, 'shown'], [1, 'shown']]);
  });
});

describe('objects that come in part by part', () => {
  const steps = (body: string) => buildSteps(inline(body)).map(({ enter, exit, pieces, order }) => ({ enter, exit, pieces, order }));

  it('takes each line at its own step, and what follows without a number after them', () => {
    assert.deepEqual(steps(`<p data-build-in="fade lines" data-lines="step:0 | step:1 | step:2" style="${AT}">a<br>b<br>c</p>${box('data-build-in="fade"')}`), [
      { enter: [], exit: [], pieces: [[0, 0]], order: 1 },
      { enter: [], exit: [], pieces: [[0, 1]], order: 2 },
      { enter: [], exit: [], pieces: [[0, 2]], order: 3 },
      { enter: [1], exit: [], pieces: undefined, order: 4 },
    ]);
  });

  it('leaves lines without a step standing when another has one', () => {
    assert.deepEqual(buildPieces(inline(`<p data-build-in="fade lines" data-lines=" | step:1" style="${AT}">a<br>b</p>`).children[0]!, 'lines'), [{ piece: 1, after: 1 }]);
  });

  it('brings lines without steps one by one before the next number, blank ones passed over', () => {
    assert.deepEqual(buildPieces(inline(`<p style="${AT}">a<br><br>b</p>`).children[0]!, 'lines'), [{ piece: 0, after: 0 }, { piece: 2, after: 0.5 }]);
    const [first, second, third] = steps(`<p data-build-in="fade 3 lines" style="${AT}">a<br>b</p>${box('data-build-in="fade 4"')}`);
    assert.deepEqual([first!.order, second!.order, third!.order], [3, 3.5, 4]);
  });

  it('takes only the outermost items for points', () => {
    const list = inline(`<ul style="${AT}"><li>a<ul><li>a1</li></ul></li><li>b</li></ul>`).children[0]!;
    assert.deepEqual(buildPieces(list, 'points')?.map(({ piece }) => piece), [0, 2]);
    assert.deepEqual(buildPieces(list, 'lines')?.map(({ piece }) => piece), [0, 1, 2]);
  });

  it('takes the children of a box, unless there is only one', () => {
    const child = '<div style="position:absolute;left:0;top:0;width:10px;height:10px;background:#000"></div>';
    const pieces = (n: number) => buildPieces(inline(`<div style="${AT};background:#fff">${child.repeat(n)}</div>`).children[0]!, 'lines');
    assert.deepEqual(pieces(2)?.map(({ piece }) => piece), [0, 1]);
    assert.equal(pieces(1), null);
  });

  it('leaves whole', () => {
    const slide = inline(`<p data-build-in="fade lines" data-build-out="fade" style="${AT}">a<br>b</p>`);
    assert.deepEqual(buildSteps(slide).map(({ exit, pieces, order }) => ({ exit, pieces, order })), [
      { exit: [], pieces: [[0, 0]], order: 1 },
      { exit: [], pieces: [[0, 1]], order: 1.5 },
      { exit: [0], pieces: undefined, order: 2 },
    ]);
    const phase = buildPhases(slide, buildSteps(slide), 1, true).get(0);
    assert.ok(typeof phase === 'object');
    assert.deepEqual([...phase.parts], [[0, 'entering'], [1, 'before']]);
    assert.equal(phase.whole, 'shown');
  });
});

describe('build numbers', () => {
  it('counts on in the document from the highest number so far', () => {
    const slide = inline(box('data-build-in="fade"') + box('data-build-in="fade 5"') + box('data-build-in="fade"') + box(''));
    const { places, last } = buildNumbers(slide);
    assert.deepEqual([...places.values()], [1, 2, 6, 7]);
    assert.equal(last, 6);
    assert.equal(buildNumbers(inline('')).last, 0);
  });

  it('says which number has played', () => {
    const steps = buildSteps(inline(`<p data-build-in="fade 2 lines" style="${AT}">a<br>b</p>${box('data-build-in="fade 5"')}`));
    assert.deepEqual([0, 1, 2, 3].map((done) => playedNumber(steps, done)), [1, 1, 4, Infinity]);
    assert.equal(playedNumber([], 0), Infinity);
  });

  it('runs automatic steps on by themselves', () => {
    const steps = buildSteps(inline(box('data-build-in="fade 1"') + box('data-build-in="fade 2 auto"') + box('data-build-in="fade 3"')));
    assert.equal(autoRun(steps, 0), 0);
    assert.equal(autoRun(steps, 1), 1);
  });
});

describe('the page\u2019s own animations', () => {
  it('make their object a layer of its own, unless something else animates it', () => {
    const slide = source(box('class="rise"') + box('') + box('class="rise" data-timing="none"') + box('class="rise" data-timing="effect:fade;step:1"') + box('class="rise" data-timing="step:1"'));
    assert.deepEqual(slide.children.map((node) => keepsOwnLayer(slide, node)), [true, false, false, false, true]);
    assert.equal(ownAnimations(slide, slide.children[0]!)[0]!.name, 'rise');
  });
});

describe('what never stops by itself', () => {
  const plain = inline(box(''));
  const scene: Slide = { ...plain, children: [{ kind: 'embed', html: '', scene: true, style: {} }] };
  const picture = source(`<img src="/_blob/${'a'.repeat(32)}" style="${AT}">`);
  const endlessPictures = new Set([`/_blob/${'a'.repeat(32)}`]);
  const motion = (slides: Slide[], options?: Parameters<typeof playbackOptions>[1]) => playbackOptions(slides, options).motion;

  it('counts code frames, but not where they stand still', () => {
    assert.equal(motion([plain]), false);
    assert.equal(motion([plain, scene]), true);
    assert.equal(motion([scene], { showWindow: true }), false);
    assert.equal(motion([scene], { only: true }), false);
  });

  it('counts endless animations and SVG pictures of source slides', () => {
    assert.equal(motion([source(box('class="spin"'))], { showWindow: true }), true);
    assert.equal(motion([source(box('class="rise"'))]), false);
    assert.equal(motion([picture]), false);
    assert.equal(motion([picture], { endlessPictures, only: true }), true);
    assert.equal(motion([inline(`<img src="/_blob/${'a'.repeat(32)}" style="${AT}">`)], { endlessPictures }), false);
  });

  it('repeats only a show of several slides', () => {
    assert.equal(playbackOptions([{ ...plain, loop: true }]).repeat, false);
    assert.equal(playbackOptions([plain, { ...plain, loop: true }]).repeat, true);
  });
});

describe('deck motion', () => {
  it('has no rules without a deck', () => {
    assert.equal(deckMotionRules().keyframes.size, 0);
  });
});
