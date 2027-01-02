import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { NotesState } from '@openartifactsai/slides-core';
import { NoteSteps, runsOn } from '../src/lib/note-steps.ts';

const at = (notes: string): NotesState => ({ notes, span: [notes.length, notes.length] });

test('typing in one go is one step', () => {
  const steps = new NoteSteps();
  for (const before of ['', 'a', 'ab']) steps.record(at(before), true);
  assert.deepEqual(steps.step('undo', at('abc')), at(''));
  assert.equal(steps.step('undo', at('')), null);
  assert.deepEqual(steps.step('redo', at('')), at('abc'));
});

test('moving the caret starts another step', () => {
  const steps = new NoteSteps();
  steps.record(at(''), true);
  steps.pause();
  steps.record(at('a'), true);
  assert.deepEqual(steps.step('undo', at('ab')), at('a'));
  assert.deepEqual(steps.step('undo', at('a')), at(''));
});

test('a command is a step of its own, and typing after it another', () => {
  const steps = new NoteSteps();
  steps.record(at('a'), true);
  steps.record(at('- '), false);
  steps.record(at('list'), true);
  assert.deepEqual(steps.step('undo', at('list x')), at('list'));
  assert.deepEqual(steps.step('undo', at('list')), at('- '));
});

test('a change after an undo leaves nothing to redo', () => {
  const steps = new NoteSteps();
  steps.record(at(''), true);
  steps.step('undo', at('a'));
  steps.record(at(''), true);
  assert.equal(steps.step('redo', at('b')), null);
  steps.clear();
  assert.equal(steps.step('undo', at('b')), null);
});

test('only typing and deleting letters run on', () => {
  assert.ok(runsOn('insertText') && runsOn('insertParagraph') && runsOn('deleteContentBackward') && runsOn('insertCompositionText'));
  assert.ok(!runsOn('insertFromPaste') && !runsOn('deleteByCut') && !runsOn('formatBold') && !runsOn('insertReplacementText'));
});
