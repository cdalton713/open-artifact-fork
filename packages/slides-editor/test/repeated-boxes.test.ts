import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { nodeAt, nodeText, parseDeckIndex, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { isSlideFull, updateMatches, type DeckPlace, type MatchUpdate } from '../src/lib/repeated-boxes.ts';
import { configureDeck, slideText, useDeck } from '../src/state/deck.ts';

const footer = (words: string, more = ''): string => `<p id="template-footer" style="position:absolute;left:100px;top:980px;width:600px"${more}>${words}</p>`;

function load(files: Record<string, string>, css?: string, name = ''): void {
  const text = JSON.stringify({ v: 5, title: 'Deck', order: ['a', 'b', 'c'], ...(css ? { format: { v: 1, shared: ['project/deck.css'] } } : {}) });
  configureDeck(parseDeckIndex(text).index, css, Object.keys(files));
  useDeck.getState().load({
    title: 'Deck',
    readOnly: false,
    index: { text, hash: 'h-index' },
    slides: Object.fromEntries(Object.entries(files).map(([id, body]) => [id, { text: `<section id="${id}"${name}>${body}</section>`, hash: `h-${id}` }])),
  });
}

const places = (): DeckPlace[] => ['a', 'b', 'c'].map((id) => ({ id, entry: useDeck.getState().slides[id] }));
const slideNow = (id: string): Slide => useDeck.getState().slides[id]!.slide;
const update = (path: number[] = [0], source: SlideNode = nodeAt(slideNow('a'), path)!): MatchUpdate =>
  updateMatches(places(), 'a', source, (slide) => isSlideFull(slide, slideText(slide, useDeck.getState().slides[slide.id])));

function changed(result: MatchUpdate): Record<string, Slide> {
  assert.ok('slides' in result, JSON.stringify(result));
  return result.slides;
}

describe('a repeated box made the same on the other slides', () => {
  beforeEach(() => load({ a: footer('New Co'), b: footer('Old Co', ' data-locked=""'), c: `<h1>End</h1>${footer('New Co')}` }));

  it('changes the slides whose box differs, and leaves each its own lock', () => {
    const slides = changed(update());
    assert.deepEqual(Object.keys(slides), ['b']);
    assert.equal(nodeText(slides.b!.children[0]!), 'New Co');
    assert.equal(slides.b!.children[0]!.locked, slideNow('b').children[0]!.locked);
  });

  it('changes nothing when a slide has not been read', () => {
    load({ a: footer('New Co'), b: footer('Old Co') });
    assert.deepEqual(update(), { refused: 'unreadable', number: 3 });
    assert.equal(nodeText(slideNow('b').children[0]!), 'Old Co');
  });

  it('changes nothing when a slide that has the box is held or waits for a decision', () => {
    const { slides } = useDeck.getState();
    useDeck.setState({ slides: { ...slides, b: { ...slides.b!, held: 'broken' } } });
    assert.deepEqual(update(), { refused: 'unreadable', number: 2 });
    useDeck.setState({ slides: { ...slides, b: { ...slides.b!, conflict: { theirsText: null, theirsHash: null, theirsSlide: null, reason: 'deleted' } } } });
    assert.deepEqual(update(), { refused: 'unreadable', number: 2 });
  });

  it('passes over a held slide known not to have the box, but not one shown blank', () => {
    load({ a: footer('New Co'), b: '<h1>Other</h1>', c: footer('Old Co') });
    const { slides } = useDeck.getState();
    useDeck.setState({ slides: { ...slides, b: { ...slides.b!, held: 'broken' } } });
    assert.deepEqual(Object.keys(changed(update())), ['c']);
    useDeck.setState({ slides: { ...slides, b: { ...slides.b!, held: 'broken', slide: { ...slides.b!.slide, children: [] } } } });
    assert.deepEqual(update(), { refused: 'unreadable', number: 2 });
  });

  it('changes nothing when a slide would hold too many table cells', () => {
    const table = (id: string, rows: number): string =>
      `<table id="${id}" style="position:absolute;left:0;top:0;width:900px">${`<tr>${'<td>1</td>'.repeat(40)}</tr>`.repeat(rows)}</table>`;
    load({ a: table('template-t', 60), b: table('template-t', 1), c: `${table('template-t', 1)}${table('own', 60)}` });
    assert.deepEqual(update(), { refused: 'full', number: 3 });
  });
});

describe('a repeated box of a source deck', () => {
  const css = '.page { counter-increment: page } .foot { position: absolute; left: 100px; top: 980px; width: 600px } .foot::after { content: counter(page) }';
  const box = (words: string): string => `<div class="foot" id="template-foot"><p>${words}</p></div>`;

  it('keeps each page number, and is written into the markup of the slide', () => {
    load({ a: box('New Co'), b: `<h1>Start</h1>${box('Old Co')}`, c: box('New Co') }, css, ' class="page"');
    const slides = changed(update());
    assert.deepEqual(Object.keys(slides), ['b']);
    const foot = slides.b!.children[1]!;
    assert.ok(foot.kind === 'box');
    assert.deepEqual(foot.children.map(nodeText), ['New Co', '2']);
    assert.equal(slideText(slides.b!, useDeck.getState().slides.b), `<section id="b" class="page"><h1>Start</h1>${box('New Co')}</section>`);
  });
});
