import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { insertNoteRows, moveNoteSpan, noteMarks, parseNoteLines, plainNoteRows, toggleNoteMark } from '../src/index.ts';

describe('bold and italic in notes', () => {
  it('sets a mark on all the picked words unless they all have it', () => {
    assert.equal(toggleNoteMark('a **b** c', [0, 5], 'bold'), '**a b c**');
    assert.equal(toggleNoteMark('**a b c**', [0, 5], 'bold'), 'a b c');
    assert.equal(toggleNoteMark('**a b c**', [2, 3], 'bold'), '**a** b **c**');
    assert.equal(toggleNoteMark('**a b c**', [3, 2], 'bold'), '**a** b **c**');
  });

  it('keeps list items and the other mark', () => {
    assert.equal(toggleNoteMark('- one\n- **two**', [0, 7], 'italic'), '- *one*\n- ***two***');
  });

  it('is on only when every picked word has it', () => {
    assert.deepEqual(noteMarks('a **b** c', [2, 3]), { bold: true, italic: false });
    assert.deepEqual(noteMarks('a **b** c', [0, 3]), { bold: false, italic: false });
    assert.deepEqual(noteMarks('***b***', [0, 1]), { bold: true, italic: true });
  });
});

describe('lines put into notes', () => {
  const into = (notes: string, at: number, lines: string, to = at) => insertNoteRows(notes, [at, to], parseNoteLines(lines));

  it('split the words they are put between', () => {
    assert.deepEqual(into('ab', 1, 'x\ny'), { notes: 'ax\nyb', span: [4, 4] });
    assert.deepEqual(into('ab', 1, '- x\n- y'), { notes: 'a\n- x\n- y\nb', span: [5, 5] });
  });

  it('become items inside a list', () => {
    assert.deepEqual(into('- ab\n- c', 1, 'x\n\ny\nz'), { notes: '- ax\n- y\n- zb\n- c', span: [6, 6] });
    assert.equal(into('1. ab\n2. c', 1, 'x\ny\nz').notes, '1. ax\n2. y\n3. zb\n4. c');
    assert.equal(into('1. ab\n2. c', 1, '- x\n  - y\n- z').notes, '1. ax\n  - y\n2. zb\n3. c');
  });

  it('take the place of the selection, or only remove it', () => {
    assert.deepEqual(insertNoteRows('a\nb\nc', [1, 4], []), { notes: 'ac', span: [1, 1] });
    assert.deepEqual(insertNoteRows('one two', [4, 7], plainNoteRows('one two', 4, 'six')), { notes: 'one six', span: [7, 7] });
  });
});

describe('words dragged inside notes', () => {
  it('move, or stay when copied', () => {
    assert.deepEqual(moveNoteSpan('one two three', [4, 8], 13, false), { notes: 'one threetwo ', span: [13, 13] });
    assert.deepEqual(moveNoteSpan('one two three', [4, 8], 0, true), { notes: 'two one two three', span: [4, 4] });
  });

  it('take their bullets along', () => {
    assert.equal(moveNoteSpan('- a\n- b\nend', [0, 3], 7, false)?.notes, '- \nend\n- a\n- b');
  });

  it('do nothing when let go over themselves', () => {
    assert.equal(moveNoteSpan('one two three', [4, 8], 6, false), null);
  });
});
