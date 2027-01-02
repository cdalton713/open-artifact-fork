import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, nodeAt, type Run, type Slide, type SlideNode, type StylePatch, type TableCell, type TableNode } from '@openartifactsai/slides-core';
import { cellsInTableSize, patchWholeStyle, sizeTableType, tableTypeSize } from '../src/lib/whole-type.ts';

const slide = (body: string): Slide => compileSlide(`<section id="a">${body}</section>`, { id: 'a' }).slide;
const sized = (size: number, words = 'big'): Run => ({ text: words, marks: { look: { 'font-size': `${size}px` } } });
const page = (node: SlideNode): Slide => ({ ...slide(''), children: [node] });
const restyled = (node: SlideNode, patch: StylePatch): SlideNode => nodeAt(patchWholeStyle(page(node), [0], patch), [0])!;
const table = (extra: Partial<TableNode> = {}): TableNode => ({
  kind: 'table',
  ownCells: true,
  style: { 'font-size': '20px' },
  rows: [{ style: {}, cells: [{ tag: 'td', style: { 'font-size': '30px', 'text-indent': '12px', 'line-height': '1.5' }, lineSpaces: [0, 4], runs: [{ text: 'a ' }, sized(10)] }] }],
  ...extra,
});
const cell = (node: SlideNode) => {
  assert.ok(node.kind === 'table');
  return node.rows[0]!.cells[0]!;
};

describe('a table given another type', () => {
  it('scales the sizes, indents and spaces of its cells with it', () => {
    const { style, lineSpaces, runs } = cell(restyled(table(), { 'font-size': '40px' }));
    assert.equal(style['font-size'], '60px');
    assert.equal(style['text-indent'], '24px');
    assert.equal(style['line-height'], '1.5');
    assert.deepEqual(lineSpaces, [0, 8]);
    assert.equal(runs[1]?.marks?.look?.['font-size'], '20px');
  });

  it('stops at the largest size and the widest indent', () => {
    const { style } = cell(restyled(table(), { 'font-size': '4000px' }));
    assert.equal(style['font-size'], '1000px');
    assert.equal(style['text-indent'], '512px');
  });

  it('counts a drag from where it began', () => {
    const start = page(table());
    const small = patchWholeStyle(start, [0], { 'font-size': '7px' }, start);
    assert.equal(cell(nodeAt(small, [0])!).style['font-size'], '10.5px');
    assert.deepEqual(patchWholeStyle(small, [0], { 'font-size': '20px' }, start), start);
  });

  it('takes a line height and a typeface over those of its cells and words', () => {
    assert.equal(cell(restyled(table(), { 'line-height': '2' })).style['line-height'], undefined);
    const words: Run = { text: 'b', marks: { b: true, look: { 'font-family': 'Lora', 'text-shadow': '0 1px 2px #000000' } } };
    const lettered = table({ rows: [{ style: {}, cells: [{ tag: 'td', style: {}, runs: [words] }] }] });
    assert.deepEqual(cell(restyled(lettered, { 'font-family': 'Inter' })).runs[0]?.marks?.look, { 'text-shadow': '0 1px 2px #000000' });
    assert.deepEqual(cell(restyled(lettered, { 'text-shadow': undefined, 'font-family': 'Inter' })).runs[0]?.marks?.look, { 'text-shadow': '0 1px 2px #000000' });
    assert.deepEqual(cell(restyled(lettered, { 'text-shadow': '0 0 4px #ffffff' })).runs[0]?.marks, { b: true, look: { 'font-family': 'Lora' } });
  });

  it('drops the sizes of words where cells have no style of their own', () => {
    const plain: TableNode = { ...table({ rows: [{ style: {}, cells: [{ tag: 'td', style: {}, runs: [sized(30)] }] }] }) };
    delete plain.ownCells;
    assert.equal(cell(restyled(plain, { 'font-size': '40px' })).runs[0]?.marks, undefined);
  });

  it('keeps everything when only its color changes', () => {
    const before = table();
    assert.deepEqual({ ...restyled(before, { color: '#ff0000' }), style: before.style }, before);
  });
});

describe('a text given another size', () => {
  it('scales words with a size of their own, to a tenth of a pixel', () => {
    const text = (box: number, words: number): SlideNode => ({ kind: 'text', tag: 'p', style: { 'font-size': `${box}px` }, runs: [{ text: 'a ' }, sized(words)] });
    const sizeAfter = (box: number, words: number, to: number): string | undefined => {
      const after = restyled(text(box, words), { 'font-size': `${to}px` });
      return after.kind === 'text' ? after.runs[1]?.marks?.look?.['font-size'] : undefined;
    };
    assert.equal(sizeAfter(20, 30, 40), '60px');
    assert.equal(sizeAfter(32, 48, 36), '54px');
    assert.equal(sizeAfter(32, 20, 36), '22.5px');
    assert.equal(sizeAfter(30, 20, 32), '21.3px');
    assert.equal(sizeAfter(20, 4, 2), '2px');
    assert.equal(sizeAfter(20, 600, 60), '1000px');
  });

  it('starts from the size it is drawn in when it sets none', () => {
    const heading: SlideNode = { kind: 'text', tag: 'h2', style: {}, runs: [{ text: 'a ' }, sized(32)] };
    const after = restyled(heading, { 'font-size': '128px' });
    assert.ok(after.kind === 'text');
    assert.equal(after.runs[1]?.marks?.look?.['font-size'], '64px');
  });

  it('goes into lists, text boxes and shapes', () => {
    const block = { kind: 'text' as const, tag: 'p' as const, style: { 'font-size': '24px' }, runs: [sized(48)] };
    const box = restyled({ kind: 'textbox', style: { 'font-size': '20px' }, blocks: [block] }, { 'font-size': '40px' });
    assert.ok(box.kind === 'textbox');
    assert.equal(box.blocks[0]?.style['font-size'], '48px');
    const list = restyled({ kind: 'list', tag: 'ul', style: { 'font-size': '20px' }, items: [{ runs: [sized(30)] }] }, { 'font-size': '40px' });
    assert.ok(list.kind === 'list');
    assert.equal(list.items[0]?.runs[0]?.marks?.look?.['font-size'], '60px');
    const shape = restyled({ kind: 'shape', shape: 'rect', style: {}, label: { kind: 'text', tag: 'p', style: { 'font-size': '20px' }, runs: [sized(30)] } }, { 'font-size': '40px' });
    assert.ok(shape.kind === 'shape' && shape.label?.kind === 'text');
    assert.equal(shape.label.runs[0]?.marks?.look?.['font-size'], '60px');
  });
});

describe('the type of one table cell', () => {
  const big: TableCell = { tag: 'td', style: { 'font-size': '64px' }, runs: [{ text: 'a ' }, sized(32)] };
  const small: TableCell = { tag: 'td', style: {}, runs: [{ text: 'b' }] };
  const mixed = table({ style: { 'font-size': '24px' }, rows: [{ style: {}, cells: [big, small] }] });
  const bigger = (size: number): number => size * 1.5;

  it('is read and stepped from the size the cell has', () => {
    assert.equal(tableTypeSize(mixed, { cell: [0, 0] }), 64);
    assert.equal(tableTypeSize(mixed, { cell: [0, 1] }), 24);
    assert.equal(tableTypeSize(mixed, null), 24);
    const next = sizeTableType(mixed, { cell: [0, 0] }, bigger);
    assert.deepEqual(next.style, mixed.style);
    assert.equal(next.rows[0]!.cells[0]!.style['font-size'], '96px');
    assert.equal(next.rows[0]!.cells[0]!.runs[1]!.marks?.look?.['font-size'], '48px');
    assert.equal(next.rows[0]!.cells[1], small);
  });

  it('starts from each of the picked cells', () => {
    const next = sizeTableType(mixed, { axis: 'row', lines: [0] }, bigger);
    assert.deepEqual(next.rows[0]!.cells.map(({ style }) => style['font-size']), ['96px', '36px']);
  });

  it('is the size of the whole table where cells have no styles', () => {
    const plain: TableNode = { ...mixed, rows: [{ style: {}, cells: [small, small] }] };
    delete plain.ownCells;
    assert.equal(tableTypeSize(plain, { cell: [0, 1] }), 24);
    const next = sizeTableType(plain, { cell: [0, 1] }, bigger);
    assert.equal(next.style['font-size'], '36px');
    assert.deepEqual(next.rows[0]!.cells, [small, small]);
  });

  it('goes back to the size of the table, with its words in proportion', () => {
    const next = cellsInTableSize(mixed, { axis: 'row', lines: [0] });
    assert.deepEqual(next.style, mixed.style);
    assert.equal(next.rows[0]!.cells[0]!.style['font-size'], undefined);
    assert.equal(next.rows[0]!.cells[0]!.runs[1]!.marks?.look?.['font-size'], '12px');
    assert.deepEqual(next.rows[0]!.cells[1], small);
  });

  it('leaves the table as it is at the end of the sizes', () => {
    assert.equal(sizeTableType(mixed, { cell: [0, 0] }, (size) => size), mixed);
    assert.equal(sizeTableType(mixed, null, (size) => size), mixed);
  });
});
