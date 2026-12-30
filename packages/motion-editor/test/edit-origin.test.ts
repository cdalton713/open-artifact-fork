import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeEdits } from '../src/app/edit-summary.ts';
import { InputFocus, editWasGesture, markEdit, withEditOrigin } from '../src/engine/edit-origin.ts';
import { automaticEdit, commitFields, hasFieldEdits, holdEdit, registerFieldEdit, watchFieldEdits } from '../src/engine/field-edits.ts';

function press(field: InputFocus<string>, id: number): void {
  field.down(false);
  field.ownPointer(id);
}

test('Editing text or contenteditable outside the editor protects the next primary press through release', () => {
  for (const tag of ['input', 'textarea', 'contenteditable']) {
    const field = new InputFocus<string>();
    field.input(tag);
    press(field, 2);
    assert.equal(field.accepts(true), false);
    const later = new Map<number, () => void>();
    field.release(2, (run, ms) => later.set(ms, run));
    later.get(0)!();
    assert.equal(field.accepts(true), false);
    later.get(500)!();
    assert.equal(field.accepts(true), true);
    assert.equal(field.accepts(false, 2), false);
  }
});

test('A new press replaces the guard. A late focusout or pointer release cannot clear a fresh edit', () => {
  const field = new InputFocus<string>();
  field.input('field');
  const blur = field.leave();
  field.input('field');
  blur();
  press(field, 7);
  const delayed: Array<() => void> = [];
  field.release(7, (run) => delayed.push(run));
  field.input('other');
  press(field, 7);
  delayed.forEach((run) => run());
  assert.equal(field.accepts(true), false);
  press(field, 9);
  assert.equal(field.accepts(true), true);
  assert.equal(field.accepts(false, 9), true);
  assert.equal(field.accepts(false, 7), false);
  field.release(9, (run, ms) => { assert.equal(ms, 0); run(); });
  assert.equal(field.accepts(false, 9), false);
});

test('Blur, manual submission and editor input relinquish the guard. Autosave leaves a pending field', () => {
  const field = new InputFocus<string>();
  for (const action of ['blur', 'manual', 'handled', 'auto']) {
    field.input('title');
    field.down(true);
    assert.equal(field.field, 'title');
    if (action === 'blur') field.leave()();
    else if (action === 'handled') field.handled();
    else field.submitted(action === 'auto');
    press(field, 4);
    assert.equal(field.accepts(true), action !== 'auto');
  }
});

test('Programmatic writes leave the original and replacement unmarked', () => {
  const before = {};
  const after = {};
  withEditOrigin(() => markEdit(before, false))();
  assert.equal(editWasGesture(before), false);
  assert.equal(editWasGesture(after), false);
  assert.deepEqual(before, {});
});

test('Field work signals only transitions and propagates manual and automatic save modes', () => {
  const seen: boolean[] = [];
  const modes: boolean[] = [];
  const stop = watchFieldEdits(() => seen.push(hasFieldEdits()));
  const release = holdEdit();
  const remove = registerFieldEdit(() => {
    modes.push(automaticEdit());
    commitFields();
  });
  release();
  commitFields(true);
  commitFields();
  assert.deepEqual(modes, [true, false]);
  assert.equal(automaticEdit(), false);
  remove();
  remove();
  stop();
  assert.deepEqual(seen, [true, false]);
});

test('Caption position and dimensions appear as movements and resizes in local activity', () => {
  const docs = (x: number, wide?: number) => new Map([
    ['modules/laid.json', { kind: 'json', text: JSON.stringify({ v: 1, items: [], captionsAt: { x, y: 0.8, wide } }) }],
  ]);
  assert.equal(summarizeEdits(new Map(), docs(0.4))[0]?.kind, 'move');
  assert.equal(summarizeEdits(docs(0.4), docs(0.5))[0]?.kind, 'move');
  assert.equal(summarizeEdits(docs(0.5), docs(0.5, 0.8))[0]?.kind, 'resize');
  assert.equal(summarizeEdits(docs(0.5, 0.8), new Map())[0]?.kind, 'resize');
});
