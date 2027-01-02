import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CellPicture, TableCell } from '@openartifactsai/slides-core';
import { cellEdgeChange } from '../src/lib/cell-edge.ts';

const picture = (src: string): CellPicture => ({ kind: 'image', src, style: {} });
const cell = (text: string, more: Partial<TableCell> = {}): TableCell => ({ tag: 'td', style: {}, runs: text ? [{ text }] : [], ...more });
const start = { start: true, end: false };
const end = { start: false, end: true };

describe('Backspace and Delete at the ends of a cell', () => {
  const illustrated = cell('words', { before: [picture('a.png'), picture('b.png')], after: [picture('c.png'), picture('d.png')] });

  it('take the picture next to the words', () => {
    assert.deepEqual(cellEdgeChange(illustrated, 'Backspace', start), { drops: 'picture', cell: { ...illustrated, before: [picture('a.png')] } });
    assert.deepEqual(cellEdgeChange(illustrated, 'Delete', end), { drops: 'picture', cell: { ...illustrated, after: [picture('d.png')] } });
  });

  it('are left to the browser with characters that way, or with nothing there', () => {
    assert.equal(cellEdgeChange(illustrated, 'Backspace', end), null);
    assert.equal(cellEdgeChange(illustrated, 'Delete', start), null);
    assert.equal(cellEdgeChange(cell('words'), 'Backspace', start), null);
    assert.equal(cellEdgeChange(cell(''), 'Delete', { start: true, end: true }), null);
  });

  it('make a list of one line plain, and take an empty first line off a longer one', () => {
    const listed = (text: string) => cell(text, { style: { 'list-style-type': 'disc', color: '#111111' } });
    assert.deepEqual(cellEdgeChange(listed('one'), 'Backspace', start), { drops: 'list', cell: cell('one', { style: { color: '#111111' } }) });
    assert.deepEqual(cellEdgeChange(listed('\ntwo'), 'Backspace', start), { drops: 'line' });
    assert.equal(cellEdgeChange(listed('one\ntwo'), 'Backspace', start), null);
    assert.equal(cellEdgeChange(listed('one'), 'Delete', end), null);
  });
});
