import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, layoutHtml, makeLayout, nodeText, patchSourceSlide, readSourceSlide, serializeSlide, starterLeft, withoutStarterWords, type ListNode, type Run, type Slide, type SlideNode } from '../src/index.ts';

function bullets(edit: (items: ListNode['items']) => ListNode['items'], slide = makeLayout('bullets', 's1')): Slide {
  return { ...slide, children: slide.children.map((node): SlideNode => (node.kind === 'list' ? { ...node, items: edit(node.items) } : node)) };
}

const say = (text: string): { runs: Run[] } => ({ runs: [{ text }] });

const reopen = (slide: Slide): Slide => compileSlide(serializeSlide(slide), { id: slide.id, lints: false }).slide;

describe('starter words in a presentation', () => {
  it('blanks the boxes nobody typed in, and keeps their place', () => {
    const slide = makeLayout('bullets', 's1');
    const shown = withoutStarterWords(slide);
    assert.deepEqual(shown.children.map((node) => [node.kind, nodeText(node)]), [['text', '\u00a0'], ['text', '\u00a0']]);
    assert.equal(shown.children[1]!.style['font-size'], slide.children[1]!.style['font-size']);
    assert.equal(withoutStarterWords(slide), shown);
  });

  it('leaves only the line that was changed', () => {
    const shown = withoutStarterWords(bullets(([, ...rest]) => [say('My point'), ...rest]));
    assert.equal(shown.children[1]!.kind, 'list');
    assert.equal(nodeText(shown.children[1]!), 'My point');
  });

  it('keeps a sample line that has something nested under it', () => {
    const shown = withoutStarterWords(bullets(([first, ...rest]) => [first!, { ...say('Under it'), level: 1 }, ...rest]));
    assert.equal(nodeText(shown.children[1]!), 'First point\nUnder it');
  });

  it('returns the same slide when there is nothing to leave out', () => {
    const { slide } = compileSlide('<section id="s1"><h2>First point</h2><ul><li>First point</li><li>Second point</li><li>Third point</li></ul></section>', { id: 's1', lints: false });
    assert.equal(withoutStarterWords(slide), slide);
  });

  it('leaves out the words a layout wrote in another language', () => {
    const slide = makeLayout('title', 's1', (words) => `\u00bb${words}`);
    assert.deepEqual(withoutStarterWords(slide).children.map(nodeText), ['\u00a0', '\u00a0']);
  });

  it('knows the boxes of a layout that do not name their words', () => {
    const plain = layoutHtml('bullets', 's1').replace(/ data-starter="[^"]*"/g, '');
    const { slide } = compileSlide(plain, { id: 's1', lints: false });
    assert.deepEqual(withoutStarterWords(slide).children.map(nodeText), ['\u00a0', '\u00a0']);
  });
});

describe('what is left of the starter words', () => {
  const left = (slide: Slide): unknown => {
    const list = slide.children[1]!;
    assert.ok(list.kind === 'list');
    return starterLeft(list);
  };

  it('is all of an untouched box, then the lines nobody changed', () => {
    assert.equal(left(makeLayout('bullets', 's1')), 'all');
    assert.deepEqual(left(bullets(([, ...rest]) => [say('My point'), ...rest])), [false, true, true]);
    assert.equal(left(bullets(() => [say('One'), say('Two')])), null);
  });
});

describe('starter words in the file', () => {
  it('come back for a text and a list', () => {
    const slide = makeLayout('bullets', 's1');
    const html = serializeSlide(slide);
    assert.match(html, /<h2 data-starter="Heading">/);
    assert.match(html, /<ul data-starter="First point\|Second point\|Third point"/);
    assert.deepEqual(reopen(slide), slide);
  });

  it('go once the box says something else', () => {
    const slide = makeLayout('title-body', 's1');
    const typed = { ...slide, children: slide.children.map((node, i) => (i === 0 && node.kind === 'text' ? { ...node, runs: [{ text: 'Plan' }] } : node)) };
    const html = serializeSlide(typed);
    assert.match(html, /<h2>Plan<\/h2>/);
    assert.match(html, /<p data-starter=/);
    assert.doesNotMatch(serializeSlide(bullets(() => [say('One')])), /<ul data-starter/);
    assert.match(serializeSlide(bullets(([, ...rest]) => [say('My point'), ...rest])), /<ul data-starter="First point\|/);
  });

  it('are read and dropped in a slide written with classes too', () => {
    const deck = createSourceDeck('.title { font-size: 80px }');
    const source = '<section id="s1">\n  <h2 class="title" data-starter="Heading">Heading</h2>\n  <ul class="points" data-starter="First point|Second point"><li>First point</li><li>Second point</li></ul>\n</section>\n';
    const { slide } = readSourceSlide(source, deck, { id: 's1', index: 0, lints: false });
    assert.deepEqual(withoutStarterWords(slide).children.map(nodeText), ['\u00a0', '\u00a0']);
    const typed = { ...slide, children: slide.children.map((node): SlideNode => (node.kind === 'text' ? { ...node, runs: [{ text: 'Plan' }] } : node)) };
    const out = patchSourceSlide(source, slide, typed, deck, { id: 's1', index: 0 });
    assert.ok(out);
    assert.match(out, /<h2 class="title">Plan<\/h2>/);
    assert.match(out, /<ul class="points" data-starter="First point\|Second point">/);
    const written = patchSourceSlide(source, slide, bullets(() => [say('One'), say('Two')], slide), deck, { id: 's1', index: 0 });
    assert.ok(written);
    assert.match(written, /<ul class="points">\s*<li>One/);
  });
});
