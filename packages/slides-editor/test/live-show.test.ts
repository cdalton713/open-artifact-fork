import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, pinNode, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { cardFace } from '../src/lib/card-face.ts';
import { setCardMode } from '../src/lib/cards.ts';
import { hasLiveFrame, mountedSlides, slideAhead, walkedAddress, walksDeck } from '../src/lib/live-show.ts';

const link = (name: string): string => `open-artifacts://artifact/art_a12345678${name}`;
const card = (href: string, rect: [number, number, number, number], live?: 'read'): SlideNode => {
  const [x, y, w, h] = rect;
  return pinNode(setCardMode(pinNode(cardFace(href, 'row', 'light'), { x, y, w, h }, false) as Parameters<typeof setCardMode>[0], live), { x, y, w, h }, false);
};
const WHOLE: [number, number, number, number] = [0, 0, 1920, 1080];
const SMALL: [number, number, number, number] = [200, 200, 900, 600];

const plain = (id: string): Slide => compileSlide('<section><h1>Words</h1></section>', { id }).slide;
const withCards = (id: string, ...children: SlideNode[]): Slide => ({ ...plain(id), children });
const withEmbed = (id: string, ...children: SlideNode[]): Slide => {
  const slide = compileSlide('<section><x-embed style="position:absolute;left:0;top:0;width:400px;height:300px"><template><p>Hi</p></template></x-embed></section>', { id }).slide;
  return { ...slide, children: [...slide.children, ...children] };
};
const whole = (id: string, href = link('01')): Slide => withCards(id, card(href, WHOLE, 'read'));

describe('live artifacts opening ahead in a show', () => {
  const live = withCards('live', card(link('01'), SMALL, 'read'));

  it('knows a slide with a live artifact from one with a link card or an embed beside it', () => {
    assert.equal(hasLiveFrame(live), true);
    assert.equal(hasLiveFrame(whole('w')), true);
    assert.equal(hasLiveFrame(plain('p')), false);
    assert.equal(hasLiveFrame(withCards('row', card(link('01'), [200, 200, 700, 124]))), false);
    assert.equal(hasLiveFrame(withEmbed('e', card(link('01'), SMALL, 'read'))), false);
  });

  it('opens those of the next slide only', () => {
    const [a, b] = [plain('a'), plain('b')];
    assert.equal(slideAhead([a, live, b], 0, false), live);
    assert.equal(slideAhead([a, b, live], 0, false), undefined);
    assert.equal(slideAhead([live, a], 1, false), undefined);
    assert.equal(slideAhead([live, a], 1, true), live, 'a show that repeats comes to the first slide again');
    assert.equal(slideAhead([live], 0, true), undefined);
  });

  it('waits while an embed is on screen', () => {
    assert.equal(slideAhead([withEmbed('e'), live], 0, false), undefined);
  });
});

describe('walking a deck inside the show', () => {
  it('takes a deck that fills its slide', () => {
    assert.equal(walksDeck([plain('a'), whole('w'), plain('b')], 1, 0), true);
  });

  it('leaves a frame beside other content, and a slide without one', () => {
    assert.equal(walksDeck([withCards('s', card(link('01'), SMALL, 'read'))], 0, 0), false);
    assert.equal(walksDeck([plain('a')], 0, 0), false);
    assert.equal(walksDeck([], 0, 0), false);
  });

  it('leaves a slide with steps or a time of its own', () => {
    assert.equal(walksDeck([whole('w')], 0, 2), false);
    assert.equal(walksDeck([{ ...whole('w'), advance: 5 }], 0, 0), false);
  });

  it('leaves one deck laid out over neighbouring slides', () => {
    const [one, two, other] = [whole('1', `${link('01')}#slide-~a`), whole('2', `${link('01')}#slide-~b`), whole('3', link('02'))];
    assert.equal(walksDeck([one, two], 0, 0), false);
    assert.equal(walksDeck([one, two], 1, 0), false);
    assert.equal(walksDeck([one, other, two], 0, 0), true);
  });

  it('asks the page of the deck to listen, at the same place', () => {
    assert.equal(walkedAddress('http://127.0.0.1:9001/a/art_1?toolbar=0#slide-~a'), 'http://127.0.0.1:9001/a/art_1?toolbar=0&open_artifacts_embed=1#slide-~a');
  });
});

describe('the slides mounted in a show', () => {
  const [a, b, c] = [plain('a'), whole('b'), whole('c', link('02'))];
  const deck = [a, b, c];
  const list = (...args: Parameters<typeof mountedSlides>): string[] => mountedSlides(...args).map(({ part, key }) => `${part}: ${key}`);

  it('keeps one element from ahead, over on screen, to leaving, and never moves it', () => {
    assert.deepEqual(list(deck, a, { ahead: b }), ['current: a', 'ahead: b']);
    assert.deepEqual(list(deck, b, { leaving: a, ahead: c }), ['leaving: leaving a', 'current: b']);
    assert.deepEqual(list(deck, b, { ahead: c }), ['current: b', 'ahead: c']);
    assert.deepEqual(list(deck, c, { leaving: b }), ['leaving: b', 'current: c']);
    assert.deepEqual(list(deck, b, { leaving: c, ahead: c }), ['current: b', 'leaving: c']);
    assert.deepEqual(list(deck, b, { ahead: c }), ['current: b', 'ahead: c']);
  });

  it('stands in the deck\u2019s order when the show starts again', () => {
    assert.deepEqual(list([b, a, c], c, { ahead: b }), ['ahead: b', 'current: c']);
  });

  it('lets a slide with motion leave as a copy', () => {
    const moving: Slide = { ...b, motion: { elements: {}, starting: {}, fragments: [] } };
    assert.deepEqual(list([a, moving, c], c, { leaving: moving }), ['leaving: leaving b', 'current: c']);
  });

  it('keeps a slide that is gone from the deck', () => {
    assert.deepEqual(list([a, c], a, { leaving: b }), ['leaving: b', 'current: a']);
  });
});
