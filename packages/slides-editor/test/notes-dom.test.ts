import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serializeNoteLines } from '@openartifactsai/slides-core';
import { notesMarkup, readNotes } from '../src/lib/notes-dom.ts';
import { textNode, treeOf, type TreeNode } from './notes-tree.ts';

const read = (markup: string): string => serializeNoteLines(readNotes<TreeNode>(treeOf(markup)).rows);
const NOTES = 'Hello **bold** and *slanted*\n\n- one\n  - ***deep***\n- two\n3. three\n4. four\n9. nine';

test('notes are drawn as blocks and nested lists', () => {
  assert.equal(notesMarkup('a <x> & **b** ***c***'), '<div dir="auto">a &lt;x&gt; &amp; <strong>b</strong> <strong><em>c</em></strong></div>');
  assert.equal(notesMarkup('- one\n  - two\n- three'), '<ul dir="auto"><li>one<ul><li>two</li></ul></li><li>three</li></ul>');
  assert.equal(notesMarkup(''), '<div dir="auto"><br></div>');
});

test('a list starts at its first number, and an item that skips says its own', () => {
  assert.equal(notesMarkup('3. a\n4. b\n9. c'), '<ol dir="auto" start="3"><li value="3">a</li><li value="4">b</li><li value="9">c</li></ol>');
  assert.equal(notesMarkup('1. a\n2. b'), '<ol dir="auto"><li>a</li><li>b</li></ol>');
});

test('drawn notes read back as they were', () => {
  for (const notes of ['', 'one', 'one\n\ntwo', NOTES, '\\- not an item', '0. zero', '- \n- x']) {
    assert.equal(read(notesMarkup(notes)), notes);
  }
});

test('markup left by editing reads as lines', () => {
  assert.equal(read('one<div>two</div>three'), 'one\ntwo\nthree');
  assert.equal(read('<div>a<br>b<br></div><div><br></div>'), 'a\nb\n');
  assert.equal(read('<div>a\nb</div>'), 'a\nb');
  assert.equal(read('<ul><li><br></li><li></li><li><ul><li>x</li></ul></li></ul>'), '- \n- \n  - x');
  assert.equal(read('<ul><li>a</li><ul><li>b</li></ul></ul>'), '- a\n  - b');
  assert.equal(read('<li>stray</li>'), '- stray');
  assert.equal(read('<ul>\n<li>a</li>\n</ul>'), '- a');
});

test('emphasis is read from tags and from styles', () => {
  assert.equal(read('<b>a</b><span style="font-weight:700">b</span><i>c</i>'), '<b>ab</b><i>c</i>');
  assert.equal(read('<strong>a<span style="font-weight:normal">b</span></strong>'), '**a**b');
});

test('items count on from the start and from an item with a number of its own', () => {
  assert.equal(read('<ol start="4"><li>a</li><li value="8">b</li><li>c</li></ol>'), '4. a\n8. b\n9. c');
  assert.equal(read('<ol start="-2"><li>a</li></ol>'), '1. a');
  assert.equal(read('<ul><li>a</li><li value="3">b</li></ul>'), '- a\n3. b');
});

test('no-break spaces typed at the edges of text are plain spaces', () => {
  assert.equal(read('<div>a&nbsp;</div>'), 'a ');
  assert.equal(read('<div>a &nbsp; b</div>'), 'a   b');
  assert.equal(read('<div>10&nbsp;km</div>'), '10\u00a0km');
});

test('every offset of the drawn text has a place that reads back as that offset', () => {
  for (const notes of ['', 'ab', '\n\na', NOTES]) {
    const root = treeOf(notesMarkup(notes));
    const { rows, place } = readNotes<TreeNode>(root);
    const length = rows.reduce((total, row) => total + row.runs.reduce((sum, run) => sum + run.text.length, 0) + 1, -1);
    for (let offset = 0; offset <= length; offset++) assert.deepEqual(readNotes(root, [place(offset)]).at, [offset]);
  }
});

test('a point between blocks is at the start of the next line', () => {
  const root = treeOf('<div>one</div><div>two</div>');
  assert.deepEqual(readNotes(root, [[root, 0], [root, 1], [root, 2]]).at, [0, 4, 7]);
  const second = textNode(root, 'two');
  assert.deepEqual(readNotes(root, [[second, 1]]).at, [5]);
});
