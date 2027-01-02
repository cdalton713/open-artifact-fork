import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readsInOrder, rowLine, tableGrid, type CopiedCell } from '../src/markdown/pasted-tables.ts';

const cells = (...words: string[]): CopiedCell[] => words.map((each) => ({ words: each }));

describe('pasted table grids', () => {
  it('reads rows of cells', () => {
    assert.deepEqual(tableGrid([[cells('Area', 'Note'), cells('m\u00b2', 'say "hi"')]]), [['Area', 'Note'], ['m\u00b2', 'say "hi"']]);
  });

  it('needs two rows and two columns', () => {
    assert.equal(tableGrid([[cells('one', 'two')]]), null);
    assert.equal(tableGrid([[cells('one'), cells('two')]]), null);
  });

  it('keeps a spanned cell in its first place and leaves the rest empty', () => {
    assert.deepEqual(tableGrid([[[{ words: 'wide', colspan: '2' }], cells('u', 'v')]]), [['wide', ''], ['u', 'v']]);
    assert.deepEqual(tableGrid([[[{ words: 'tall', rowspan: '2' }, { words: 'a' }], cells('b'), cells('c', 'd')]]),
      [['tall', 'a'], ['', 'b'], ['c', 'd']]);
  });

  it('ends a row span at the end of its group of rows', () => {
    assert.deepEqual(tableGrid([[[{ words: 'head', rowspan: '3' }, { words: 'a' }]], [cells('b', 'c')]]), [['head', 'a'], ['b', 'c']]);
  });

  it('pads short rows and cuts a span at the first row\'s width', () => {
    assert.deepEqual(tableGrid([[cells('a', 'b', 'c'), cells('d')]]), [['a', 'b', 'c'], ['d', '', '']]);
    assert.deepEqual(tableGrid([[cells('a', 'b'), [{ words: 'c', colspan: '5' }]]]), [['a', 'b'], ['c', '']]);
  });

  it('is no grid when a row is wider than the first or a row span is 0', () => {
    assert.equal(tableGrid([[cells('a', 'b'), cells('c', 'd', 'e')]]), null);
    assert.equal(tableGrid([[[{ words: 'a', rowspan: '0' }, { words: 'b' }], cells('c', 'd')]]), null);
  });

  it('skips rows with no cells of their own', () => {
    assert.deepEqual(tableGrid([[cells('a', 'b'), [], cells('c', 'd')]]), [['a', 'b'], ['c', 'd']]);
  });
});

describe('pasted table words', () => {
  it('match the plain text in order, spaces, case and raised digits aside', () => {
    assert.ok(readsInOrder([['Area', 'Note'], ['m\u00b2', 'x y']], 'area\tnote\nm2\tx\ny'));
    assert.ok(!readsInOrder([['Note', 'Area']], 'Area\tNote'));
    assert.ok(!readsInOrder([['picture of a star']], 'Star'));
  });

  it('write a row with tabs between cells and spaces for breaks', () => {
    assert.equal(rowLine(['x\ny', 'z']), 'x y\tz');
    assert.equal(rowLine(['', 'Star']), 'Star', 'a paragraph never starts with a tab, which would make it code');
    assert.equal(rowLine(['wide', '']), 'wide');
  });
});
