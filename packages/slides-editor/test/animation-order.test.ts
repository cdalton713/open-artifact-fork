import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, readSourceSlide, serializeSlide, type Slide } from '@openartifactsai/slides-core';
import {
  animationAt,
  canMoveAnimation,
  canSplit,
  changeEffect,
  changeExit,
  changeStart,
  changeTiming,
  hasOwnAnimation,
  moveAnimationItem,
  nextAnimationStep,
  removeAnimation,
  setByLines,
  slideAnimations,
} from '../src/services/animation-order.ts';
import { readMotionRules } from '../src/services/motion.ts';
import { buildSteps } from '../src/services/present.ts';

const AT = 'position:absolute;left:10px;top:10px;width:300px;height:60px';
const inline = (body: string): Slide => compileSlide(`<section id="s">${body}</section>`, { id: 's', lints: false }).slide;
const box = (attrs = '', style = ''): string => `<div ${attrs} style="${AT};background:#fff${style}"></div>`;

const RULES = ['@keyframes fadeAway { from { opacity: 1 } to { opacity: 0 } }', '@keyframes rise { from { opacity: 0 } to { opacity: 1 } }', '@keyframes spin { to { transform: rotate(360deg) } }'];
const { keyframes } = readMotionRules(RULES);
const deck = createSourceDeck(`${RULES.join('\n')} .away { animation: fadeAway 1s both } .rise { animation: rise 600ms both } .spin { animation: spin 2s linear infinite }`);
const source = (body: string): Slide => readSourceSlide(`<section id="s">${body}</section>`, deck, { id: 's', index: 0, lints: false }).slide;

const seen = (slide: Slide, path = [0]) => {
  const item = animationAt(slide, path, keyframes);
  return item && { step: item.step, effect: item.effect, exit: item.exit, auto: item.auto };
};
const timing = (slide: Slide, child = 0) => slide.children[child]!.timing;

describe('taking an animation away', () => {
  it('goes back to what the page wrote, and turns that off the second time', () => {
    const page = inline(box('data-build-out="fade 1"'));
    assert.deepEqual(seen(page), { step: 1, effect: 'fade', exit: true, auto: false });

    const changed = changeEffect(page, [0], 'scale');
    assert.deepEqual(seen(changed), { step: 1, effect: 'scale', exit: true, auto: false });
    assert.deepEqual(changed.children[0]!.buildOut, page.children[0]!.buildOut);

    const back = removeAnimation(changed, [0]);
    assert.equal(timing(back), undefined);
    assert.match(serializeSlide(back), /data-build-out="fade 1"/);
    assert.deepEqual(buildSteps(back).map((step) => step.exit), [[0]]);

    const off = removeAnimation(back, [0]);
    assert.equal(timing(off), 'none');
    assert.match(serializeSlide(off), /data-build-out="fade 1"/);
    assert.equal(seen(off), undefined);
    assert.deepEqual(buildSteps(off), []);
  });

  it('gives an object that has only its page\u2019s exit one effect at a time', () => {
    const added = changeEffect(removeAnimation(inline(box('data-build-out="fade 1"')), [0]), [0], 'fade');
    assert.deepEqual(timing(added), { effect: 'fade', step: 1, auto: false, leaves: 0 });
    assert.deepEqual(buildSteps(added).map(({ enter, exit }) => [enter, exit]), [[[0], []]]);
    assert.equal(removeAnimation(added, [0]).children[0]!.buildOut?.effect, 'fade');
  });

  it('turns the page\u2019s own animation off, and shows what it would have brought in', () => {
    const page = source(box('class="rise"', ';opacity:0'));
    const off = removeAnimation(page, [0]);
    assert.equal(timing(off), 'none');
    assert.equal(off.children[0]!.style.opacity, '1');
  });
});

describe('changing an effect', () => {
  it('starts from the distance, time and easing of the new one', () => {
    const page = inline(box('data-timing="effect:move;step:2;x:40;y:10;duration:900ms;delay:200ms;easing:linear"'));
    assert.deepEqual(timing(changeEffect(page, [0], 'fade')), { effect: 'fade', step: 2, delay: 200 });
  });

  it('puts a new animation last, on a click', () => {
    const page = inline(box('data-build-in="fade 3"') + box());
    assert.equal(nextAnimationStep(page), 4);
    assert.deepEqual(timing(changeEffect(page, [1], 'rise'), 1), { effect: 'rise', step: 4, auto: false });
    assert.equal(nextAnimationStep(inline('')), 1);
    assert.equal(nextAnimationStep(inline(box('data-build-in="fade 50"'))), 50);
  });

  it('goes to an effect and back to the page\u2019s own animation', () => {
    const page = source(box('class="rise"'));
    assert.equal(hasOwnAnimation(page, [0]), true);
    assert.deepEqual(seen(page), { step: 0, effect: undefined, exit: false, auto: false });
    const scaled = changeEffect(changeTiming(page, [0], { step: 2 }), [0], 'scale', keyframes);
    assert.deepEqual(seen(scaled), { step: 2, effect: 'scale', exit: false, auto: false });
    const own = changeEffect(scaled, [0], undefined, keyframes);
    assert.deepEqual(timing(own), { step: 2 });
    assert.deepEqual(buildSteps(own).map((step) => step.play), [[0]]);
  });

  it('keeps an exit that is the page\u2019s own way out, and drops one that is not', () => {
    const away = source(box('class="away" data-timing="exit:true;step:2"'));
    assert.deepEqual(seen(away), { step: 2, effect: undefined, exit: true, auto: false });
    const faded = changeEffect(away, [0], 'fade', keyframes);
    assert.deepEqual(timing(faded), { effect: 'fade', exit: true, step: 2 });
    assert.deepEqual(timing(changeEffect(faded, [0], undefined, keyframes)), { exit: true, step: 2 });

    const risen = source(box('class="rise" data-timing="effect:fade;exit:true;step:2"'));
    assert.deepEqual(timing(changeEffect(risen, [0], undefined, keyframes)), { step: 2 });
  });
});

describe('entrance or exit', () => {
  it('gives an animation that plays with the slide a click at the end before it leaves', () => {
    const page = inline(box('data-timing="effect:fade;step:0"') + box('data-build-in="fade 1"'));
    const leaving = changeExit(page, [0], true);
    assert.deepEqual(seen(leaving), { step: 2, effect: 'fade', exit: true, auto: false });
    assert.deepEqual(buildSteps(leaving).map(({ enter, exit }) => [enter, exit]), [[[1], []], [[], [0]]]);
    assert.deepEqual(seen(changeExit(leaving, [0], false)), { step: 2, effect: 'fade', exit: false, auto: false });
  });

  it('turns a written build around', () => {
    assert.deepEqual(seen(changeExit(inline(box('data-build-in="rise 2"')), [0], true)), { step: 2, effect: 'rise', exit: true, auto: false });
    const entering = changeExit(inline(box('data-build-out="rise 2"')), [0], false);
    assert.deepEqual(seen(entering), { step: 2, effect: 'rise', exit: false, auto: false });
    assert.equal(buildSteps(entering).length, 1);
  });
});

describe('what starts an animation', () => {
  it('waits for a click, or follows by itself', () => {
    const page = inline(box('data-build-in="fade 1 auto"') + box('data-build-in="fade 2"'));
    assert.deepEqual(timing(changeStart(page, [0], 'click')), { auto: false });
    assert.deepEqual(timing(changeStart(page, [1], 'after'), 1), { auto: true });
    assert.deepEqual(timing(changeStart(page, [1], 'with'), 1), { with: true });
    assert.deepEqual(timing(changeStart(inline(box('data-timing="effect:fade;step:0"')), [0], 'click')), { effect: 'fade', step: 1 });
  });

  it('cannot be asked of a loop', () => {
    const [loop] = slideAnimations(source(box('class="spin"')), keyframes);
    assert.equal(loop!.fixed, true);
    assert.equal(loop!.step, 0);
    const [leaving] = slideAnimations(source(box('class="spin" data-timing="exit:true;step:2"')), keyframes);
    assert.deepEqual([leaving!.fixed, leaving!.exit, leaving!.step], [false, true, 2]);
  });
});

describe('line by line', () => {
  const text = (attrs: string) => inline(`<p ${attrs} style="${AT}">a<br>b</p>`);

  it('is offered where there is more than one line to bring in', () => {
    const can = (slide: Slide) => canSplit(slideAnimations(slide)[0]!);
    assert.equal(can(text('data-build-in="fade"')), true);
    assert.equal(can(text('data-build-out="fade"')), false);
    assert.equal(can(text('data-timing="effect:fade;step:0"')), false);
    assert.equal(can(inline(`<p data-build-in="fade" style="${AT}">a</p>`)), false);
    assert.equal(can(inline(box('data-build-in="fade"'))), false);
  });

  it('goes on and off a written build, and leaves nothing behind on settings', () => {
    const page = text('data-build-in="rise 2"');
    const split = setByLines(page, [0], true);
    assert.match(serializeSlide(split), /data-build-in="rise 2 lines"/);
    assert.equal(buildSteps(split).length, 2);
    assert.deepEqual(setByLines(split, [0], false).children[0], page.children[0]);

    const set = text('data-timing="effect:scale;step:1"');
    const lines = setByLines(set, [0], true);
    assert.equal(buildSteps(lines).length, 2);
    assert.equal(slideAnimations(lines)[0]!.effect, 'scale');
    assert.deepEqual(setByLines(lines, [0], false).children[0], set.children[0]);
    assert.equal(removeAnimation(lines, [0]).children[0]!.buildIn, undefined);
  });
});

describe('an animation that waits for a click on another element', () => {
  const page = inline(`<div id="map" style="${AT};background:#fff"></div>${box('data-build-in="fade"')}${box('data-build-in="fade on:map"')}${box('data-build-in="rise"')}`);
  const listed = (slide: Slide) => slideAnimations(slide).map(({ path, step, trigger, fixed }) => [path[0], step, trigger, fixed]);

  it('is listed by its place, and has no step to move it to', () => {
    assert.deepEqual(listed(page), [[1, 1, undefined, false], [2, 2, 'map', true], [3, 2, undefined, false]]);
    assert.equal(nextAnimationStep(page), 3);
    const lost = inline(box('data-build-in="fade on:map"') + box('data-build-in="fade"'));
    assert.deepEqual(listed(lost), [[0, 1, undefined, false], [1, 2, undefined, false]]);
  });

  it('is passed over when the ones around it trade places', () => {
    const items = slideAnimations(page);
    assert.deepEqual([canMoveAnimation(items, 0, 1), canMoveAnimation(items, 1, 1), canMoveAnimation(items, 2, -1)], [true, false, true]);
    assert.equal(moveAnimationItem(page, 1, 1), page);
    assert.deepEqual(buildSteps(moveAnimationItem(page, 0, 1)).filter((step) => !step.trigger).map((step) => step.enter), [[3], [1]]);
  });

  it('still waits for it after its settings change', () => {
    for (const changed of [changeEffect(page, [2], 'scale'), changeTiming(page, [2], { duration: 900 }), changeStart(page, [2], 'after'), changeExit(page, [2], true), setByLines(page, [2], true)]) {
      const item = animationAt(changed, [2])!;
      assert.deepEqual([item.trigger, item.fixed], ['map', true]);
      assert.deepEqual(buildSteps(changed).filter((step) => step.trigger).length, 1);
      assert.equal(nextAnimationStep(changed), 3);
    }
  });
});

describe('the order of the list', () => {
  const clip = (after: number | 'none') => `<img src="/_blob/${'a'.repeat(32)}" data-video="/_blob/${'b'.repeat(32)}" data-video-start="click" data-video-after="${after}" style="${AT}">`;
  const afterOf = (slide: Slide) => slide.children.flatMap((node) => (node.kind === 'image' ? [node.video?.after] : []));

  it('trades the numbers of two neighbours, and takes the clip behind one along', () => {
    const page = inline(box('data-build-in="fade 1"') + box('data-build-in="fade 3"') + clip(1) + clip(3) + clip('none'));
    assert.deepEqual(afterOf(page), [1, 3, 'none']);
    const moved = moveAnimationItem(page, 0, 1);
    assert.deepEqual(slideAnimations(moved).map(({ path, step }) => [path[0], step]), [[1, 1], [0, 3]]);
    assert.deepEqual(afterOf(moved), [3, 1, 'none']);
  });

  it('keeps a clip where another animation still plays before it', () => {
    const page = inline(box('data-build-in="fade 1"') + box('data-build-in="fade 1"') + clip(1));
    assert.deepEqual(afterOf(changeTiming(page, [0], { step: 4 })), [1]);
    assert.deepEqual(afterOf(changeTiming(inline(box('data-build-in="fade 1"') + clip(1)), [0], { step: 4 })), [4]);
    assert.deepEqual(afterOf(changeTiming(inline(box('data-build-in="fade 1"') + clip(1)), [0], { step: 0 })), [undefined]);
  });

  it('parts two that share a number, within the numbers there are', () => {
    const page = inline(box('data-build-in="fade 1"') + box('data-build-in="fade 1"'));
    const items = slideAnimations(page);
    assert.equal(canMoveAnimation(items, 1, -1), false);
    assert.equal(moveAnimationItem(page, 1, -1), page);
    assert.deepEqual(slideAnimations(moveAnimationItem(page, 0, 1)).map(({ path, step }) => [path[0], step]), [[1, 1], [0, 2]]);
  });

  it('does not let an exit go to the moment the slide appears', () => {
    const page = inline(box('data-timing="effect:fade;step:0"') + box('data-build-out="fade 1"'));
    assert.equal(canMoveAnimation(slideAnimations(page), 1, -1), false);
    assert.equal(canMoveAnimation(slideAnimations(page), 0, 1), false);
    assert.equal(moveAnimationItem(page, 0, 1), page);
  });
});
