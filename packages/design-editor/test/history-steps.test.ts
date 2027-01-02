import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canTakeStep, useDocument } from '../src/state/document.ts';

const doc = useDocument.getState;
const note = (x: number) => ({ x, y: 0, text: 'n' });
const open = () => doc().load({ title: 'History', readOnly: false, canvas: { text: JSON.stringify({ notes: { a: note(0), b: note(0) } }), hash: '1' }, boards: {} });
const move = (id: 'a' | 'b', x: number) => doc().updateCanvas((c) => ({ ...c, notes: { ...c.notes, [id]: { ...c.notes[id]!, x } } }));
/** The canvas as it stands after someone else's change. */
const elsewhere = (notes: Record<string, ReturnType<typeof note>>) => useDocument.setState({ canvas: { ...doc().canvas, notes } });

test('there is no step to take before anything is done', () => {
  open();
  assert.equal(canTakeStep(doc(), 'undo'), false);
  assert.equal(canTakeStep(doc(), 'redo'), false);
  move('a', 5);
  assert.equal(canTakeStep(doc(), 'undo'), true);
  doc().undoLast();
  assert.equal(canTakeStep(doc(), 'undo'), false);
  assert.equal(canTakeStep(doc(), 'redo'), true);
});

test('a step someone else has already taken back no longer counts', () => {
  open();
  move('a', 5);
  elsewhere({ a: note(0), b: note(0) });
  assert.equal(doc().undo.length, 1);
  assert.equal(canTakeStep(doc(), 'undo'), false);
});

test('one step that still does something is enough, wherever it is on the list', () => {
  open();
  move('b', 3);
  move('a', 5);
  elsewhere({ b: note(3) });
  assert.equal(canTakeStep(doc(), 'undo'), true);
});

test('a pending drop can be undone before the file arrives, then redone with the same id', () => {
  open();
  useDocument.setState({ undo: [], redo: [] });
  const picture = { kind: 'image', src: '/_blob/tree', x: 32, y: 70 } as const;
  const id = doc().reserveUpload('New image');
  assert.ok(canTakeStep(doc(), 'undo'));
  assert.equal(doc().canvas.notes[id], undefined);
  doc().undoLast();
  assert.ok(canTakeStep(doc(), 'redo'));
  assert.equal(doc().finishUpload(id, picture), 'undone');
  assert.equal(doc().canvas.notes[id], undefined);
  doc().redoLast();
  assert.deepEqual(doc().canvas.notes[id], picture);
  assert.equal(doc().undo.length, 1);
  doc().undoLast();
  assert.equal(doc().canvas.notes[id], undefined);
});

test('a drop and subsequent edits keep their places in history when the upload finishes', () => {
  open();
  useDocument.setState({ undo: [], redo: [] });
  const id = doc().reserveUpload('New image');
  doc().undoLast();
  doc().redoLast();
  move('a', 47);
  assert.equal(doc().finishUpload(id, { kind: 'image', src: '/_blob/photo', x: 2, y: 3 }), 'placed');
  assert.equal(doc().undo.length, 2);
  doc().undoLast();
  assert.equal(doc().canvas.notes.a!.x, 0);
  assert.equal(doc().canvas.notes[id]?.src, '/_blob/photo');
  doc().undoLast();
  assert.equal(doc().canvas.notes[id], undefined);
});

test('failed and discarded uploads never revive an empty undo step', () => {
  open();
  useDocument.setState({ undo: [], redo: [] });
  const a = doc().reserveUpload('A'), b = doc().reserveUpload('B');
  doc().undoLast();
  doc().finishUpload(a, null);
  doc().finishUpload(b, null);
  assert.equal(doc().undo.length + doc().redo.length, 0);
  const c = doc().reserveUpload('C');
  doc().undoLast();
  move('b', 42);
  assert.equal(doc().finishUpload(c, { kind: 'image', src: '/_blob/old', x: 0, y: 0 }), 'discarded');
  assert.equal(doc().canvas.notes[c], undefined);
  assert.equal(doc().redo.length, 0);
});

test('long edits can trim history without cancelling an upload', () => {
  open();
  useDocument.setState({ undo: [], redo: [] });
  const id = doc().reserveUpload('New image');
  for (let x = 1; x < 215; ++x) move('a', x);
  assert.equal(doc().finishUpload(id, { kind: 'image', src: '/_blob/photo', x: 2, y: 3 }), 'placed');
  assert.equal(doc().canvas.notes[id]?.src, '/_blob/photo');
  assert.equal(doc().undo.length, 200);
});
