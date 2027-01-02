import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type CellPicture, type IconName, type Slide, type SlideNode, type TableCell, type TableNode } from '@openartifactsai/slides-core';
import { buildSteps } from '../src/services/present.ts';
import { cellWords, partKey, revealedWords, stepWords, tableSentences, wordsBroughtIn } from '../src/services/words-brought-in.ts';

const AT = 'position:absolute;left:0;top:0;width:900px';
const slideOf = (html: string): Slide => compileSlide(`<section id="a">${html}</section>`, { id: 'a' }).slide;
const words = (slide: Slide, before: number, after: number): string => wordsBroughtIn(slide, buildSteps(slide), before, after);
const none: ReadonlySet<string> = new Set();

const table = (rows: string, attributes = ''): TableNode => {
  const node = slideOf(`<table ${attributes}>${rows}</table>`).children[0]!;
  assert.equal(node.kind, 'table');
  return node as TableNode;
};

describe('the words a step brings in', () => {
  it('are the text, the descriptions and the rows that just appeared', () => {
    const slide = slideOf(`
      <h2 style="${AT}">Plan</h2>
      <p data-build-in="fade 1" style="${AT}">First   thing<br>and more</p>
      <ul data-build-in="fade 2" style="${AT}"><li>One</li><li>Two</li></ul>
      <img data-build-in="fade 3" src="/_blob/x" alt="A gull" style="${AT}">
      <table data-build-in="fade 4" style="${AT}"><tr><th>Name</th><th>Count</th></tr><tr><td>Gulls</td><td>12</td></tr></table>`);
    assert.equal(words(slide, 0, 1), 'First thing and more');
    assert.equal(words(slide, 1, 2), 'One Two');
    assert.equal(words(slide, 0, 2), 'First thing and more One Two');
    assert.equal(words(slide, 2, 3), 'A gull');
    assert.equal(words(slide, 3, 4), 'Name: Gulls, Count: 12.');
  });

  it('are none when the show goes back or stays', () => {
    const slide = slideOf(`<p data-build-in="fade 1" style="${AT}">First</p><p data-build-in="fade 2" style="${AT}">Second</p>`);
    assert.equal(words(slide, 2, 1), '');
    assert.equal(words(slide, 1, 1), '');
  });

  it('leave out what has already left again and pictures nobody described', () => {
    const slide = slideOf(`
      <p data-build-in="fade 1" data-build-out="fade 2" style="${AT}">Brief</p>
      <img data-build-in="fade 2" src="/_blob/x" alt="IMG_0123.png" style="${AT}">
      <x-icon data-build-in="fade 2" name="Star" style="${AT};height:80px"></x-icon>`);
    assert.equal(words(slide, 0, 2), '');
  });

  it('take in everything inside a group', () => {
    const slide = slideOf(`<div data-group data-build-in="fade 1" style="${AT};height:300px"><p style="position:absolute;left:0;top:0;width:100px">In</p><x-shape kind="rect" style="position:absolute;left:0;top:90px;width:200px;height:90px"><p>Side</p></x-shape></div>`);
    assert.equal(words(slide, 0, 1), 'In Side');
  });

  it('follow lines that come in one by one, a nested item with the one above it', () => {
    const slide = slideOf(`<ul style="${AT}"><li>One<ul><li>Under one</li></ul></li><li>Two</li></ul>`);
    const off = (...lines: number[]): ReadonlySet<string> => new Set(lines.map((line) => partKey([0], line)));
    assert.equal(revealedWords(slide, off(0, 2), off(2)), 'One Under one');
    assert.equal(revealedWords(slide, off(2), none), 'Two');
    assert.equal(revealedWords(slide, off(1, 2), off(2)), 'Under one');
    assert.equal(revealedWords(slide, off(0, 1, 2), off(1, 2)), 'One');
  });

  it('name the series or the categories of a chart as they come', () => {
    const chart = (build: string): Slide => slideOf(`<x-chart kind="column" title="Sales" build="${build}" style="${AT};height:400px"><table><tr><th>Year</th><th>North</th><th>South</th></tr><tr><td>2024</td><td>3</td><td>4</td></tr><tr><td>2025</td><td>5</td><td>6</td></tr></table></x-chart>`);
    const all = new Set(['0', partKey([0], 0), partKey([0], 1)]);
    const second: ReadonlySet<string> = new Set([partKey([0], 1)]);
    const series = chart('series');
    const node = series.children[0] as Extract<SlideNode, { kind: 'chart' }>;
    assert.deepEqual([node.chart.series.map((s) => s.name), node.chart.categories], [['North', 'South'], ['2024', '2025']]);
    assert.equal(revealedWords(series, all, second), 'Sales North');
    assert.equal(revealedWords(series, second, none), 'South');
    assert.equal(revealedWords(chart('category'), all, second), 'Sales 2024');
  });
});

describe('a table read out', () => {
  const HEAD = '<tr><th>Name</th><th>Count</th></tr>';

  it('is one sentence a row, each cell after its heading', () => {
    assert.deepEqual(tableSentences(table(`${HEAD}<tr><td>Gulls</td><td>12</td></tr><tr><td>Terns</td><td></td></tr>`)), ['Name: Gulls, Count: 12.', 'Name: Terns, Count: empty.']);
    assert.deepEqual(tableSentences(table('<tr><th></th><th>Count</th></tr><tr><td>Gulls</td><td>12</td></tr>')), ['Gulls, Count: 12.']);
  });

  it('says only the words without a heading row, and nothing when it is empty', () => {
    assert.deepEqual(tableSentences(table('<tr><td>Gulls</td><td>12</td></tr>')), ['Gulls, 12.']);
    assert.deepEqual(tableSentences(table(HEAD)), ['Name, Count.']);
    assert.deepEqual(tableSentences(table('<tr><td></td><td> </td></tr>')), []);
  });

  it('reads merged cells once', () => {
    const rows = `${HEAD}<tr><td colspan="2">Shore</td></tr><tr><td rowspan="2">Gulls</td><td>12</td></tr><tr><td>14</td></tr><tr><td colspan="2"></td></tr>`;
    assert.deepEqual(tableSentences(table(rows, 'data-cells')), ['Shore.', 'Name: Gulls, Count: 12.', 'Name: Gulls, Count: 14.']);
    const wide = '<tr><th colspan="2">Bird</th><th>Count</th></tr><tr><td colspan="2">Gull</td><td>3</td></tr><tr><td>Tern</td><td>Arctic</td><td>4</td></tr>';
    assert.deepEqual(tableSentences(table(wide, 'data-cells')), ['Bird: Gull, Count: 3.', 'Bird: Tern, Bird: Arctic, Count: 4.']);
  });

  it('names the pictures in a cell where they stand', () => {
    const cell = (text: string): TableCell => ({ tag: 'td', style: {}, runs: text ? [{ text }] : [] });
    const icon = (name: IconName, ariaLabel?: string): CellPicture => ({ kind: 'icon', name, style: {}, ariaLabel });
    const svg = (alt: string): CellPicture => ({ kind: 'svg', markup: '<svg></svg>', style: {}, alt });
    assert.equal(cellWords({ ...cell('mark'), before: [icon('Check', 'approved')] }), 'approved mark');
    assert.equal(cellWords({ ...cell(''), before: [icon('Star')] }), 'Star');
    assert.equal(cellWords({ ...cell('plain'), after: [{ kind: 'image', style: {} }] }), 'plain');
    assert.equal(cellWords({ ...cell(''), after: [{ kind: 'image', style: {}, alt: 'red square' }] }), 'red square');
    assert.equal(cellWords({ ...cell('Star'), after: [icon('Star')] }), 'Star');
    assert.equal(cellWords({ ...cell('red'), before: [svg('a')], after: [svg('b')] }), 'a red b');
  });
});

describe('what a show says', () => {
  const slide = slideOf(`<h2 style="${AT}">Plan</h2><p data-build-in="fade 1" style="${AT}">First</p><hr data-build-in="fade 2" style="${AT}">`);
  const steps = buildSteps(slide);
  const say = (done: number, last: Parameters<typeof stepWords>[4]): string => stepWords(slide, steps, done, { index: 1, count: 9 }, last);

  it('names the slide on arriving, on coming back from a blank screen and at its start', () => {
    assert.equal(say(0, null), 'Slide 2 of 9: Plan');
    assert.equal(say(2, { id: 'other', done: 0, blank: false }), 'Slide 2 of 9: Plan');
    assert.equal(say(1, { id: slide.id, done: 0, blank: true }), 'Slide 2 of 9: Plan');
    assert.equal(say(0, { id: slide.id, done: 1, blank: false }), 'Slide 2 of 9: Plan');
  });

  it('says what a step brought in, or its number when that has no words', () => {
    assert.equal(say(1, { id: slide.id, done: 0, blank: false }), 'First');
    assert.equal(say(2, { id: slide.id, done: 1, blank: false }), 'Step 2 of 2');
    assert.equal(say(1, { id: slide.id, done: 2, blank: false }), 'Step 1 of 2');
  });
});
