import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canEditInCard } from '@openartifactsai/editor-kit/card-in-use';
import { compileSlide, pinNode, pinnedRectOf, setSlideSize, type BoxNode, type Rect } from '@openartifactsai/slides-core';
import { cardFace, isStandardFace } from '../src/lib/card-face.ts';
import { bareAddress, cardAt, cardDestination, coversSlide, liveLook, placeIn, setCardMode, wholeSlideArtifact } from '../src/lib/cards.ts';

const self = 'art_1234567890';
const id = 'art_a1234567890';
const base = `open-artifacts://artifact/${id}`;
const href = base + '#slide-~intro';
const info = { title: 'Overview', type: 'slides' };
const host = { origin: 'http://127.0.0.1:9001', self, nested: false, editable: true };
describe('showing an artifact link on a slide', () => {
  it('restricts previews to links verified by the host and reduces permissions in a show', () => {
    const linked = { href, live: 'edit' as const };
    assert.equal(cardDestination(linked, host), undefined);
    assert.equal(cardDestination(linked, { ...host, self: id }, info), undefined);
    assert.equal(cardDestination(linked, { ...host, nested: true }, info)?.frame, undefined);
    assert.equal(cardDestination(linked, host, { ...info, type: 'unknown' })?.frame, undefined);
    assert.equal(cardDestination({ ...linked, href: 'https://other.example/a/' + id }, host, info), undefined);
    const edit = cardDestination(linked, host, info);
    assert.equal(edit?.href, host.origin + '/a/' + id + '#slide-~intro');
    assert.match(edit!.frame!, /open_artifacts_card=edit#slide-~intro$/);
    const showing = cardDestination(linked, { ...host, editable: false }, info);
    assert.match(showing!.frame!, /open_artifacts_card=read#slide-~intro$/);
    assert.match(cardDestination({ href: base, live: 'read' }, host, info)!.frame!, /#view-inline$/);
  });

  it('restores the original size after a permission change', () => {
    const rect = { x: 400, y: 400, w: 700, h: 124 };
    const block = pinNode(cardFace(href, 'row', 'light'), rect) as BoxNode;
    const read = setCardMode(block, 'read');
    const edit = setCardMode(read, 'edit');
    assert.deepEqual(edit.artifact, { href, live: 'edit', size: [700, 124] });
    assert.deepEqual(pinnedRectOf(read), pinnedRectOf(edit));
    const card = setCardMode(edit);
    assert.deepEqual(pinnedRectOf(card), rect);
    assert.deepEqual(card.artifact, { href });
  });

  it('offers changing it here for the types and places that allow it', () => {
    for (const [type, hash, allowed] of [
      ['slides', '', true], ['slides', '#slide-~intro', true], ['slides', '#slide-~intro.only', false], ['slides', '#slide-2', false], ['design', '#page-Home', true], ['design', '#frame-3', false],
      ['docs', '#h-1', true], ['sheets', '#tab-2', true], ['data', '', true], ['data', '#chart-1', false], ['motion', '', false], [undefined, '', false],
    ] as const) assert.equal(canEditInCard(type, hash), allowed, `${type} ${hash}`);
    const film = cardDestination({ href: base, live: 'edit' }, host, { ...info, type: 'motion' });
    assert.equal(film?.editable, false);
    assert.match(film!.frame!, /open_artifacts_card=read$/);
  });

  const row = (rect: Rect): BoxNode => pinNode(cardFace(href, 'row', 'light'), rect) as BoxNode;
  const rearranged = (rect: Rect): BoxNode => {
    const node = row(rect);
    return { ...node, children: node.children.slice(0, 1) };
  };

  it('opens a card into a frame about the same middle, on the slide', () => {
    assert.deepEqual(pinnedRectOf(setCardMode(row({ x: 640, y: 484, w: 640, h: 112 }), 'read')), { x: 400, y: 225, w: 1120, h: 630 });
    assert.deepEqual(pinnedRectOf(setCardMode(row({ x: 0, y: 900, w: 640, h: 112 }), 'read')), { x: 0, y: 450, w: 1120, h: 630 });
    assert.deepEqual(pinnedRectOf(setCardMode(row({ x: 0, y: 0, w: 1700, h: 300 }), 'read')), { x: 290, y: 0, w: 1120, h: 630 });
    assert.deepEqual(pinnedRectOf(setCardMode(row({ x: 640, y: 484, w: 640, h: 112 }), 'read', { w: 800, h: 600 })), { x: 560, y: 240, w: 800, h: 600 });
  });

  it('leaves the size and place of a card over the whole slide, and of a tall one laid out by hand', () => {
    const whole = { x: 0, y: 0, w: 1920, h: 1080 };
    assert.deepEqual(pinnedRectOf(setCardMode(row(whole), 'read')), whole);
    const tall = { x: 100, y: 100, w: 640, h: 300 };
    const live = setCardMode(rearranged(tall), 'read');
    assert.deepEqual(pinnedRectOf(live), tall);
    assert.deepEqual(live.artifact, { href, live: 'read' });
    assert.deepEqual(pinnedRectOf(setCardMode(live)), tall);
    assert.deepEqual(pinnedRectOf(setCardMode(rearranged({ ...tall, h: 224 }), 'read')), { x: 0, y: 0, w: 1120, h: 630 });
  });

  it('makes a card of a live frame written with its sides only', () => {
    const slide = compileSlide(`<section id="a"><div data-artifact="${href}" data-live style="position:absolute;inset:0"><p>Plan</p></div></section>`, { id: 'a' }).slide;
    assert.ok(coversSlide(slide.children[0]!));
    const standard: BoxNode = { ...cardFace(href, 'slide', 'light'), artifact: { href, live: 'read' }, style: slide.children[0]!.style };
    assert.deepEqual(pinnedRectOf(setCardMode(standard)), { x: 640, y: 484, w: 640, h: 112 });
  });

  it('remembers how a frame was shown, and its size unless it was the whole slide', () => {
    const live = (rect: Rect): BoxNode => ({ ...row(rect), artifact: { href, live: 'edit' } });
    assert.deepEqual(liveLook(live({ x: 10, y: 10, w: 800, h: 600 })), { live: 'edit', size: { w: 800, h: 600 } });
    assert.deepEqual(liveLook(live({ x: 0, y: 0, w: 1920, h: 1080 })), { live: 'edit' });
    assert.equal(liveLook(row({ x: 10, y: 10, w: 800, h: 600 })), undefined);
  });

  it('knows a card a person rearranged', () => {
    assert.equal(isStandardFace(row({ x: 0, y: 0, w: 640, h: 112 })), true);
    assert.equal(isStandardFace(rearranged({ x: 0, y: 0, w: 640, h: 112 })), false);
  });

  it('tells an address from the place in it', () => {
    assert.equal(bareAddress(href), base);
    assert.equal(placeIn(href), '#slide-~intro');
    assert.equal(placeIn(base), '');
  });
});

describe('a slide that is an artifact', () => {
  const slideOf = (body: string) => compileSlide(`<section id="a">${body}</section>`, { id: 'a' }).slide;
  const box = (style: string, live = ' data-live="read"') => `<div data-artifact="${href}"${live} style="position:absolute;${style}"><p>Plan</p></div>`;

  it('is one with a live artifact over all of it and no embed', () => {
    assert.equal(wholeSlideArtifact(slideOf('<h2>Plan</h2>' + box('inset:0')))?.href, href);
    assert.equal(wholeSlideArtifact(slideOf(box('left:0;top:0;width:100%;height:100%')))?.href, href);
    assert.equal(wholeSlideArtifact(slideOf(box('inset:0', ''))), undefined);
    assert.equal(wholeSlideArtifact(slideOf(box('inset:40px'))), undefined);
    assert.equal(wholeSlideArtifact(slideOf(box('inset:0') + '<x-embed style="position:absolute;left:0;top:0;width:80px;height:60px"><p>Clock</p></x-embed>')), undefined);
  });

  it('goes by the size of the deck\u2019s own slides', () => {
    const slide = slideOf(box('left:0;top:0;width:1440px;height:1080px'));
    assert.equal(wholeSlideArtifact(slide), undefined);
    setSlideSize('4:3');
    try {
      assert.equal(wholeSlideArtifact(slide)?.href, href);
      assert.equal(pinnedRectOf(setCardMode(pinNode(cardFace(href, 'row', 'light'), { x: 400, y: 484, w: 640, h: 112 }) as BoxNode, 'read'))?.w, 1120);
    } finally {
      setSlideSize('16:9');
    }
  });

  it('takes only an object of the slide for a card with controls', () => {
    const slide = slideOf(box('inset:40px') + `<div data-group style="position:absolute;left:0;top:0;width:900px;height:600px">${box('left:0;top:0;width:400px;height:300px')}</div><p>Text</p>`);
    assert.ok(cardAt(slide, [0]));
    assert.equal(cardAt(slide, [1]), undefined);
    assert.equal(cardAt(slide, [1, 0]), undefined);
    assert.equal(cardAt(slide, [2]), undefined);
  });
});
