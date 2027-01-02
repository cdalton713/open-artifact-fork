import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkSlidesProject, compileSlide, deckReading, readDeckSlide, readsAsSource, readSourceSlide, createSourceDeck, slideNotShownParts, type Slide, type TextNode } from '../src/index.ts';

const page = (inside: string, attributes = ''): string => `<section id="a"${attributes}>${inside}</section>`;
const INLINE = page('<p style="color:#ff0000;font-size:40px">Inline</p>');
const CLASSED = page('<p class="lead">Classed</p>');
const BARE = page('<h1>Bare</h1>');
/** Inline reading leaves the rules out; the source reader takes them. */
const OWN_STYLE = page('<style>.lead{color:#00ff00}</style><p class="lead" style="font-size:40px">Own</p>');
const SHEET = '.lead { color: #0000ff; font-size: 50px } h1 { font-size: 70px }';
const SOURCE = { format: { v: 1, shared: ['project/deck.css'] } };

const text = (slide: Slide): TextNode => slide.children.find((node): node is TextNode => node.kind === 'text')!;
const looks = (html: string, css: string | undefined, all: string[] = [html], index = {}) => {
  const read = readDeckSlide(html, deckReading(index, css, all), { id: 'a', lints: false });
  return { asSource: read.asSource, held: read.held, color: text(read.slide)?.style.color, size: text(read.slide)?.style['font-size'] };
};

describe('how a deck without a format key reads', () => {
  it('reads every slide inline when all are written so, whether or not a sheet is there', () => {
    for (const css of [undefined, SHEET]) {
      const reading = deckReading({}, css, [INLINE]);
      assert.equal(reading.shared, false);
      const read = readDeckSlide(INLINE, reading, { id: 'a', lints: false });
      assert.equal(read.asSource, false);
      assert.deepEqual(read.slide, compileSlide(INLINE, { id: 'a', lints: false }).slide);
    }
  });

  it('reads a slide inline reading loses a part of as a source slide of its own', () => {
    assert.equal(slideNotShownParts(compileSlide(OWN_STYLE, { id: 'a' }).slide).length, 1);
    const own = looks(OWN_STYLE, undefined, [INLINE, OWN_STYLE]);
    assert.deepEqual(own, { asSource: true, held: false, color: '#00ff00', size: '40px' });
    assert.equal(looks(INLINE, undefined, [INLINE, OWN_STYLE]).asSource, false);
  });

  it('reads slides against the sheet once one is written for it, and leaves inline ones alone', () => {
    assert.deepEqual(looks(CLASSED, SHEET, [INLINE, CLASSED]), { asSource: true, held: false, color: '#0000ff', size: '50px' });
    assert.deepEqual(looks(INLINE, SHEET, [INLINE, CLASSED]), { asSource: false, held: false, color: '#ff0000', size: '40px' });
    assert.equal(looks(BARE, SHEET).size, '70px');
    assert.equal(looks(page(''), SHEET, [page(''), CLASSED]).asSource, true);
  });

  it('keeps a classed slide inline when there is no sheet to read', () => {
    assert.equal(looks(CLASSED, undefined).asSource, false);
    assert.equal(looks(BARE, undefined).asSource, false);
  });

  it('holds a slide neither way of reading opens, for what the inline one says', () => {
    const broken = page('<p style="color:red">x</p><img src="https://example.com/a.png" alt="">');
    const read = readDeckSlide(broken, deckReading({}, undefined, [broken]), { id: 'a', lints: false });
    assert.equal(read.held, true);
    assert.equal(read.asSource, false);
    assert.deepEqual(read.diagnostics, compileSlide(broken, { id: 'a', lints: false }).diagnostics);
  });

  it('opens a slide whose heading holds a block, as two lines', () => {
    const nested = page('<h1 style="color:#ff0000">Title <div>sub</div></h1>');
    assert.equal(compileSlide(nested, { id: 'a', lints: false }).held, true);
    const read = readDeckSlide(nested, deckReading({}, undefined, [nested]), { id: 'a', lints: false });
    assert.deepEqual([read.asSource, read.held], [true, false]);
    assert.deepEqual(text(read.slide).runs, [{ text: 'Title\nsub' }]);
  });

  it('reads a flat slide inline in every deck', () => {
    const flat = page('<p class="lead" style="color:#ff0000">x</p>', ' data-flat');
    for (const index of [{}, SOURCE]) assert.equal(looks(flat, SHEET, [flat, CLASSED], index).asSource, false);
  });
});

describe('how a deck with a format key reads', () => {
  it('reads every slide against the sheet', () => {
    const reading = deckReading(SOURCE, SHEET, []);
    for (const html of [INLINE, CLASSED, BARE, page('')]) {
      assert.equal(readsAsSource(html, reading), true);
      assert.deepEqual(readDeckSlide(html, reading, { id: 'a', lints: false }).slide, readSourceSlide(html, createSourceDeck(SHEET), { id: 'a', lints: false }).slide);
    }
  });

  it('reads a format this editor does not know inline', () => {
    const reading = deckReading({ format: { v: 2, shared: [] } }, SHEET, [CLASSED]);
    assert.equal(readsAsSource(CLASSED, reading), false);
    assert.equal(reading.source, undefined);
  });
});

it('says of a slide what reading it says', () => {
  for (const css of [undefined, SHEET]) {
    for (const other of [INLINE, CLASSED]) {
      const reading = deckReading({}, css, [other]);
      for (const html of [INLINE, CLASSED, BARE, OWN_STYLE, page(''), page('<p style="color:var(--ink)">x</p>')]) {
        const read = readDeckSlide(html, reading, { lints: false });
        if (!read.held) assert.equal(readsAsSource(html, reading), read.asSource, html);
      }
    }
  }
});

describe('checks of a deck without a format key', () => {
  const check = (slides: Record<string, string>, css?: string, index: object = { v: 5, title: 'x', order: Object.keys(slides) }) => {
    const files = new Map([['deck.json', JSON.stringify(index)], ...Object.entries(slides).map(([id, html]) => [`slides/${id}.html`, html.replace('id="a"', `id="${id}"`)] as [string, string])]);
    if (css !== undefined) files.set('deck.css', css);
    return checkSlidesProject(files, { lints: false }).filter((d) => d.level !== 'info' || d.file === 'deck.css');
  };

  it('finds nothing wrong with inline and classed slides side by side', () => {
    assert.deepEqual(check({ one: INLINE, two: CLASSED }, SHEET), []);
    assert.deepEqual(check({ one: INLINE, two: OWN_STYLE }), []);
  });

  it('says when no slide uses the sheet, and reports the sheet when one does', () => {
    const css = `${SHEET} @import "x.css";`;
    assert.deepEqual(check({ one: INLINE }, css).map((d) => [d.file, d.level]), [['deck.css', 'info']]);
    assert.deepEqual(check({ one: INLINE, two: CLASSED }, css).map((d) => [d.file, d.level]), [['deck.css', 'warning']]);
  });

  it('takes keys left out or null as empty, and says when the deck opens read-only', () => {
    const readOnly = (index: object) => check({ one: INLINE }, undefined, index).filter((d) => /read-only/.test(d.message));
    assert.deepEqual(check({ one: INLINE }, undefined, { v: 5, title: 'x' }), []);
    assert.deepEqual(check({ one: INLINE }, undefined, { v: 5, title: 'x', order: null, sections: null, faces: null, format: null }), []);
    assert.equal(readOnly({ v: 5, title: 'x', order: 'one' }).length, 1);
    assert.equal(readOnly({ v: 5, title: 'x', order: ['one'], format: { v: 2, shared: [] } }).length, 1);
    assert.equal(readOnly({ v: 5, title: 'x', order: ['one'] }).length, 0);
  });
});

describe('checks of a slide with markup kept unshown', () => {
  const warned = (attributes: string, inside: string, index = {}) => {
    const deck = JSON.stringify({ v: 5, title: 'x', order: ['a'], ...index });
    const found = checkSlidesProject(new Map([['deck.json', deck], ['slides/a.html', page(inside, attributes)]]), { lints: false });
    return found.filter((d) => d.message.includes('data-not-shown')).map((d) => `${d.level} ${d.line}`);
  };
  const kept = 'data-not-shown="&lt;canvas&gt;&lt;/canvas&gt;"';

  it('warns once for each element that keeps some, and opens it', () => {
    for (const index of [{}, SOURCE]) {
      assert.deepEqual(warned('', `<p ${kept}>x</p>`, index), ['warning 1'], JSON.stringify(index));
      assert.deepEqual(warned(` ${kept}`, '<p>x</p>', index), ['warning 1'], JSON.stringify(index));
    }
    assert.deepEqual(warned('', '<p data-not-shown="">x</p><p data-not-shown>y</p>'), []);
    const read = compileSlide(page(`<p ${kept}>x</p>`), { id: 'a', lints: false });
    assert.equal(read.held, false);
  });
});
