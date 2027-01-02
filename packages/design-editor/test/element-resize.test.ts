import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseTemplate } from '@openartifactsai/dc';
import { elementBox, elementsKeepRatio, resizeElements, uniformScale, type ElementBox, type ElementSubject } from '../src/lib/element-resize.ts';

const still = { shift: false, alt: false, meta: false };
const absolute = { position: 'absolute', display: 'block', 'box-sizing': 'border-box' };

function box(
  [x, y, w, h]: [number, number, number, number],
  { html = '<div></div>', inline = {}, computed = {}, ...rest }: Partial<ElementSubject> & { html?: string } = {},
): ElementBox {
  const model = parseTemplate(html);
  return elementBox({
    model,
    element: model.elements.at(-1)!,
    inline: { position: 'absolute', left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px`, ...inline },
    computed: { ...absolute, left: `${x}px`, top: `${y}px`, ...computed },
    rect: { x, y, w, h },
    parentDisplay: 'block',
    scale: 1,
    ...rest,
  });
}

const oval = (inline: Record<string, string> = {}) =>
  box([100, 100, 80, 80], { inline, computed: { 'border-top-left-radius': '50%', 'border-top-right-radius': '50%', 'border-bottom-right-radius': '50%', 'border-bottom-left-radius': '50%' } });

describe('resizing one element', () => {
  it('keeps the far edge when the west or north one moves', () => {
    assert.deepEqual(resizeElements([box([100, 50, 200, 100])], 'w', -40, 0, still), [{ width: '240px', left: '60px' }]);
    assert.deepEqual(resizeElements([box([100, 50, 200, 100])], 'n', 0, 10, still), [{ height: '90px', top: '60px' }]);
    assert.deepEqual(resizeElements([box([100, 50, 200, 100])], 'se', 30, 20, still), [{ width: '230px', height: '120px' }]);
  });

  it('changes right and bottom of an element placed by them', () => {
    const placed = box([100, 50, 200, 100], { inline: { left: '', top: '', right: '40px', bottom: '30px' } });
    assert.deepEqual(resizeElements([placed], 'se', 20, 10, still), [{ width: '220px', right: '20px', height: '110px', bottom: '20px' }]);
    assert.deepEqual(resizeElements([placed], 'w', -20, 0, still), [{ width: '220px' }]);
  });

  it('leaves a place that a value fills in alone across the drag, and writes it along the drag', () => {
    const locked = { html: '<div data-keep-ratio="true"></div>' };
    const placed = box([100, 50, 200, 100], { ...locked, inline: { top: '{{ y }}' } });
    assert.deepEqual(resizeElements([placed], 'e', 100, 0, still), [{ width: '300px', height: '150px' }]);
    assert.equal(resizeElements([placed], 's', 0, 50, still)[0]!.height, '150px');
    assert.deepEqual(resizeElements([box([100, 50, 200, 100], locked)], 'e', 100, 0, still), [{ width: '300px', height: '150px', top: '25px' }]);
    assert.equal(resizeElements([box([100, 50, 200, 100], { ...locked, inline: { left: '{{ x }}' } })], 'w', -100, 0, still)[0]!.left, '0px');
  });

  it('does not hold the proportions when a value fills in the other side', () => {
    const tall = box([100, 50, 200, 100], { html: '<div data-keep-ratio="true"></div>', inline: { height: '{{ h }}' } });
    assert.deepEqual(resizeElements([tall], 'e', 100, 0, still), [{ width: '300px' }]);
    assert.deepEqual(Object.keys(resizeElements([tall], 's', 0, 50, still)[0]!).sort(), ['height', 'left', 'width']);
  });

  it('writes only the size of an element in the flow', () => {
    const flowing = box([0, 0, 200, 100], { inline: { position: 'relative' } });
    assert.deepEqual(resizeElements([flowing], 'nw', -20, -10, still), [{ width: '220px', height: '110px' }]);
  });

  it('leaves padding and border out of a content-box size', () => {
    const padded = box([0, 0, 122, 62], { computed: { 'box-sizing': 'content-box', 'padding-left': '10px', 'padding-right': '10px', 'border-left-width': '1px', 'border-right-width': '1px' } });
    assert.deepEqual(resizeElements([padded], 'e', 40, 0, still), [{ width: '140px' }]);
    // Never below its own padding and border.
    assert.deepEqual(resizeElements([padded], 'e', -500, 0, still), [{ width: '0px' }]);
  });

  it('stops at 8px, and does not grow an element already smaller', () => {
    assert.deepEqual(resizeElements([box([0, 0, 100, 100])], 'e', -500, 0, still), [{ width: '8px' }]);
    assert.deepEqual(resizeElements([box([0, 0, 4, 100])], 'e', -2, 0, still), [{}]);
  });

  it('lists nothing when the size rounds to the one it had', () => {
    assert.deepEqual(resizeElements([box([0, 0, 100.4, 50])], 'se', 0.05, 0, still), [{}]);
  });

  it('holds a circle at 1:1, from the middle of the edge not dragged, until ⌘ or Ctrl frees it', () => {
    assert.deepEqual(resizeElements([oval()], 'e', 40, 0, still), [{ width: '120px', height: '120px', top: '80px' }]);
    assert.deepEqual(resizeElements([oval()], 'e', 40, 0, { ...still, meta: true }), [{ width: '120px' }]);
    assert.deepEqual(resizeElements([oval()], 'e', 40, 0, { ...still, meta: true, shift: true }), [{ width: '120px', height: '120px', top: '80px' }]);
  });

  it('takes the axis further from 1 when shrinking a corner with the ratio kept', () => {
    assert.deepEqual(resizeElements([box([0, 0, 100, 100])], 'se', -50, -10, { ...still, shift: true }), [{ width: '50px', height: '50px' }]);
    assert.deepEqual(resizeElements([box([0, 0, 100, 100])], 'se', -50, -10, still), [{ width: '50px', height: '90px' }]);
    assert.deepEqual(resizeElements([box([0, 0, 100, 100])], 'e', 20, 0, { ...still, shift: true }), [{ width: '120px' }]);
  });

  it('keeps an image in proportion at its corners and not at its edges', () => {
    const image = box([0, 0, 100, 50], { html: '<img>' });
    assert.deepEqual(resizeElements([image], 'se', 100, 0, still), [{ width: '200px', height: '100px' }]);
    assert.deepEqual(resizeElements([image], 'e', 100, 0, still), [{ width: '200px' }]);
  });

  it('grows both sides from the centre with Alt, unless it is already placed about it', () => {
    assert.deepEqual(resizeElements([box([100, 50, 200, 100])], 'e', 20, 0, { ...still, alt: true }), [{ width: '240px', left: '80px' }]);
    const margins = box([100, 50, 200, 100], { inline: { left: '0px', right: '0px', margin: '0 auto' } });
    assert.deepEqual(resizeElements([margins], 'e', 20, 0, { ...still, alt: true }), [{ width: '220px' }]);
  });

  it('holds the far edge of an element that shifts itself back by half', () => {
    const half = box([300, 50, 200, 100], { inline: { left: '50%', translate: '-50% 0' }, computed: { left: '400px' } });
    assert.deepEqual(resizeElements([half], 'w', -40, 0, still), [{ width: '240px', left: '380px' }]);
  });

  it('stops a flex parent from squeezing a locked element', () => {
    const squeezed = box([0, 0, 80, 80], { inline: { position: 'static', 'border-radius': '50%' }, computed: { position: 'static', 'flex-shrink': '1' }, parentDisplay: 'flex' });
    assert.equal(resizeElements([{ ...squeezed, locked: true }], 'se', 40, 0, still)[0]!['flex-shrink'], '0');
    assert.equal(resizeElements([squeezed], 'se', 40, 0, { ...still, meta: true })[0]!['flex-shrink'], undefined);
  });

  it('measures a scaled element in its own px', () => {
    const scaled = box([0, 0, 200, 100], { scale: 2 });
    assert.deepEqual(resizeElements([scaled], 'e', 20, 0, still), [{ width: '110px' }]);
  });

  it('accepts ancestors that only scale evenly', () => {
    assert.equal(uniformScale([{ transform: 'matrix(2, 0, 0, 2, 10, 0)' }, { scale: '1.5' }]), 3);
    assert.equal(uniformScale([{ transform: 'matrix(1, 0.2, -0.2, 1, 0, 0)' }]), null);
    assert.equal(uniformScale([{ transform: 'matrix(-1, 0, 0, 1, 0, 0)' }]), null);
    assert.equal(uniformScale([{ scale: '1 2' }]), null);
    assert.equal(uniformScale([{ rotate: '10deg' }]), null);
  });
});

describe('resizing several elements', () => {
  it('scales all of them when one is locked by name', () => {
    const boxes = [box([0, 0, 100, 100], { html: '<div data-keep-ratio="true"></div>' }), box([100, 0, 100, 50])];
    assert.equal(elementsKeepRatio(boxes), true);
    assert.deepEqual(resizeElements(boxes, 'se', 200, 0, still), [
      { width: '200px', height: '200px' },
      { width: '200px', left: '200px', height: '100px' },
    ]);
  });

  it('stretches unlocked ones along the dragged edge, ⌘ or not', () => {
    const boxes = [box([0, 0, 100, 100]), box([100, 0, 100, 50])];
    assert.equal(elementsKeepRatio(boxes), false);
    assert.deepEqual(resizeElements(boxes, 'e', 100, 0, still), [{ width: '150px' }, { width: '150px', left: '150px' }]);
    assert.deepEqual(resizeElements([oval(), oval()], 'se', 80, 0, { ...still, meta: true })[0]!.height, '160px');
  });

  it('moves and resizes each only as far as it can', () => {
    const boxes = [box([0, 0, 100, 100], { inline: { position: 'static' } }), box([100, 0, 100, 100], { computed: { display: 'inline' } })];
    assert.deepEqual(resizeElements(boxes, 'e', 200, 0, still), [{ width: '200px' }, { left: '200px' }]);
  });

  it('stops where the first one reaches 8px', () => {
    const boxes = [box([0, 0, 100, 100]), box([100, 0, 20, 100])];
    assert.deepEqual(resizeElements(boxes, 'e', -110, 0, still), [{ width: '40px' }, { width: '8px', left: '40px' }]);
  });

  it('turns a rotated member about its centre', () => {
    const turned = { ...box([100, 0, 100, 100]), turned: true };
    const boxes = [box([0, 0, 100, 100]), turned];
    assert.equal(elementsKeepRatio(boxes), true);
    assert.deepEqual(resizeElements(boxes, 'se', 200, 0, still)[1], { width: '200px', left: '200px', height: '200px' });
  });
});
