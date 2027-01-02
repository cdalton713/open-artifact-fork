import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, patchSourceSlide, plainSpaces, readSourceSlide, serializeSlide, type TextNode } from '../src/index.ts';

const NBSP = String.fromCharCode(0xa0);
const read = (body: string) => compileSlide(`<section>${body}</section>`, { id: 's', lints: false }).slide;
const written = (body: string): string => {
  const out = serializeSlide(read(body));
  assert.equal(serializeSlide(compileSlide(out, { id: 's', lints: false }).slide), out);
  return /<(p|ul|div data-text)\b[^]*<\/\1>/.exec(out.replace(/data-text(?=[ >])/g, 'data-text'))?.[0] ?? out;
};
const text = (body: string): string => (read(body).children[0] as TextNode).runs.map((run) => run.text).join('');

describe('no-break spaces', () => {
  it('reads the ones that hold a row of spaces open as spaces, and writes them back', () => {
    for (const [html, words] of [
      ['<p>a &nbsp;&nbsp;b</p>', 'a   b'],
      ['<p>a &nbsp;<b>b</b></p>', 'a  b'],
    ] as const) {
      assert.equal(text(html), words);
      assert.equal(written(html), html);
    }
  });

  it('keeps the ones a person wrote', () => {
    for (const html of ['<p>12&nbsp;kg</p>', '<p>a <b>&nbsp;b</b></p>', '<p>a &nbsp;<b>&nbsp;b</b></p>', '<p>a &nbsp;<br>b</p>', '<p>a &nbsp; b</p>', '<p>&nbsp;&nbsp;a</p>', '<p>a &nbsp;</p>']) {
      assert.ok(text(html).includes(NBSP), html);
      assert.equal(written(html), html);
    }
    assert.deepEqual(plainSpaces([{ text: `a ${NBSP}` }]), [{ text: `a ${NBSP}` }]);
  });

  it('writes a space that follows another across phrases as one that stays', () => {
    const slide = read('<p>a</p>');
    (slide.children[0] as TextNode).runs = [{ text: 'a ' }, { text: ' b', marks: { b: true } }];
    const html = serializeSlide(slide);
    assert.match(html, /<p>a <b>&nbsp;b<\/b><\/p>/);
    assert.equal((compileSlide(html, { id: 's' }).slide.children[0] as TextNode).runs.map((run) => run.text).join('').length, 4);
  });
});

describe('the space between two phrases', () => {
  it('has only what both sides share', () => {
    for (const [html, out] of [
      ['<p>Hi <u>there </u>you</p>', '<p>Hi <u>there</u> you</p>'],
      ['<p><b>a </b><b>b</b></p>', '<p><b>a b</b></p>'],
      ['<p><u>a</u> <u>b</u></p>', '<p><u>a</u> <u>b</u></p>'],
      ['<p><u>a</u><u> </u>b</p>', '<p><u>a</u> b</p>'],
      ['<p><a href="https://a.b">link </a>and</p>', '<p><a href="https://a.b">link</a> and</p>'],
      ['<p><b>a </b><i><b>b</b></i></p>', '<p><b>a </b><b><i>b</i></b></p>'],
      ['<p><sup>a </sup>b</p>', '<p><sup>a</sup> b</p>'],
      ['<p><span style="color:#ff0000">a </span><span style="color:#0000ff">b</span></p>', '<p><span style="color:#ff0000">a</span> <span style="color:#0000ff">b</span></p>'],
      ['<p><u>a </u> <b> b</b></p>', '<p><u>a</u><b> b</b></p>'],
      ['<p><u>a <br>b</u></p>', '<p><u>a</u><br><u>b</u></p>'],
      ['<p><u>a &nbsp;</u>b</p>', '<p><u>a &nbsp;</u>b</p>'],
    ] as const) assert.equal(written(html), out);
  });

  it('takes a size of its own only when both sides have the same type', () => {
    const [, space] = (read('<p><span data-words style="font-size:80px">Big </span>small</p>').children[0] as TextNode).runs;
    assert.deepEqual(space, { text: ' small' });
    assert.equal(written('<p><span data-words="math" style="font-size:80px">x </span><span data-words="math">y</span></p>'), '<p><span data-words="math" style="font-size:80px">x</span><span data-words="math"> y</span></p>');
  });
});

describe('tabs', () => {
  it('are text where there are tab stops for them', () => {
    for (const html of ['<p data-tabs="300">a&#9;b</p>', '<p data-tabs="300">a &#9;<b> b</b></p>', '<p data-tabs="300"><u>a&#9;</u>b</p>', '<p data-tabs="300">a&#9;<br>&#9;b</p>', '<p data-tabs="300">a &#9; &nbsp;b</p>']) assert.equal(written(html), html);
    assert.equal(text('<p data-tabs="300">a&Tab;b&#x9;c</p>'), 'a\tb\tc');
    assert.match(serializeSlide(read('<ul data-tabs="300"><li>a&#9;b</li></ul>')), /<li>a&#9;b<\/li>/);
    assert.match(serializeSlide(read('<div data-text data-tabs="300"><p>a&#9;b</p><ul><li>c&#9;d</li></ul></div>')), /<p>a&#9;b<\/p>[^]*<li>c&#9;d<\/li>/);
  });

  it('are white space elsewhere, and where one was only typed in the file', () => {
    assert.equal(text('<p>x&#9;y &#9;z</p>'), 'x y z');
    assert.equal(text('<p data-tabs="300">a\tb</p>'), 'a b');
  });

  it('stay in a slide written with classes', () => {
    const deck = createSourceDeck('.row{font-size:40px}');
    const html = '<section id="s">\n<p class="row" data-tabs="300">A&#9;B\tC</p>\n<pre data-tabs="300">x&#9;y\tz</pre>\n</section>';
    const source = readSourceSlide(html, deck, { id: 's', lints: false });
    assert.equal((source.slide.children[0] as TextNode).runs[0]!.text, 'A\tB C');
    assert.equal((source.slide.children[1] as TextNode).runs[0]!.text, 'x\ty z');
    const edited = structuredClone(source.slide);
    (edited.children[0] as TextNode).runs = [{ text: 'A\tnew\tC' }];
    assert.equal(patchSourceSlide(html, source.slide, edited, deck, { id: 's' }), html.replace('A&#9;B\tC', 'A&#9;new&#9;C'));
  });
});
