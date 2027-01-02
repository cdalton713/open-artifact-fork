import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wordsOrPictures, compileSlide, countSlideCells, createSourceDeck, mapCellPictures, patchSourceSlide, readSourceSlide, runsText, serializeSlide, withoutCellPictures, type Slide, type TableNode } from '../src/index.ts';

const BLOB = `/_blob/${'a'.repeat(32)}`;
const DRAWING = '<svg viewBox="0 0 9 9" width="20" height="20"><defs><linearGradient id="in"/></defs><rect width="4" height="4" fill="url(#in)"/></svg>';
const read = (cell: string, attributes = '') => {
  const result = compileSlide(`<section id="a"><table${attributes}><tr>${cell}<td>z</td></tr></table></section>`, { id: 'a', lints: false });
  assert.equal(result.held, false);
  const written = serializeSlide(result.slide);
  assert.equal(serializeSlide(compileSlide(written, { id: 'a', lints: false }).slide), written);
  return { cell: firstCell(result.slide), messages: result.diagnostics.map((d) => d.message), written };
};
const firstCell = (slide: Slide) => (slide.children[0] as TableNode).rows[0]!.cells[0]!;

describe('pictures in a table cell', () => {
  it('reads still pictures at either end apart from the words', () => {
    const { cell, messages, written } = read(`<td><img src="${BLOB}" alt="Logo" style="width:40px;height:40px"> Acme ${DRAWING}</td>`);
    assert.deepEqual(messages, []);
    assert.deepEqual([cell.before?.map((p) => p.kind), runsText(cell.runs), cell.after?.map((p) => p.kind)], [['image'], 'Acme', ['svg']]);
    assert.ok(written.includes(`<td><img src="${BLOB}" alt="Logo" style="width:40px;height:40px;display:inline;vertical-align:middle"> Acme <svg `));
  });

  it('takes the size from attributes, and an icon and wrapped pictures too', () => {
    const { cell } = read(`<td><b><img src="${BLOB}" alt="" width="30"></b><x-icon name="Check"></x-icon></td>`);
    assert.deepEqual(cell.before?.map((p) => p.kind), ['image', 'icon']);
    assert.equal(cell.before?.[0]?.style.width, '30px');
    assert.deepEqual(cell.runs, []);
  });

  it('shows as words what cannot leave its place', () => {
    const cases: Array<[string, string, string]> = [
      [`<img src="${BLOB}" alt="Logo" style="position:absolute;left:3px;top:4px"> Acme`, '[image: Logo] Acme', 'img'],
      ['<svg viewBox="0 0 9 9"><rect width="4" height="4" fill="url(#out)"/></svg> Acme', '[drawing] Acme', 'svg'],
      ['<svg viewBox="0 0 9 9"><use href="#out"/></svg> Acme', '[drawing] Acme', 'svg'],
      [`one <img src="${BLOB}" alt="mid"> two`, 'one [image: mid] two', 'img'],
    ];
    for (const [body, words, tag] of cases) {
      const { cell, messages } = read(`<td>${body}</td>`);
      assert.equal(cell.before ?? cell.after, undefined);
      assert.equal(runsText(cell.runs), words);
      assert.equal(messages.length, 1);
      assert.ok(messages[0]!.includes(`<${tag}> inside <td> \u2014 a table cell holds text, with still pictures only before or after it, so it is shown as the text [`));
      assert.ok(messages[0]!.endsWith('put it outside the table'));
    }
  });

  it('keeps the markup of the cells nobody touched in a deck with classes', () => {
    const deck = createSourceDeck('.logo{width:32px;height:32px}');
    const options = { id: 'a', index: 0, lints: false };
    const picture = `<img class="logo" src="${BLOB}" alt="Logo">`;
    const source = `<section id="a"><table><tr><td>${picture} One</td><td>a <img class="logo" src="${BLOB}" alt="mid"> b</td><td>Two</td></tr></table></section>`;
    const { slide } = readSourceSlide(source, deck, options);
    assert.equal(firstCell(slide).before?.[0]?.style.width, '32px');
    assert.equal(patchSourceSlide(source, slide, slide, deck, options), source);
    const edited = structuredClone(slide);
    (edited.children[0] as TableNode).rows[0]!.cells[2]!.runs = [{ text: 'Three' }];
    assert.equal(patchSourceSlide(source, slide, edited, deck, options), source.replace('Two', 'Three'));
    (edited.children[0] as TableNode).rows[0]!.cells[0]!.runs = [{ text: 'First' }];
    const out = patchSourceSlide(source, slide, edited, deck, options);
    const again = firstCell(readSourceSlide(out!, deck, options).slide);
    assert.deepEqual([again.before?.[0]?.style.width, runsText(again.runs)], ['32px', 'First']);
    assert.ok(out!.includes('alt="mid"> b</td>'));
  });
});

describe('the look of a whole cell', () => {
  const run = (words: string, style = 'font-family:Inter;letter-spacing:2px;text-transform:uppercase') => `<span data-words style="${style}">${words}</span>`;

  it('is written once on the cell when all its words share it', () => {
    const { written } = read(`<td>${run('One ')}<b>${run('two')}</b></td>`, ' data-cells');
    assert.match(written, /<td style="font-family:[^"]*">One <b>two<\/b><\/td>/);
    for (const property of ['font-family:', 'letter-spacing:2px', 'text-transform:uppercase']) assert.equal(written.split(property).length, 2, property);
  });

  it('stays on the words when one differs, and in a table without cells of their own', () => {
    assert.match(read(`<td>${run('One ')}two</td>`, ' data-cells').written, /<td><span data-words/);
    assert.match(read(`<td>${run('One')}</td>`).written, /<td><span data-words/);
  });

  it('is left out where the table gives the same', () => {
    const { written } = read(`<td>${run('One', 'letter-spacing:2px')}</td>`, ' data-cells style="letter-spacing:2px"');
    assert.match(written, /<td>One<\/td>/);
  });
});

describe('the pictures of the cells a slide holds', () => {
  const icon = (name: string, attributes = '') => `<x-icon name="${name}"${attributes}></x-icon>`;
  const compiled = compileSlide(`<section id="a"><table><tr><td>${icon('Star')}a${icon('Check')}</td><td>b</td></tr></table></section>`, { id: 'a', lints: false });

  it('count like cells', () => {
    assert.equal(compiled.cells, 4);
    assert.equal(countSlideCells(compiled.slide), 4);
  });

  it('are read as words where the cell has none', () => {
    assert.equal(wordsOrPictures(read(`<td>${icon('Star')}a</td>`).cell), 'a');
    assert.equal(wordsOrPictures(read(`<td>${icon('Star', ' aria-label="Best"')}<img src="${BLOB}" alt="Logo">${icon('Check')}</td>`).cell), 'Best Logo Check');
  });

  it('keep what an icon says', () => {
    const { cell, written } = read(`<td>${icon('Star', ' aria-label="Best"')}a</td>`);
    assert.deepEqual(cell.before, [{ kind: 'icon', name: 'Star', style: {}, ariaLabel: 'Best' }]);
    assert.match(written, /<x-icon name="Star" aria-label="Best"/);
  });

  it('change in place, and leave the cell alone when none does', () => {
    const cell = firstCell(compiled.slide);
    assert.equal(mapCellPictures(cell, (picture) => picture), cell);
    const next = mapCellPictures(cell, (picture) => (picture.kind === 'icon' && picture.name === 'Check' ? { ...picture, name: 'Clock' } : picture));
    assert.deepEqual([next.before, next.after?.map((picture) => picture.kind === 'icon' && picture.name)], [cell.before, ['Clock']]);
    assert.deepEqual(withoutCellPictures(cell), { tag: 'td', runs: [{ text: 'a' }], style: {} });
  });
});

describe('the lines of a cell', () => {
  it('keep their markers and the space between them', () => {
    const { cell, messages, written } = read('<td data-space="12 8 8" data-lines="type:decimal | | type:decimal; shift:40">a<br><br>b</td>');
    assert.deepEqual(messages, []);
    assert.deepEqual(cell.lineLooks, [{ type: 'decimal' }, null, { type: 'decimal', shift: 40 }]);
    assert.match(written, /<td data-space="12 8" data-lines="type:decimal \| {2}\| shift:40; type:decimal">/);
  });

  it('keep their hanging indent', () => {
    const { cell, messages, written } = read('<td style="text-indent:24px hanging each-line;list-style-type:disc">a<br>b</td>', ' data-cells');
    assert.deepEqual(messages, []);
    assert.equal(cell.style['text-indent'], '24px hanging each-line');
    assert.match(written, /<td style="text-indent:24px hanging each-line;list-style-type:disc">/);
  });
});
