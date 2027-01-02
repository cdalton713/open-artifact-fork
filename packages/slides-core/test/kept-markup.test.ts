import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  compileSlide, createSourceDeck, hasNoVisibleContent, patchSourceSlide, readSourceSlide, serializeSlide, slideNotShownParts,
  type BoxNode, type ImageNode, type Slide, type SlideNode, type TextNode,
} from '../src/index.ts';

const deck = createSourceDeck('.big{font-size:60px}');
const MIXED = '<section id="s"><p>a</p><my-card data-x="1"></my-card><script>1</script></section>';
const flat = (html: string) => compileSlide(html, { id: 's', lints: false });
const source = (html: string) => readSourceSlide(html, deck, { id: 's', lints: false });
const errors = (read: { diagnostics: { level: string }[] }) => read.diagnostics.filter(({ level }) => level === 'error');

function retext(slide: Slide, text: string, at = 0): Slide {
  const children: SlideNode[] = slide.children.map((node, i) => (i === at && node.kind === 'text' ? { ...node, runs: [{ text }] } : node));
  return { ...slide, children };
}

function patch(html: string, edit: (slide: Slide) => Slide): string {
  const { slide } = source(html);
  const out = patchSourceSlide(html, slide, edit(slide), deck, { id: 's' });
  assert.ok(out !== undefined, 'the edit fits in the file');
  return out;
}

describe('markup a slide cannot show', () => {
  it('leaves the slide open for editing', () => {
    for (const read of [flat(MIXED), source(MIXED)]) {
      assert.equal(read.held, false);
      assert.deepEqual(errors(read), []);
      const [text, card] = read.slide.children as [TextNode, ImageNode];
      assert.equal(text.runs[0]!.text, 'a');
      assert.equal(card.kind, 'image');
      assert.equal(card.notShown, '<my-card data-x="1"></my-card>');
      assert.ok(hasNoVisibleContent(card));
      assert.equal(read.slide.notShown, '<script>1</script>');
      assert.deepEqual(slideNotShownParts(read.slide), ['<script>1</script>', '<my-card data-x="1"></my-card>']);
    }
  });

  it('is there once after two edits of an inline slide', () => {
    const once = serializeSlide(retext(flat(MIXED).slide, 'b'));
    const twice = serializeSlide(retext(flat(once).slide, 'c'));
    assert.match(twice, /<p>c<\/p>/);
    assert.equal(twice.match(/&#60;my-card/g)?.length, 1);
    assert.equal(twice.match(/&#60;script/g)?.length, 1);
    assert.doesNotMatch(twice, /<script|<my-card/);
    assert.equal(serializeSlide(flat(twice).slide), twice);
  });

  it('keeps its bytes and place through edits of a source slide', () => {
    const once = patch(MIXED, (slide) => retext(slide, 'b'));
    assert.equal(once, MIXED.replace('>a<', '>b<'));
    assert.equal(patch(once, (slide) => retext(slide, 'c')), MIXED.replace('>a<', '>c<'));
  });

  it('stays between the same elements when elements come and go', () => {
    const html = '<section id="s"><style>.x{color:#111111}</style><p>a</p><script>1</script><p>b</p><link rel="x" href="y"><p>c</p><aside>n</aside></section>';
    const removed = patch(html, (slide) => ({ ...slide, children: slide.children.filter((_, i) => i !== 1) }));
    assert.match(removed, /^<section id="s">\s*<style>\.x\{color:#111111\}<\/style>\s*<p>a<\/p>\s*<script>1<\/script>\s*<link rel="x" href="y">\s*<p>c<\/p>\s*<aside>n<\/aside>\s*<\/section>$/);
    const added = patch(html, (slide) => ({ ...slide, children: [...slide.children, { kind: 'text', tag: 'p', style: {}, runs: [{ text: 'd' }] }] }));
    assert.match(added, /<p>a<\/p>\s*<script>1<\/script>\s*<p>b<\/p>\s*<link rel="x" href="y">\s*<p>c<\/p>\s*<p>d<\/p>\s*<aside>/);
  });

  it('shows the words of an unknown tag', () => {
    const html = '<section id="s"><marquee class="big" onclick="z()">hello <b>you</b></marquee><my-card><p>one</p><p>two</p></my-card></section>';
    for (const read of [flat(html), source(html)]) {
      const [line, box] = read.slide.children as [TextNode, BoxNode];
      assert.deepEqual(line.runs.map(({ text }) => text), ['hello ', 'you']);
      assert.equal(line.notShown, '<marquee class="big" onclick="z()"></marquee>');
      assert.equal(box.kind, 'box');
      assert.equal(box.children.length, 2);
      assert.equal(box.notShown, '<my-card></my-card>');
    }
    assert.equal(source(html).slide.children[0]!.style['font-size'], '60px');
    const moved = patch(html, (slide) => ({ ...slide, children: slide.children.map((node, i) => (i ? node : { ...node, style: { ...node.style, color: '#ff0000' } })) }));
    assert.match(moved, /<marquee class="big" onclick="z\(\)" style="[^"]*color:#ff0000[^"]*">hello <b>you<\/b><\/marquee>/);
  });

  it('keeps tags inside text, lists and tables', () => {
    const html = '<section id="s"><p>x <blink>y</blink> <canvas></canvas></p><ul><li>a <my-x>b</my-x></li><script>1</script></ul><table><tr><td>c <my-x>d</my-x></td><script>2</script></tr></table></section>';
    for (const read of [flat(html), source(html)]) {
      assert.deepEqual(errors(read), []);
      assert.deepEqual(read.slide.children.map((node) => node.notShown), [
        '<blink></blink><canvas></canvas>', '<my-x></my-x><script>1</script>', '<my-x></my-x><script>2</script>',
      ]);
      assert.equal((read.slide.children[0] as TextNode).runs.map(({ text }) => text).join(''), 'x y');
    }
    const once = patch(html, (slide) => retext(slide, 'z'));
    assert.match(once, /^<section id="s"><p data-not-shown="[^"]*blink[^"]*canvas[^"]*">z<\/p><ul><li>a <my-x>b<\/my-x>/);
    const twice = patch(once, (slide) => retext(slide, 'w'));
    assert.equal(twice, once.replace('>z<', '>w<'));
    assert.equal(source(twice).slide.children[0]!.notShown, '<blink></blink><canvas></canvas>');
  });

  it('puts a block inside text on lines of its own', () => {
    const runs = (body: string) => {
      const read = source(`<section id="s">${body}</section>`);
      assert.deepEqual(errors(read), [], body);
      return { text: (read.slide.children[0] as TextNode).runs.map((run) => run.text).join(''), kept: slideNotShownParts(read.slide) };
    };
    assert.deepEqual(runs('<h1>Title <div>sub</div></h1>'), { text: 'Title\nsub', kept: [] });
    assert.deepEqual(runs('<h1><div>one</div><div>two</div></h1>'), { text: 'one\ntwo', kept: [] });
    assert.deepEqual(runs('<h1>Title <br><p>sub</p> tail</h1>'), { text: 'Title\nsub\ntail', kept: [] });
    assert.deepEqual(runs('<h1><b>Title <div>sub</div></b> tail</h1>'), { text: 'Title\nsub\ntail', kept: [] });
    assert.deepEqual(runs('<h1>Title <div></div>tail</h1>'), { text: 'Title\ntail', kept: [] });
    assert.deepEqual(runs('<h1>Title <div class="k" style="color:red">sub</div></h1>'), { text: 'Title\nsub', kept: ['<div class="k" style="color:red"></div>'] });
    assert.deepEqual(runs('<h1>Title <ul><li>a</li><li>b</li></ul></h1>'), { text: 'Title\na\nb', kept: ['<ul></ul>'] });
    assert.deepEqual(runs('<h1>Title <x-shape kind="rect">sub</x-shape></h1>'), { text: 'Title sub', kept: ['<x-shape kind="rect"></x-shape>'] });
  });

  it('writes a block inside text as a line break once its words are edited', () => {
    const html = '<section id="s"><h1>Title <div>sub</div></h1><p>a</p></section>';
    assert.equal(patch(html, (slide) => retext(slide, 'b', 1)), html.replace('>a<', '>b<'));
    assert.equal(patch(html, (slide) => retext(slide, 'Name\nsub')), html.replace('Title <div>sub</div>', 'Name<br>sub'));
    const classed = patch(html.replace('<div>', '<div class="k">'), (slide) => retext(slide, 'Name\nsub'));
    assert.deepEqual(slideNotShownParts(source(classed).slide), ['<div class="k"></div>']);
    assert.equal((source(classed).slide.children[0] as TextNode).runs[0]!.text, 'Name\nsub');
  });

  it('takes the words of an unknown tag through an edit', () => {
    const html = '<section id="s"><marquee>a <blink>b</blink></marquee></section>';
    const once = patch(html, (slide) => retext(slide, 'z'));
    assert.match(once, /<marquee data-not-shown="[^"]*blink[^"]*">z<\/marquee>/);
    assert.equal(source(once).slide.children[0]!.notShown, '<blink></blink><marquee></marquee>');
  });

  it('holds the place and size of a frame', () => {
    const frame = (attrs: string) => (flat(`<section id="s">${attrs}</section>`).slide.children[0] as ImageNode);
    assert.deepEqual(frame('<iframe src="https://x.y"></iframe>').style, { width: '300px', height: '150px' });
    assert.deepEqual(frame('<audio controls></audio>').style, { width: '300px', height: '54px' });
    assert.deepEqual(frame('<canvas width="400" title="Map" style="position:absolute;left:10px;top:20px;filter:blur(2px)"></canvas>'), {
      kind: 'image', alt: 'Map', style: { position: 'absolute', left: '10px', top: '20px', width: '400px', height: '150px' },
      notShown: '<canvas width="400" title="Map" style="filter:blur(2px)"></canvas>',
    });
    assert.equal(frame('<audio></audio>'), undefined);
    assert.equal(frame('<my-card hidden>secret</my-card>'), undefined);
  });

  it('writes kept markup where no parser takes it for tags', () => {
    const { slide } = flat('<section id="s"><p>a</p><script>if (a < b && c) x("\u0001")</script></section>');
    const out = serializeSlide(slide);
    assert.match(out, /data-not-shown="&#60;script&#62;if \(a &#60; b &#38;&#38; c\) x\(&#34;&#1;&#34;\)&#60;\/script&#62;"/);
    assert.equal(serializeSlide(flat(out).slide), out);
  });

  it('still holds a slide in a slide and text outside it', () => {
    assert.equal(flat('<section id="s"><section></section></section>').held, true);
    assert.equal(flat('<section id="s"><p>a</p></section>tail').held, true);
  });
});
