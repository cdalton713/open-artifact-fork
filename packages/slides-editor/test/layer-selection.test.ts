import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pathKey, reorderNode, type BoxNode, type NodePath, type Slide, type SlideNode, type TextNode } from '@openartifactsai/slides-core';
import {
  BACKGROUND_ROW,
  closedAfterEdit,
  closedAround,
  layerAfterEdit,
  layerArrowMove,
  layerItems,
  layerStep,
  layerTabStop,
  pickLayer,
  type LayerPick,
} from '../src/lib/layer-selection.ts';

const words = (text: string): TextNode => ({ kind: 'text', tag: 'p', runs: [{ text }], style: {} });
const box = (...children: SlideNode[]): BoxNode => ({ kind: 'box', style: {}, children });
const slideOf = (...children: SlideNode[]): Slide => ({ id: 's', style: {}, hidden: false, notes: '', children });
const none: ReadonlySet<string> = new Set();

/** The keys selected after a press on `key`, and the anchor. */
function press(slide: Slide, selected: string[], anchor: string | null, key: string, how: LayerPick): [string[], string | null] {
  const items = layerItems(slide, none);
  const paths = selected.map((one): NodePath => one.split('.').map(Number));
  const next = pickLayer(items, paths, anchor, items.find((item) => item.key === key)!, how);
  return [next.paths.map(pathKey), next.anchor];
}

describe('the rows of the layer list', () => {
  const slide = slideOf(words('back'), box(words('a'), words('b')), words('front'));

  it('runs front to back, each row knowing its place, with the background last', () => {
    assert.deepEqual(
      layerItems(slide, none).map((item) => [item.key, item.depth, item.at, item.count, item.open]),
      [['2', 0, 0, 4, undefined], ['1', 0, 1, 4, true], ['1.1', 1, 0, 2, undefined], ['1.0', 1, 1, 2, undefined], ['0', 0, 2, 4, undefined], [BACKGROUND_ROW, 0, 3, 4, undefined]],
    );
    assert.deepEqual(layerItems(slideOf(), none).map((item) => item.key), [BACKGROUND_ROW]);
  });

  it('lists what lies beneath the others last', () => {
    const under: SlideNode = { ...words('wash'), style: { position: 'absolute' }, under: true };
    assert.deepEqual(layerItems(slideOf(words('a'), under, words('b')), none).map((item) => [item.key, item.at]), [['2', 0], ['0', 1], ['1', 2], [BACKGROUND_ROW, 3]]);
  });

  it('leaves out what is inside a closed row, and keeps an artifact card whole', () => {
    assert.deepEqual(layerItems(slide, new Set(['1'])).map((item) => item.key), ['2', '1', '0', BACKGROUND_ROW]);
    const card: SlideNode = { ...box(words('Plan')), artifact: { href: 'https://example.com/a', live: 'read' } };
    assert.deepEqual(layerItems(slideOf(card), none).map((item) => [item.key, item.open]), [['0', undefined], [BACKGROUND_ROW, undefined]]);
  });

  it('opens the rows around a selected object', () => {
    assert.deepEqual([...closedAround(new Set(['1', '1.0', '2']), [[1, 0, 3]])], ['2']);
    assert.deepEqual([...closedAround(new Set(['1']), [[1]])], ['1']);
  });

  it('keeps a row closed as its object moves or is rewritten', () => {
    const moved = reorderNode(slide, [1], 'back').slide;
    assert.deepEqual([...closedAfterEdit(slide, moved, new Set(['1']))], ['0']);
    const rewritten = slideOf(words('back'), box(words('a')), words('front'));
    assert.deepEqual([...closedAfterEdit(slide, rewritten, new Set(['1']))], ['1']);
  });
});

describe('picking layers', () => {
  // Shown as rows 1 to 5: keys 4, 3, 2, 1, 0.
  const five = slideOf(words('5'), words('4'), words('3'), words('2'), words('1'));

  it('picks from the anchor to a Shift-clicked row, then drops one Shift-clicked again', () => {
    assert.deepEqual(press(five, ['3'], '3', '1', 'range'), [['3', '2', '1'], '3']);
    assert.deepEqual(press(five, ['3', '2', '1'], '3', '2', 'range'), [['3', '1'], '3']);
    assert.deepEqual(press(five, ['3'], '3', '4', 'range'), [['3', '4'], '3']);
  });

  it('starts from the first selected row once the anchor is no longer selected', () => {
    assert.deepEqual(press(five, ['1', '3'], '0', '0', 'range'), [['3', '2', '1', '0'], '3']);
    assert.deepEqual(press(five, [], '3', '1', 'range'), [['1'], '1']);
  });

  it('adds and drops one row at a time', () => {
    assert.deepEqual(press(five, ['3'], '3', '0', 'toggle'), [['3', '0'], '0']);
    assert.deepEqual(press(five, ['4', '3', '0'], '3', '3', 'toggle'), [['4', '0'], '4']);
    assert.deepEqual(press(five, ['3'], '3', '3', 'toggle'), [[], null]);
  });

  it('carries a range on with the arrows, without dropping the row it reaches', () => {
    assert.deepEqual(press(five, ['3', '2'], '3', '1', 'extend'), [['3', '2', '1'], '3']);
    assert.deepEqual(press(five, ['3', '2'], '3', '3', 'extend'), [['3'], '3']);
    assert.deepEqual(press(five, ['3', '2', '1'], '3', '2', 'extend'), [['3', '2'], '3']);
  });

  it('keeps a range inside one parent, and leaves what is selected elsewhere', () => {
    const nested = slideOf(words('x'), box(words('a'), words('b'), words('c')), words('y'));
    assert.deepEqual(press(nested, ['2'], '2', '1.0', 'range'), [['2', '1.0'], '1.0']);
    assert.deepEqual(press(nested, ['2', '1.2'], '1.2', '1.0', 'range'), [['2', '1.2', '1.1', '1.0'], '1.2']);
    assert.deepEqual(press(nested, ['2'], '2', '1.0', 'only'), [['1.0'], '1.0']);
  });

  it('never selects a group together with something inside it', () => {
    const nested = slideOf(words('x'), box(box(words('deep')), words('b')));
    assert.deepEqual(press(nested, ['1.0.0', '0'], '0', '1', 'toggle'), [['0', '1'], '1']);
    assert.deepEqual(press(nested, ['1'], '1', '1.0.0', 'toggle'), [['1.0.0'], '1.0.0']);
  });

  it('clears the selection from the background row', () => {
    assert.deepEqual(press(five, ['3', '2'], '3', BACKGROUND_ROW, 'range'), [[], null]);
  });
});

describe('keys on the layer list', () => {
  const slide = slideOf(words('back'), box(words('a'), words('b')), words('front'));
  const step = (closed: ReadonlySet<string>, from: string, key: string): string | boolean | null | undefined => {
    const items = layerItems(slide, closed);
    const answer = layerStep(items, items.find((item) => item.key === from)!, key);
    return answer === null ? undefined : 'open' in answer ? answer.open : (answer.to?.key ?? null);
  };

  it('moves a row at a time, stopping at the ends', () => {
    assert.equal(step(none, '2', 'ArrowDown'), '1');
    assert.equal(step(none, '2', 'ArrowUp'), '2');
    assert.equal(step(none, BACKGROUND_ROW, 'ArrowDown'), BACKGROUND_ROW);
    assert.equal(step(none, '1.0', 'Home'), '2');
    assert.equal(step(none, '1.0', 'End'), BACKGROUND_ROW);
    assert.equal(step(none, '1.0', 'x'), undefined);
  });

  it('opens and closes a group, and goes in and out of it', () => {
    assert.equal(step(none, '1', 'ArrowLeft'), false);
    assert.equal(step(new Set(['1']), '1', 'ArrowRight'), true);
    assert.equal(step(none, '1', 'ArrowRight'), '1.1');
    assert.equal(step(none, '1.0', 'ArrowLeft'), '1');
    assert.equal(step(none, '2', 'ArrowLeft'), null);
    assert.equal(step(none, '2', 'ArrowRight'), null);
  });

  it('reads Command with an arrow as a move, and never with Option', () => {
    const arrow = (key: string, held: Partial<Record<'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey', boolean>>) => ({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...held });
    assert.equal(layerArrowMove(arrow('ArrowUp', { metaKey: true }), true), 'forward');
    assert.equal(layerArrowMove(arrow('ArrowUp', { metaKey: true, shiftKey: true }), true), 'front');
    assert.equal(layerArrowMove(arrow('ArrowDown', { ctrlKey: true }), false), 'backward');
    assert.equal(layerArrowMove(arrow('ArrowDown', { ctrlKey: true, shiftKey: true }), false), 'back');
    assert.equal(layerArrowMove(arrow('ArrowUp', { ctrlKey: true }), true), null);
    assert.equal(layerArrowMove(arrow('ArrowUp', { metaKey: true, altKey: true }), true), null);
    assert.equal(layerArrowMove(arrow('ArrowUp', {}), false), null);
    assert.equal(layerArrowMove(arrow('Home', { metaKey: true }), true), null);
  });
});

describe('the focused layer row', () => {
  const slide = slideOf(words('back'), words('middle'), words('front'));
  const items = layerItems(slide, none);

  it('takes Tab at the last selected row, unless the focused one is selected too', () => {
    assert.equal(layerTabStop(items, [[2], [0]], null), '0');
    assert.equal(layerTabStop(items, [[2], [0]], '2'), '2');
    assert.equal(layerTabStop(items, [[2]], '1'), '2');
    assert.equal(layerTabStop(items, [], '1'), '1');
    assert.equal(layerTabStop(items, [], 'gone'), '2');
  });

  it('follows its object through an edit, else stays in its place', () => {
    const last = { key: '1', node: slide.children[1]!, index: 1 };
    assert.equal(layerAfterEdit(layerItems(reorderNode(slide, [1], 'front').slide, none), last)?.key, '2');
    assert.equal(layerAfterEdit(layerItems(slideOf(slide.children[0]!, words('typed'), slide.children[2]!), none), last)?.key, '1');
    assert.equal(layerAfterEdit(layerItems(slideOf(words('one')), none), { key: '2', node: slide.children[2]!, index: 0 })?.key, '0');
  });
});
