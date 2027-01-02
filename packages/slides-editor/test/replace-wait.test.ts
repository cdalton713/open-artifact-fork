import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pasteWait, waitScene } from '../src/lib/replace-wait.ts';

/** A wait with the notices it put up: which are open, and how the person closes one. */
function setUp() {
  const open = new Set<number>();
  const dismiss: (() => void)[] = [];
  const wait = pasteWait((lapsed) => {
    const id = dismiss.length;
    open.add(id);
    dismiss.push(() => {
      open.delete(id);
      lapsed();
    });
    return () => open.delete(id);
  });
  return { wait, open, dismiss };
}

describe('waiting for a paste to replace the selection', () => {
  it('is taken once', () => {
    const { wait, open } = setUp();
    assert.equal(wait.take(), false);
    wait.start();
    assert.deepEqual([...open], [0]);
    assert.equal(wait.take(), true);
    assert.equal(open.size, 0);
    assert.equal(wait.take(), false);
  });

  it('ends with its notice', () => {
    const { wait, dismiss } = setUp();
    wait.start();
    dismiss[0]!();
    assert.equal(wait.take(), false);
  });

  it('starts over with one notice, which the one before cannot end', () => {
    const { wait, open, dismiss } = setUp();
    wait.start();
    wait.start();
    assert.deepEqual([...open], [1]);
    dismiss[0]!();
    assert.equal(wait.take(), true);
  });

  it('belongs to a slide, a selection and a mode', () => {
    const scene = { slideId: 's1', selected: 'f1', typing: false, presenting: false, gridOpen: false };
    assert.equal(waitScene(scene), 's1,f1,false,false,false');
    for (const change of [{ slideId: 's2' }, { selected: '' }, { typing: true }, { presenting: true }, { gridOpen: true }]) {
      assert.notEqual(waitScene({ ...scene, ...change }), waitScene(scene));
    }
  });
});
