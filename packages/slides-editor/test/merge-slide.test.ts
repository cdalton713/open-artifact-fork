import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { configureDeck, isDirty, saveBatch, useDeck } from '../src/state/deck.ts';
import { parseDeckIndex, setCellRuns, type TableNode } from '@openartifactsai/slides-core';

const raw = '<section id="a"><!-- Keep --><table class="matrix"><tr><td>One</td><td>Two</td></tr></table></section>';
const doc = () => useDeck.getState();
const file = 'project/slides/a.html';
const read = () => doc().slides.a!.slide;

describe('two editors working in the same table', () => {
  beforeEach(() => {
    const text = JSON.stringify({ v: 5, format: { v: 1, shared: ['project/deck.css'] }, order: ['a'] });
    configureDeck(parseDeckIndex(text).index, '.matrix { width: 600px }', ['a']);
    doc().load({ title: 'Deck', readOnly: false, index: { text, hash: 'old' }, slides: { a: { text: raw, hash: 'one' } } });
    const slide = read();
    const table = slide.children[0] as TableNode;
    assert.equal(table.kind, 'table');
    doc().apply('Edit a cell', { slides: { a: { ...slide, children: [setCellRuns(table, 0, 0, [{ text: 'Local' }])] } } });
  });

  it('keeps edits to separate cells, class names, comments and the new base on undo', () => {
    const other = raw.replace('Two', 'External');
    assert.equal(doc().remoteSlide('a', other, 'two'), 'merged');
    const { batch } = saveBatch(doc());
    assert.equal(batch[file]?.ifMatch, 'two');
    assert.equal(batch[file]?.content, other.replace('One', 'Local'));
    assert.equal(doc().undoStep().done, true);
    assert.equal(isDirty(doc()), false);
    assert.equal(doc().redoStep().done, true);
    assert.equal(saveBatch(doc()).batch[file]?.content, other.replace('One', 'Local'));
  });

  it('lets the cell typed here stand, keeps the rest of theirs, and gives theirs back on undo', () => {
    const other = raw.replace('One', 'External').replace('Two', 'Three');
    assert.equal(doc().remoteSlide('a', other, 'two'), 'merged-over');
    assert.equal(doc().slides.a!.conflict, undefined);
    assert.deepEqual(saveBatch(doc()).batch[file], { content: other.replace('External', 'Local'), ifMatch: 'two' });
    assert.equal(doc().undoStep().done, true);
    assert.equal(isDirty(doc()), false);
  });

  it('asks when they disagree about more than words', () => {
    const other = raw.replace('One', 'External').replace('class="matrix"', 'class="matrix wide"');
    assert.equal(doc().remoteSlide('a', other, 'two'), 'conflict');
    assert.deepEqual(saveBatch(doc()).batch, {});
    assert.equal(doc().slides.a!.conflict!.theirsText, other);
  });
});

describe('two editors on one slide in inline styles', () => {
  const page = (first: string, second: string, more = ''): string =>
    `<section id="a">\n<h1 id="t" style="left: 100px; top: 80px;  width:900px">${first}</h1>\n  <p id="p" style="left:100px;top:400px;width:900px">${second}</p>${more}</section>`;
  const open = (text: string): void => {
    configureDeck(parseDeckIndex(JSON.stringify({ v: 5, order: ['a'] })).index, null, ['a']);
    doc().load({ title: 'Deck', readOnly: false, index: { text: JSON.stringify({ v: 5, order: ['a'] }), hash: 'old' }, slides: { a: { text, hash: 'one' } } });
  };
  const type = (at: number, text: string): void => {
    const slide = read();
    const children = slide.children.map((node, i) => (i === at && node.kind === 'text' ? { ...node, runs: [{ text }] } : node));
    doc().apply('Type', { slides: { a: { ...slide, children } } });
  };
  const words = (): string => saveBatch(doc()).batch[file]!.content as string;

  it('merges a page written by hand that this tab has not saved yet', () => {
    open(page('Plan', 'May'));
    type(0, 'Local');
    assert.equal(doc().remoteSlide('a', page('Plan', 'June'), 'two'), 'merged');
    assert.match(words(), />Local<[\s\S]*>June</);
  });

  it('keeps the words typed here when both changed one text', () => {
    open(page('Plan', 'May'));
    type(0, 'Local');
    assert.equal(doc().remoteSlide('a', page('Theirs', 'June'), 'two'), 'merged-over');
    assert.match(words(), />Local<[\s\S]*>June</);
    doc().undoStep();
    assert.equal(isDirty(doc()), false);
    assert.match(JSON.stringify(read()), /Theirs/);
  });

  it('asks when their words moved to another text', () => {
    open(page('Plan for release', 'May'));
    type(0, 'Local');
    assert.equal(doc().remoteSlide('a', page('Plan', 'May release'), 'two'), 'conflict');
    assert.match(JSON.stringify(read()), /Local/);
  });

  it('keeps lines of a drawing changed on both sides', () => {
    const drawing = (a: string, b: string): string => `<svg id="s" aria-label="Lines" viewBox="0 0 9 9" style="left:0px;top:0px;width:90px;height:90px">\n<path d="${a}"/>\n<circle r="${b}"/>\n</svg>`;
    open(page('Plan', 'May', drawing('M0 0', '1')));
    const slide = read();
    doc().apply('Redraw', { slides: { a: { ...slide, children: slide.children.map((node) => (node.kind === 'svg' ? { ...node, markup: node.markup.replace('M0 0', 'M1 1') } : node)) } } });
    assert.equal(doc().remoteSlide('a', page('Plan', 'May', drawing('M0 0', '2')), 'two'), 'merged');
    assert.match(words(), /M1 1[\s\S]*r="2"/);
  });
});
