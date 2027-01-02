import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { isFlatSlideHtml, parseDeckIndex, type Slide, type SlideNode, type TextNode } from '@openartifactsai/slides-core';
import { configureDeck, isDirty, saveBatch, savedSlideFiles, useDeck } from '../src/state/deck.ts';

/* A deck without a `format` key, whose slides are each read the way they are written. */

const SHEET = '.lead { color: #0000ff; font-size: 50px }';
const page = (id: string, inside: string): string => `<section id="${id}">${inside}</section>`;
const inline = (id: string, words = 'Inline'): string => page(id, `<p style="color:#ff0000;font-size:40px">${words}</p>`);
const classed = (id: string, words = 'Classed'): string => page(id, `<p class="lead">${words}</p>`);
const ownStyle = (id: string, words = 'Own'): string => page(id, `<style>.lead{color:#00ff00}</style>\n  <p class="lead" style="font-size:40px">${words}</p>`);
const file = (id: string): string => `project/slides/${id}.html`;

const doc = () => useDeck.getState();
let writes = 0;

function open(slides: Record<string, string>, css: string | null): void {
  const text = JSON.stringify({ v: 5, title: 'Deck', order: Object.keys(slides) });
  configureDeck(parseDeckIndex(text).index, css, Object.keys(slides), Object.values(slides));
  doc().load({
    title: 'Deck', readOnly: false, index: { text, hash: 'i' },
    slides: Object.fromEntries(Object.entries(slides).map(([id, html]) => [id, { text: html, hash: `h${++writes}` }])),
  });
}

/** What a save writes, acknowledged. */
function save(): Record<string, string | undefined> {
  const { batch, sent } = saveBatch(doc());
  doc().acknowledge(sent, Object.fromEntries(Object.keys(batch).map((path) => [path, `h${++writes}`])));
  assert.equal(isDirty(doc()), false);
  return Object.fromEntries(Object.entries(batch).map(([path, content]) => [path, content?.content]));
}

const slide = (id: string): Slide => doc().slides[id]!.slide;
const words = (node: SlideNode | undefined): TextNode => node as TextNode;
const color = (id: string): unknown => words(slide(id).children[0]).style.color;
const retype = (id: string, text: string): void =>
  doc().apply('Edit text', { slides: { [id]: { ...slide(id), children: slide(id).children.map((node, i) => (i === 0 ? { ...words(node), runs: [{ text }] } : node)) } } });

beforeEach(() => useDeck.setState(useDeck.getInitialState(), true));

describe('saving a deck without a format key', () => {
  it('writes an edit of a slide with its own style element into its markup, and leaves the index alone', () => {
    open({ one: inline('one'), two: ownStyle('two') }, null);
    assert.equal(doc().slides.two?.held, undefined);
    assert.equal(color('two'), '#00ff00');
    retype('two', 'Changed');
    assert.deepEqual(save(), { [file('two')]: ownStyle('two', 'Changed') });
    retype('two', 'Again');
    assert.deepEqual(save(), { [file('two')]: ownStyle('two', 'Again') });
  });

  it('keeps the class of a slide that takes its look from the sheet', () => {
    open({ one: inline('one'), two: classed('two') }, SHEET);
    assert.equal(color('two'), '#0000ff');
    retype('two', 'Changed');
    assert.deepEqual(save(), { [file('two')]: classed('two', 'Changed') });
  });

  it('writes an inline slide the same whether or not others use the sheet', () => {
    const written = [null, SHEET].flatMap((css) => ([{ one: inline('one') }, { one: inline('one'), two: classed('two') }] as Record<string, string>[]).map((slides) => {
      open(slides, css);
      retype('one', 'Changed');
      return save()[file('one')];
    }));
    assert.equal(new Set(written).size, 1);
    assert.match(written[0]!, /color:\s*#ff0000/);
    assert.doesNotMatch(written[0]!, /data-flat/);
  });

  it('saves a slide the sheet would reach otherwise flat, and only then', () => {
    for (const [slides, flat] of [[{ one: inline('one'), two: classed('two') }, true], [{ one: inline('one') }, false]] as const) {
      open(slides, SHEET);
      doc().apply('Add slide', { slides: { empty: { ...slide('one'), id: 'empty', children: [] } } });
      assert.equal(isFlatSlideHtml(save()[file('empty')]!), flat);
      doc().apply('Clear', { slides: { one: { ...slide('one'), children: [] } } });
      assert.equal(isFlatSlideHtml(save()[file('one')]!), flat);
    }
  });
});

describe('changes made elsewhere in a deck without a format key', () => {
  it('starts reading against the sheet when a slide written for it arrives, and stops when it goes', () => {
    open({ one: inline('one'), two: page('two', '<p style="color:#ff0000" data-not-shown="1">x</p>') }, SHEET);
    const one = slide('one');
    assert.equal(doc().remoteSlide('three', classed('three'), 'r1'), 'applied');
    assert.equal(color('three'), '#0000ff');
    assert.equal(slide('one'), one, 'an inline slide stays the slide it was');
    assert.equal(doc().remoteSlide('three', null, null), 'applied');
    assert.equal(doc().remoteSlide('four', page('four', '<p class="other" style="color:#111111">x</p>'), 'r2'), 'applied');
    assert.equal(color('four'), '#111111');
  });

  it('takes an edit of the sheet and keeps the undo steps of the slides it does not touch', () => {
    open({ one: inline('one'), two: classed('two') }, SHEET);
    retype('one', 'Changed');
    retype('two', 'Changed');
    save();
    const reread = (css: string | null): void => {
      if (configureDeck(doc().index, css, Object.keys(doc().slides), savedSlideFiles(doc().slides))) doc().rereadSlides();
    };
    const [one, two] = [slide('one'), slide('two')];
    reread(`${SHEET} .unused { color: red }`);
    assert.equal(slide('one'), one);
    assert.equal(slide('two'), two);
    reread(SHEET.replace('#0000ff', '#00ffff'));
    assert.equal(slide('one'), one);
    assert.equal(color('two'), '#00ffff');
    assert.deepEqual(doc().undoStep().spared, [2]);
  });

  it('merges edits of a classed slide in its own markup', () => {
    const two = (a: string, b: string) => page('two', `<p class="lead">${a}</p>\n<p class="lead">${b}</p>`);
    open({ one: inline('one'), two: two('A', 'B') }, SHEET);
    retype('two', 'Mine');
    assert.equal(doc().remoteSlide('two', two('A', 'Theirs'), 'r1'), 'merged');
    assert.deepEqual(save(), { [file('two')]: two('Mine', 'Theirs') });
  });

  it('takes the same look in other markup as the same slide, and edits that markup next', () => {
    open({ one: inline('one'), two: '<section id="two" style="font-size:32px;line-height:1.2"><p style="color:#0000ff;font-size:50px">Text</p></section>', three: classed('three') }, SHEET);
    assert.equal(doc().slides.two?.place, undefined);
    retype('two', 'Typed');
    assert.equal(doc().remoteSlide('two', classed('two', 'Typed'), 'r1'), 'same');
    assert.equal(isDirty(doc()), false);
    retype('two', 'More');
    assert.deepEqual(save(), { [file('two')]: classed('two', 'More') });
  });
});
