import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseNoteLines, type NoteSpan } from '@openartifactsai/slides-core';
import {
  caretStartsItem,
  endOfNotes,
  listLevelWords,
  notesAfterInput,
  notesPickOf,
  pickedNoteWords,
  placeInWholeNotes,
  placeNoteStrip,
  spanAfterOutsideEdit,
} from '../src/lib/notes-field.ts';

const typed = (before: string, drawn: string, caret: number, data = ' ') =>
  notesAfterInput(before, parseNoteLines(drawn), { type: 'insertText', data, span: [caret, caret] });

test('a marker and a space at the start of a line become a list', () => {
  assert.deepEqual(typed('\\-', '\\- ', 2), { notes: '- ', span: [0, 0], typed: '\\- ' });
  assert.deepEqual(typed('1.words', '1\\. words', 3), { notes: '1. words', span: [0, 0], typed: '1\\. words' });
  assert.deepEqual(typed('x -', 'x - ', 4), { notes: 'x - ', span: [4, 4] });
});

test('only a typed space does it', () => {
  assert.equal(typed('\\-', '\\- ', 2, 'x').typed, undefined);
  assert.equal(notesAfterInput('', parseNoteLines('\\- '), { type: 'insertFromPaste', data: ' ', span: [2, 2] }).typed, undefined);
  assert.equal(notesAfterInput('', parseNoteLines('\\- '), { type: 'insertText', data: ' ', span: [0, 2] }).typed, undefined);
});

test('numbers follow an edit in a list', () => {
  const after = notesAfterInput('1. a\n2. b\n3. c', parseNoteLines('1. a\n3. c'), { type: 'deleteContentBackward', data: null, span: [1, 1] });
  assert.equal(after.notes, '1. a\n2. c');
});

test('the caret is at the start of an item only before its first letter', () => {
  const at = (notes: string, span: NoteSpan): boolean => caretStartsItem({ notes, span });
  assert.ok(at('- a\n- b', [0, 0]) && at('- a\n- b', [2, 2]) && at('- ', [0, 0]));
  assert.ok(!at('- a\n- b', [1, 1]) && !at('- a\n- b', [0, 1]) && !at('a', [0, 0]));
});

test('the caret stays with its words when the notes change elsewhere', () => {
  const caret = (notes: string, at: number, next: string) => spanAfterOutsideEdit({ notes, span: [at, at] }, next)[0];
  assert.equal(caret('one two', 2, 'one more two'), 2);
  assert.equal(caret('one two', 6, 'one more two'), 11);
  assert.equal(caret('- **be** brave', 5, 'Now:\n- **be** brave'), 10);
  assert.equal(caret('one two', 7, ''), 0);
  assert.deepEqual(spanAfterOutsideEdit({ notes: 'a b', span: [2, 3] }, 'xx a b'), [5, 6]);
});

test('the end of the notes is past the last drawn letter', () => {
  assert.equal(endOfNotes(''), 0);
  assert.equal(endOfNotes('- **a**\n1. b'), 3);
});

test('the strip is over the middle of the words, inside the window', () => {
  const strip = { width: 100, height: 40 };
  assert.deepEqual(placeNoteStrip({ left: 300, top: 200, width: 40, height: 20 }, strip, 800), { left: 270, top: 152 });
  assert.deepEqual(placeNoteStrip({ left: 300, top: 56, width: 40, height: 20 }, strip, 800), { left: 270, top: 8 });
  assert.deepEqual(placeNoteStrip({ left: 300, top: 55, width: 40, height: 20 }, strip, 800), { left: 270, top: 83 });
  assert.equal(placeNoteStrip({ left: 0, top: 200, width: 10, height: 20 }, strip, 800).left, 8);
  assert.equal(placeNoteStrip({ left: 790, top: 200, width: 10, height: 20 }, strip, 800).left, 692);
});

test('a place in the shown notes is the same letter in the whole notes', () => {
  assert.equal(placeInWholeNotes('\n\nTARGET\n', 'TARGET', 3), 5);
  assert.equal(placeInWholeNotes('\n- one\n- **two** x\n', '- one\n- **two** x', 5), 6);
  assert.equal(placeInWholeNotes('\n\u00a0a b', 'a\u00a0b', 2), 4);
  assert.equal(placeInWholeNotes('one', 'one', 3), 3);
});

test('picked words are told without the marks before them, and not once the notes change', () => {
  const pick = notesPickOf({ notes: 'say **brave\u00a0words** now', span: [15, 4] });
  assert.deepEqual(pickedNoteWords(pick, 'say **brave words** now'), { text: 'brave words', at: 6 });
  assert.deepEqual(pickedNoteWords(pick, 'say **brave words** later'), { text: '', at: 6 });
  assert.equal(pickedNoteWords(notesPickOf({ notes: 'a b', span: [1, 1] }), 'a b').text, '');
});

test('the words for a level count what moved along', () => {
  assert.equal(listLevelWords(2, 0), 'List level 2');
  assert.equal(listLevelWords(3, 1), 'List level 3. 1 item under it moved too.');
  assert.equal(listLevelWords(5, 4), 'List level 5. 4 items under it moved too.');
});
