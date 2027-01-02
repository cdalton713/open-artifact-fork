import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type SlideNode } from '@openartifactsai/slides-core';
import { dragKeepsRatio, ratioAfterSize, ratioEligible, ratioLocked, ratioSize } from '../src/lib/multi-resize.ts';

const nodes = (): SlideNode[] =>
  compileSlide(`<section id="s1" style="background:#ffffff">
    <x-shape kind="ellipse" style="position:absolute;left:100px;top:100px;width:200px;height:200px;background:#224466"></x-shape>
    <x-shape kind="ellipse" style="position:absolute;left:400px;top:100px;width:300px;height:200px;background:#224466"></x-shape>
    <div style="position:absolute;left:800px;top:100px;width:300px;height:300px;border-radius:300px;background:#446688"></div>
    <x-shape kind="rect" style="position:absolute;left:100px;top:500px;width:200px;height:100px;background:#446688"></x-shape>
    <img src="/_blob/a" alt="" style="position:absolute;left:400px;top:500px;width:400px;height:300px;object-fit:cover">
    <x-shape kind="line" style="position:absolute;left:900px;top:500px;width:300px;height:4px;background:#000"></x-shape>
  </section>`).slide!.children;

describe('Lock ratio', () => {
  it('is offered for shapes and boxes, not pictures, tables or lines', () => {
    const [circle, oval, roundBox, rect, picture, line] = nodes();
    for (const node of [circle!, oval!, roundBox!, rect!]) assert.equal(ratioEligible(node), true, node.kind);
    assert.equal(ratioEligible(picture!), false);
    assert.equal(ratioEligible(line!), false);
  });

  it('is on by default only for circles and fully rounded squares', () => {
    const [circle, oval, roundBox, rect, picture] = nodes();
    assert.equal(ratioLocked(circle!, 200, 200), true);
    assert.equal(ratioLocked(oval!, 300, 200), false);
    assert.equal(ratioLocked(roundBox!, 300, 300), true);
    assert.equal(ratioLocked(rect!, 200, 100), false);
    assert.equal(ratioLocked(picture!, 400, 300), false);
    assert.equal(ratioLocked({ ...circle!, keepRatio: false }, 200, 200), false);
    assert.equal(ratioLocked({ ...rect!, keepRatio: true }, 200, 100), true);
  });

  it('marks an oval sized into a circle as unlocked instead of locking it', () => {
    const [, oval] = nodes();
    const sized = ratioAfterSize(oval!, 200, 200);
    assert.equal(sized.keepRatio, false);
    assert.equal(ratioAfterSize(oval!, 250, 200).keepRatio, undefined);
    const chosen = { ...oval!, keepRatio: true };
    assert.equal(ratioAfterSize(chosen, 200, 200, chosen).keepRatio, true);
  });

  it('scales the other side to a hundredth of a pixel', () => {
    assert.deepEqual(ratioSize(300, 200, 100), [300, 150]);
    assert.deepEqual(ratioSize(100, 300, 100), [100, 33.33]);
    assert.deepEqual(ratioSize(1, 1000, 10), [1, 1]);
  });

  it('frees a locked drag with Cmd or Ctrl, and locks a free one with Shift', () => {
    const keys = (shiftKey: boolean, metaKey = false, ctrlKey = false) => ({ shiftKey, metaKey, ctrlKey });
    assert.equal(dragKeepsRatio(true, keys(false)), true);
    assert.equal(dragKeepsRatio(true, keys(false, true)), false);
    assert.equal(dragKeepsRatio(true, keys(false, false, true)), false);
    assert.equal(dragKeepsRatio(true, keys(true, true)), true);
    assert.equal(dragKeepsRatio(false, keys(false)), false);
    assert.equal(dragKeepsRatio(false, keys(true)), true);
    assert.equal(dragKeepsRatio(false, keys(true), false), false);
  });
});
