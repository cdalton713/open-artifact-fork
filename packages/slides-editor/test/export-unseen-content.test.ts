import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, slideTitle, type Slide } from '@openartifactsai/slides-core';
import type { BleedBox } from '../src/services/bleed.ts';
import { crossesSlide, filterSpread, isUnseen, keptPaths, magicNeighbours, sameContent, shadowPast, withoutNodes, withoutPictures, type Ink } from '../src/services/export/unseen-content.ts';

const box = (l: number, t: number, w = 100, h = 60): BleedBox => ({ l, t, r: l + w, b: t + h });
const unseen = (ink: Ink, around?: number) => isUnseen(ink, 1920, 1080, around);
const slide = (inner: string, attrs = ''): Slide => compileSlide(`<section id="s" ${attrs}>${inner}</section>`, { id: 's' }).slide;
const at = (left: number, top = 0) => `position:absolute;left:${left}px;top:${top}px;width:100px;height:60px`;

describe('what an export leaves out', () => {
  it('is drawn wholly beside the slide', () => {
    assert.equal(unseen({ box: box(2000, 100), lines: [box(2000, 100)] }), true);
    assert.equal(unseen({ box: box(-100, 100), shows: true }), true);
    assert.equal(unseen({ box: box(0, 1080), shows: true }), true);
    assert.equal(unseen({ box: box(1900, 100), shows: true }), false);
    // Words that hang out of a box beside the slide.
    assert.equal(unseen({ box: box(2000, 100), lines: [box(1850, 100)] }), false);
  });

  it('is not something that draws nothing', () => {
    assert.equal(unseen({ box: box(2000, 100) }), false);
    assert.equal(unseen({ box: box(0, 0), parts: [{ box: box(2000, 100), shows: true }] }), true);
  });

  it('casts no shadow onto the slide', () => {
    assert.equal(unseen({ box: box(-120, 100), shows: true, past: 20 }), true);
    assert.equal(unseen({ box: box(-120, 100), shows: true, past: 21 }), false);
    assert.equal(unseen({ box: box(-120, 100), spread: 21, parts: [{ box: box(-120, 100), shows: true }] }), false);
    assert.equal(unseen({ box: box(-120, 100), shows: true }, 21), false);
  });

  it('may reach the slide only where its holder cuts it off', () => {
    const picture: Ink = { box: box(1850, 100), shows: true };
    assert.equal(unseen({ box: box(1950, 100, 400), parts: [picture, { box: box(2000, 100), shows: true }] }), false);
    assert.equal(unseen({ box: box(1950, 100, 400), cuts: true, parts: [picture, { box: box(2000, 100), shows: true }] }), true);
    assert.equal(unseen({ box: box(1950, 100, 400), cuts: true, shows: true, parts: [picture] }), true);
  });
});

describe('how far paint goes', () => {
  it('reads shadows, not the ones inside a box', () => {
    assert.equal(shadowPast('none'), 0);
    assert.equal(shadowPast('rgba(0, 0, 0, 0.5) 4px -10px 30px 5px'), 45);
    assert.equal(shadowPast('rgb(0, 0, 0) 0px 0px 90px 0px inset, rgb(1, 2, 3) 1px 2px 3px 0px'), 5);
    assert.equal(shadowPast('rgb(0, 0, 0) 0px 0px 0px -8px'), 0);
  });

  it('reads blurs and drop shadows', () => {
    assert.equal(filterSpread('none'), 0);
    assert.equal(filterSpread('blur(8px)'), 24);
    assert.equal(filterSpread('brightness(0.5) drop-shadow(rgba(0, 0, 0, 0.4) -12px 6px 10px) blur(2px)'), 48);
  });
});

describe('an empty place', () => {
  it('names no picture in its style', () => {
    assert.equal(withoutPictures('width: 4px; background: url("a (1).png") 0px 0px, url(b.png); color: red;'), 'width: 4px; background: none 0px 0px, none; color: red;');
    assert.equal(withoutPictures('width: 4px;'), 'width: 4px;');
  });
});

describe('what an export keeps out of sight', () => {
  it('comes in or goes out, is timed, or plays on a click', () => {
    const kept = (inner: string) => [...keptPaths(slide(inner))].sort();
    assert.deepEqual(kept(`<p style="${at(2000)}">Parked</p>`), []);
    assert.deepEqual(kept(`<p style="${at(2000)}">A</p><p style="${at(2000)}" data-build-in="fade">B</p>`), ['1']);
    assert.deepEqual(kept(`<p style="${at(2000)}" data-build-out="fade">A</p>`), ['0']);
    assert.deepEqual(kept(`<div id="map" style="${at(2000)}"><p>Map</p></div><p style="${at(0)}" data-build-in="fade on:map">B</p>`), ['0', '1']);
  });

  it('plays a sound', () => {
    const clip = (sound: string) => [...keptPaths(slide(`<img data-video="/_blob/0123456789abcdef0123456789abcdef" data-video-sound="${sound}" style="${at(2000)}">`))];
    assert.deepEqual([clip('on'), clip('off')], [['0'], []]);
  });

  it('is carried across the slide by a magic move', () => {
    const spot = (l: number, t = 100, unseenThere = true, turn = 'none') => ({ box: box(l, t), turn, unseen: unseenThere });
    const crosses = (a: ReturnType<typeof spot>, b: ReturnType<typeof spot>) => crossesSlide(a, b, 1920, 1080);
    assert.equal(crosses(spot(2000), spot(100, 100, false)), true);
    assert.equal(crosses(spot(2000), spot(-200)), true);
    assert.equal(crosses(spot(2000), spot(2400, 900)), false);
    assert.equal(crosses(spot(2000), spot(2400, 900, true, 'matrix(0, 1, -1, 0, ')), true);
    assert.equal(crosses(spot(2000), spot(2000)), false);
  });

  it('meets the slides a magic move leads to and comes from', () => {
    const deck = (kinds: string[], loop = '') => kinds.map((kind, i) => slide('', `${kind && `data-transition="${kind}"`} ${i === 0 ? loop : ''}`));
    const joined = (slides: Slide[]) => slides.map((_, i) => magicNeighbours(slides, i));
    assert.deepEqual(joined(deck(['magic', '', ''])), [[1], [0], []]);
    assert.deepEqual(joined(deck(['magic', 'fade', 'magic'])), [[1], [0], []]);
    assert.deepEqual(joined(deck(['fade', 'fade', 'magic'], 'data-loop')), [[2], [], [0]]);
    assert.deepEqual(joined(deck(['magic', 'magic'], 'data-loop')), [[1], [0]]);
    assert.deepEqual(joined(deck(['magic'], 'data-loop')), [[]]);
  });

  it('is the same content, wherever it is', () => {
    const [a, b, c] = slide(`<p id="a" style="${at(0)};color:#ff0000">Same</p><p id="b" style="${at(500)};color:#ff0000">Same</p><p style="${at(500)};color:#ff0000">Other</p>`).children;
    assert.deepEqual([sameContent(a!, b!), sameContent(b!, c!)], [true, false]);
  });
});

describe('the name of an exported slide', () => {
  it('does not say what was left out', () => {
    const deck = slide(`<div style="${at(0)}"><h1>Never seen</h1><p>Seen</p></div><p style="${at(0)}">After</p>`);
    assert.equal(slideTitle(deck), 'Never seen');
    assert.equal(slideTitle(withoutNodes(deck, new Set(['0.0']))), 'Seen');
    assert.equal(slideTitle(withoutNodes(deck, new Set(['0']))), 'After');
    assert.equal(withoutNodes(deck, new Set()), deck);
  });
});
