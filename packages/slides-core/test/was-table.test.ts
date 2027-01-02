import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, deleteNodes, nodeText, patchSourceSlide, readSourceSlide, seamShadows, serializeSlide, type BoxNode, type Slide } from '../src/index.ts';

const cell = (words: string, style = 'background:#112233') => `<div${style ? ` style="${style}"` : ''}><p>${words}</p></div>`;
const grid = (columns: string, cells: string[], attributes = 'data-was-table') => `<section id="a"><div ${attributes} style="display:grid;grid-template-columns:${columns}">${cells.join('')}</div></section>`;
const read = (source: string): Slide => {
  const { slide, diagnostics } = compileSlide(source, { id: 'a', lints: false });
  assert.deepEqual(diagnostics, []);
  return slide;
};
const gridOf = (slide: Slide) => slide.children[0] as BoxNode;
const words = (slide: Slide) => gridOf(slide).children.map(nodeText);
const RIGHT = '10px 0 0 -1px #112233';
const DOWN = '0 10px 0 -1px #112233';

describe('a grid that was a table', () => {
  it('stays marked in the file', () => {
    const slide = read(grid('1fr 1fr', ['a', 'b'].map((text) => cell(text))));
    assert.equal(gridOf(slide).wasTable, true);
    const written = serializeSlide(slide);
    assert.match(written, /<div data-was-table /);
    assert.equal(serializeSlide(read(written)), written);
  });

  it('carries the color of a cell under an equal one beside and below it', () => {
    const slide = read(grid('1fr 1fr', ['a', 'b', 'c', 'd'].map((text) => cell(text))));
    const written = serializeSlide(slide);
    assert.deepEqual(seamShadows(gridOf(slide)), [`${RIGHT}, ${DOWN}`, DOWN, RIGHT, undefined]);
    assert.deepEqual(seamShadows(gridOf(slide), true)[2], RIGHT.replace('10px', '-10px'));
    assert.equal(serializeSlide(slide), written);
  });

  it('leaves the seam where colors differ, corners are round, a color is see-through, or the grid was no table', () => {
    const none = [undefined, undefined];
    assert.deepEqual(seamShadows(gridOf(read(grid('1fr 1fr', [cell('a'), cell('b', 'background:#445566')])))), none);
    assert.deepEqual(seamShadows(gridOf(read(grid('1fr 1fr', ['a', 'b'].map((text) => cell(text, 'background:#112233;border-radius:8px')))))), none);
    assert.deepEqual(seamShadows(gridOf(read(grid('1fr 1fr', ['a', 'b'].map((text) => cell(text, 'background:#11223380')))))), none);
    assert.deepEqual(seamShadows(gridOf(read(grid('1fr 1fr', [cell('a'), cell('b')], '')))), none);
  });

  const six = () => read(grid('1fr 1fr 2fr', ['a', 'b', 'c', 'd', 'e', 'f'].map((text) => cell(text))));

  it('empties a deleted cell and keeps its place', () => {
    const slide = deleteNodes(six(), [[0, 1]]);
    assert.deepEqual(words(slide), ['a', '', 'c', 'd', 'e', 'f']);
    assert.equal(gridOf(slide).children[1]!.style.background, '#112233');
  });

  it('takes a whole column or row out', () => {
    const narrower = deleteNodes(six(), [[0, 1], [0, 4]]);
    assert.deepEqual(words(narrower), ['a', 'c', 'd', 'f']);
    assert.equal(gridOf(narrower).style['grid-template-columns'], '1fr 2fr');
    assert.deepEqual(words(deleteNodes(six(), [[0, 0], [0, 1], [0, 2]])), ['d', 'e', 'f']);
    assert.deepEqual(deleteNodes(six(), [0, 1, 2, 3, 4, 5].map((i) => [0, i])).children, []);
  });

  it('goes from its group, which then fits what is left, once every cell is deleted', () => {
    const at = (left: number) => `position:absolute;left:${left}px;top:0px;width:100px;height:50px`;
    const cells = ['a', 'b'].map((text) => cell(text)).join('');
    const slide = read(`<section id="a"><div data-group style="position:absolute;left:100px;top:100px;width:400px;height:50px"><div data-was-table style="${at(0)};display:grid;grid-template-columns:1fr 1fr">${cells}</div><p style="${at(200)}">p</p><p style="${at(300)}">q</p></div></section>`);
    const { children } = deleteNodes(slide, [[0, 0, 0], [0, 0, 1]]);
    const group = children[0] as BoxNode;
    assert.deepEqual(group.children.map(nodeText), ['p', 'q']);
    assert.deepEqual([group.style.left, group.style.width], ['300px', '200px']);
  });

  it('narrows a cell that reaches across a deleted column', () => {
    const slide = read(grid('1fr 1fr', [cell('head', 'grid-column:span 2;background:#112233'), cell('a'), cell('b')]));
    const narrower = deleteNodes(slide, [[0, 2]]);
    assert.deepEqual(words(narrower), ['head', 'a']);
    assert.equal(gridOf(narrower).children[0]!.style['grid-column'], undefined);
    assert.equal(gridOf(narrower).style['grid-template-columns'], '1fr');
  });

  it('removes the nodes themselves where cells do not fill the columns, and in any other grid', () => {
    assert.deepEqual(words(deleteNodes(read(grid('1fr 1fr', ['a', 'b', 'c'].map((text) => cell(text)))), [[0, 1]])), ['a', 'c']);
    assert.deepEqual(words(deleteNodes(read(grid('1fr 1fr', ['a', 'b', 'c', 'd'].map((text) => cell(text)), '')), [[0, 1]])), ['a', 'c', 'd']);
  });

  it('writes a deleted cell back into a deck with classes', () => {
    const deck = createSourceDeck('.grid{display:grid;grid-template-columns:1fr 1fr}.cell{background:#112233}');
    const source = `<section id="a"><div class="grid" data-was-table>${['a', 'b', 'c', 'd'].map((text) => `<div class="cell"><p>${text}</p></div>`).join('')}</div></section>`;
    const options = { id: 'a', index: 0, lints: false };
    const { slide } = readSourceSlide(source, deck, options);
    assert.equal(gridOf(slide).wasTable, true);
    const out = patchSourceSlide(source, slide, deleteNodes(slide, [[0, 1]]), deck, options);
    assert.ok(out);
    assert.match(out, /<div class="grid" data-was-table>/);
    assert.deepEqual(words(readSourceSlide(out, deck, options).slide), ['a', '', 'c', 'd']);
  });
});
