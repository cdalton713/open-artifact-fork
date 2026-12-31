import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Node as PMNode } from 'prosemirror-model';
import { groupsIn, listsIn, tableIn } from '../src/paste/plain-lines.ts';
import { shown } from './press.ts';

const lists = (text: string, into: Parameters<typeof listsIn>[1] = 'line') => listsIn(text, into)?.map(shown).join(' ') ?? null;

describe('lines that show a list', () => {
  it('open with a bullet or a number, of whatever kind', () => {
    assert.equal(lists('• one\n• two'), 'ul[one, two]');
    assert.equal(lists('‣ one\n◦ two\n▪ three'), 'ul[one, two, three]');
    assert.equal(lists('1) one\n2) two'), 'ol[one, two]');
    assert.equal(lists('3. one\n4. two'), 'ol3[one, two]');
  });

  it('with words between them', () => {
    assert.equal(lists('Buy:\n- milk\n- eggs\nand go home'), 'Buy: ul[milk, eggs] and go home');
    assert.equal(lists('- milk\n\nLater\n\n- eggs'), 'ul[milk] Later ul[eggs]');
  });

  it('one inside another where they stand further in, lettered ones under a number too', () => {
    assert.equal(lists('- a\n  - b\n  - c\n- d'), 'ul[a ul[b, c], d]');
    assert.equal(lists('1. a\n   a. b\n   b. c\n2. d'), 'ol[a ol[b, c], d]');
    assert.equal(lists('1. a\n   - b\n2. d'), 'ol[a ul[b], d]');
  });

  it('go on past a blank line only with the next number', () => {
    assert.equal(lists('1. a\n\n2. b'), 'ol[a, b]');
    assert.equal(lists('- a\n\n- b'), 'ul[a] ul[b]');
  });

  it('are two at least, and count something', () => {
    assert.equal(lists('• one'), null);
    assert.equal(lists('one\ntwo'), null);
    assert.equal(lists('3. März\n17. April'), null);
    assert.equal(lists('- $5\n+ $6\ntotal'), null);
  });
});

describe('rows of cells parted by tabs', () => {
  const read = (text: string, inTable = false) => {
    const table = tableIn(text, inTable);
    return table && { shown: shown(table), heads: headsOf(table) };
  };
  const headsOf = (table: PMNode) => table.children.map(row => row.children.filter(cell => cell.attrs.header).length);

  it('are a table, its first row the head', () => {
    assert.deepEqual(read('a\tb\nc\t d \n'), { shown: 'table[a, b c, d]', heads: [2, 0] });
    assert.deepEqual(read('a\t\r\nc\td'), { shown: 'table[a, _ c, d]', heads: [2, 0] });
  });

  it('have no head in another table', () => assert.deepEqual(read('a\tb\nc\td', true)?.heads, [0, 0]));

  it('unless there is one row, or they are not all as long', () => {
    for (const text of ['a\tb', 'a\nb', 'a\tb\nc', 'a\tb\nc\td\te', '\tb\n\td']) assert.equal(tableIn(text, false), null, JSON.stringify(text));
  });
});

describe('groups of lines', () => {
  it('keep the blank line between them', () => {
    assert.deepEqual(groupsIn('a\nb\n\nc\nd'), ['a', 'b', '', 'c', 'd']);
  });

  it('but blank lines between single ones are how paragraphs are told apart', () => {
    assert.equal(groupsIn('a\n\nb\n\nc'), null);
    assert.equal(groupsIn('a\nb'), null);
  });
});
