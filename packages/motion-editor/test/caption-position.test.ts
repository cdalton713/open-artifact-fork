import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captionOpensMenu, dragCaption, historyKey, type CaptionGrab } from '../src/captions/position.ts';
import { commitFields, hasFieldEdits, holdEdit, registerFieldEdit, watchFieldEdits } from '../src/engine/field-edits.ts';

const grab: CaptionGrab = {
  box: { x: 300, y: 220, w: 400, h: 60 }, width: 1000, height: 500, scale: 0.5,
  grip: 'move', place: { x: 0.5, y: 0.5, wide: 0.4 }, start: { x: 350, y: 140 },
};

test('Captions follow a drag at half display size. Corners scale and the sides resize about the middle.', () => {
  assert.deepEqual(dragCaption(grab, { x: 205, y: 245 }, []).place, { x: 0, y: 1, wide: 0.4 });
  assert.deepEqual(dragCaption({ ...grab, grip: 'corner' }, { x: 450, y: 155 }, []).place, { x: 0.5, y: 0.5, size: 2, wide: 0.8 });
  for (const [grip, x] of [['w', 300], ['e', 400]] as const) {
    assert.deepEqual(dragCaption({ ...grab, grip }, { x, y: 150 }, []).place, { x: 0.5, y: 0.5, wide: 0.6 });
  }
});

test('Edit only on a plain mouse click. Flush key moves for undo, redo and alternate redo.', () => {
  const mouse = { detail: 1, buttons: 0 };
  assert.equal(captionOpensMenu(mouse, false), false);
  assert.ok(captionOpensMenu(mouse, true));
  for (const trigger of [{ detail: 0 }, { buttons: 1 }, { mozInputSource: 0 }]) assert.ok(captionOpensMenu({ ...mouse, ...trigger }, false));
  const event = { key: 'z', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false };
  assert.ok(historyKey(event));
  assert.ok(historyKey({ ...event, key: 'y' }));
  assert.ok(historyKey({ ...event, ctrlKey: false, metaKey: true, shiftKey: true }));
  assert.equal(historyKey({ ...event, key: 'ArrowLeft' }), false);
});

test('A field can finish or leave during save. Pending work changes only when the first edit starts or the last one finishes.', () => {
  const changes: boolean[] = [];
  const stop = watchFieldEdits(() => changes.push(hasFieldEdits()));
  const release = holdEdit();
  let count = 0;
  const clear = registerFieldEdit(() => {
    count++;
    commitFields();
    clear();
  });
  commitFields();
  commitFields();
  assert.equal(count, 1);
  assert.ok(hasFieldEdits());
  release();
  release();
  stop();
  assert.deepEqual(changes, [true, false]);
});
