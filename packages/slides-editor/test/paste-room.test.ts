import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileSlide, LIMITS, type Diagnostic, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { changeRefusal, deckFullWords, effectsRefusal, nodesRefusal, overSize, pasteRefusal, readRefusal, slidesRefusal } from '../src/lib/paste-room.ts';

const FULL = 'This slide is full \u2014 remove an element first.';
const TABLE_TOO_LARGE = 'That has a table with too many rows or columns for a slide, so it wasn\u2019t pasted.';
const TOO_LARGE = 'That\u2019s too large to paste into this presentation. Try copying a smaller part.';

function read(html: string): { slide: Slide; diagnostics: readonly Diagnostic[] } {
  return compileSlide(`<section id="s">${html}</section>`, { id: 's', lints: false });
}
const slide = (html: string): Slide => read(html).slide;
const words = (count: number): SlideNode[] => slide('<p>x</p>'.repeat(count)).children;
const to = (page: Slide, deck: readonly Slide[] = [page]) => ({ slide: page, deck });

test('more objects than any slide holds are too large, a few too many fill the slide', () => {
  const page = { ...slide(''), children: words(LIMITS.elementsHard - 2) };
  assert.equal(pasteRefusal(words(LIMITS.elementsHard + 1), [], to(slide(''))), TOO_LARGE);
  assert.equal(pasteRefusal(words(5), [], to(page)), FULL);
  assert.equal(pasteRefusal(words(2), [], to(page)), undefined);
  assert.equal(pasteRefusal(words(LIMITS.elements + 1), [], to(slide(''))), undefined);
  assert.equal(pasteRefusal([], [], to(slide(''))), 'Nothing to paste.');
});

test('what is inside a group counts too', () => {
  const group = slide(`<div>${'<p>x</p>'.repeat(4)}</div>`).children;
  assert.equal(pasteRefusal(group, [], to({ ...slide(''), children: words(LIMITS.elementsHard - 4) })), FULL);
});

test('text over the length a slide takes is too large', () => {
  const long = read(`<p>${'x'.repeat(LIMITS.textChars + 1)}</p>`);
  assert.equal(overSize(long.diagnostics), true);
  assert.equal(pasteRefusal(long.slide.children, long.diagnostics, to(slide(''))), TOO_LARGE);
  assert.equal(overSize(read('<p>x</p><script>1</script>').diagnostics), false);
});

test('table cells and embeds have their own limits', () => {
  const table = (rows: number): string => `<table>${`<tr>${'<td>1</td>'.repeat(40)}</tr>`.repeat(rows)}</table>`;
  const page = slide(table(90));
  assert.equal(nodesRefusal(slide(table(20)).children, to(page)), 'This slide can\u2019t hold more table cells \u2014 remove some first.');
  assert.equal(nodesRefusal(slide(table(20)).children, to(slide(''), Array.from({ length: 11 }, () => page))), 'This presentation can\u2019t hold more table cells \u2014 remove some first.');
  const embed = '<x-embed style="position:absolute;left:0px;top:0px;width:100px;height:100px"><p>x</p></x-embed>';
  assert.equal(nodesRefusal(slide(embed).children, to(slide(embed.repeat(LIMITS.embedsPerSlide)))), `This slide can\u2019t hold more web embeds (${LIMITS.embedsPerSlide} max) \u2014 remove one first.`);
});

test('the deck holds 1000 visual effects', () => {
  const shadowed = (count: number): Slide => slide('<div style="box-shadow:0px 1px 2px #000000;background:#ffffff"></div>'.repeat(count));
  const deck = [shadowed(500), shadowed(499)];
  assert.equal(effectsRefusal(deck, shadowed(1).children), undefined);
  assert.equal(effectsRefusal(deck, shadowed(2).children), 'This presentation can\u2019t hold more visual effects \u2014 remove some first.');
  assert.equal(effectsRefusal([...deck, shadowed(9)], words(3)), undefined);
  assert.equal(slidesRefusal([shadowed(2)], deck), 'This presentation can\u2019t hold more visual effects \u2014 remove some first.');
});

test('slides over the deck\u2019s limit are all refused', () => {
  const pages = (count: number): Slide[] => Array.from({ length: count }, () => slide(''));
  assert.equal(slidesRefusal(pages(3), pages(497)), undefined);
  assert.equal(slidesRefusal(pages(3), pages(498)), 'This presentation can\u2019t hold 3 more slides (500 at most). Remove some first.');
  assert.equal(deckFullWords(1, 500), 'This presentation is full (500 slides) \u2014 remove one first.');
  assert.equal(deckFullWords(3, 500), 'This presentation is full (500 slides) \u2014 remove one first.');
});

test('slides whose content is over a slide\u2019s sizes are refused, after a full deck and before what the deck counts', () => {
  const long = read(`<p>${'x'.repeat(LIMITS.textChars + 1)}</p>`);
  const deck = (count: number): Slide[] => Array.from({ length: count }, () => slide(''));
  assert.equal(slidesRefusal([long.slide], deck(1), long.diagnostics), TOO_LARGE);
  assert.equal(slidesRefusal([long.slide], deck(500), long.diagnostics), 'This presentation is full (500 slides) \u2014 remove one first.');
});

test('a table no slide holds is named', () => {
  const wide = read(`<table><tr>${'<td>1</td>'.repeat(300)}</tr></table>`);
  assert.equal(pasteRefusal(wide.slide.children, wide.diagnostics, to(slide(''))), TABLE_TOO_LARGE);
  assert.equal(slidesRefusal([wide.slide], [slide('')], wide.diagnostics), TABLE_TOO_LARGE);
});

test('a slide may change as long as it does not grow past a limit', () => {
  const NO_CELLS = 'This slide can\u2019t hold more table cells \u2014 remove some first.';
  const table = (rows: number): string => `<table>${`<tr>${'<td>1</td>'.repeat(40)}</tr>`.repeat(rows)}</table>`;
  const holding = (count: number): Slide => ({ ...slide(''), children: words(count) });
  const most = LIMITS.elementsHard;
  assert.equal(changeRefusal(holding(most), to(holding(most))), undefined);
  assert.equal(changeRefusal(holding(most + 1), to(holding(most))), FULL);
  assert.equal(changeRefusal(holding(most + 9), to(holding(most + 10))), undefined);
  assert.equal(changeRefusal(slide(table(40) + table(40)), to(slide(table(80)))), undefined);
  assert.equal(changeRefusal(slide(table(60) + table(60)), to(slide(table(80)))), NO_CELLS);
});

test('a changed slide counts once against what the deck holds', () => {
  const named = (id: string, html: string): Slide => ({ ...slide(html), id });
  const shadowed = (id: string, count: number): Slide => named(id, '<div style="box-shadow:0px 1px 2px #000000;background:#ffffff"></div>'.repeat(count));
  const [a, b] = [shadowed('a', 500), shadowed('b', 499)];
  assert.equal(changeRefusal(shadowed('b', 500), to(b, [a, b])), undefined);
  assert.equal(changeRefusal(shadowed('b', 501), to(b, [a, b])), 'This presentation can\u2019t hold more visual effects \u2014 remove some first.');
});

test('a copy that could not be read goes nowhere, not in place of something either', () => {
  assert.equal(readRefusal(words(1), []), undefined);
  assert.equal(readRefusal([], []), 'Nothing to paste.');
  const long = read(`<p>${'x'.repeat(LIMITS.textChars + 1)}</p>`);
  assert.equal(readRefusal(long.slide.children, long.diagnostics), TOO_LARGE);
});
