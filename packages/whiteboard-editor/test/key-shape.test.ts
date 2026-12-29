/**
 * Changing the selection's shape from the keyboard (⌘/Ctrl arrows resize,
 * ⌥/Alt arrows move an elbow arrow's legs) and the key hints said for the
 * item the keyboard is on.
 */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { arrowGeometry, layoutBoxResolver, tableColumnIds, type ArrowElement, type Board, type BoardElement, type ShapeElement, type TableElement } from '@openartifactsai/whiteboard-core';
import { convertElementKind } from '../src/selection/kind-change.ts';
import { onAnnouncement } from '../src/services/announce.ts';
import { itemHintKeys, itemHintWords } from '../src/services/item-hints.ts';
import { itemKeyAction } from '../src/services/keyboard.ts';
import {
  ARROW_CANT_BEND_MESSAGE,
  SIZE_UNCHANGED_MESSAGE,
  keyBentArrow,
  moveArrowLegByKeys,
  resizeKeyStep,
  resizeSelectionByKeys,
  resizedMessage,
  routeKeyWay,
} from '../src/selection/key-shape.ts';
import { setRatioLock } from '../src/services/size-fields.ts';
import { setBoardSnapshot, useBoard } from '../src/state/board.ts';
import { noteHintUsed, useUsedHints } from '../src/state/item-hints.ts';
import { useSelection } from '../src/state/selection.ts';
import { useTool } from '../src/state/tool.ts';

const key = (name: string, extra: Partial<{ shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }> = {}) => ({ key: name, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...extra });

function shape(id: string, x: number, y: number, extra: Partial<ShapeElement> = {}): ShapeElement {
  return { type: 'shape', id, kind: 'rect', color: 'white', text: '', x, y, w: 100, h: 60, ...extra };
}

function load(elements: BoardElement[], selected: string[]): void {
  const board: Board = { title: 'Board', content: { elements } };
  setBoardSnapshot(board, { status: 'ready', pending: 0 });
  useSelection.getState().clear();
  useSelection.getState().select(selected);
}

function element(id: string): BoardElement | undefined {
  return useBoard.getState().byId.get(id);
}

function said(run: () => void): string[] {
  const heard: string[] = [];
  const stop = onAnnouncement((message) => heard.push(message));
  try {
    run();
  } finally {
    stop();
  }
  return heard;
}

afterEach(() => {
  useSelection.getState().clear();
  useTool.getState().pick({ tool: 'select' });
  useUsedHints.setState({ edit: false, leave: false, turn: false, resize: false, menu: false });
});

describe('reading the shape keys', () => {
  it('reads ⌘/Ctrl arrows as a resize, ten with Shift', () => {
    assert.deepEqual(resizeKeyStep(key('ArrowRight', { metaKey: true })), { dw: 1, dh: 0 });
    assert.deepEqual(resizeKeyStep(key('ArrowUp', { ctrlKey: true, shiftKey: true })), { dw: 0, dh: -10 });
    assert.equal(resizeKeyStep(key('ArrowRight', { metaKey: true, altKey: true })), undefined);
    assert.equal(resizeKeyStep(key('ArrowRight')), undefined);
  });

  it('reads ⌥/Alt arrows as a way to move a leg', () => {
    assert.deepEqual(routeKeyWay(key('ArrowDown', { altKey: true })), [0, 1]);
    assert.equal(routeKeyWay(key('ArrowDown', { altKey: true, metaKey: true })), undefined);
    assert.equal(routeKeyWay(key('ArrowDown')), undefined);
  });
});

describe('resizing with the keys', () => {
  it('grows a shape from its right edge and says its new size', () => {
    load([shape('s', 0, 0)], ['s']);
    const heard = said(() => assert.equal(resizeSelectionByKeys(10, 0), true));
    const resized = element('s');
    assert.ok(resized?.type === 'shape' && Math.abs(resized.w - 110) < 1e-6, String(resized?.type === 'shape' && resized.w));
    assert.deepEqual(heard, [resizedMessage(110, 60)]);
    assert.equal(resizedMessage(110, 60), 'Resized to 110 by 60');
  });

  it('grows a table by at least a unit per column or row', () => {
    const table: TableElement = {
      type: 'table',
      id: 't',
      x: 0,
      y: 0,
      head: true,
      color: 'white',
      cols: { a: { at: 0, w: 120 }, b: { at: 1, w: 120 }, c: { at: 2, w: 120 } },
      rows: { r: { at: 0 }, s: { at: 1 }, t: { at: 2 } },
      rowH: 75,
    };
    load([table], ['t']);
    const before = tableColumnIds(table).length;
    resizeSelectionByKeys(1, 0);
    const after = element('t');
    const widths = after?.type === 'table' ? Object.values(after.cols).map((column) => column.w ?? 0) : [];
    assert.equal(before, 3);
    assert.equal(widths.reduce((sum, w) => sum + w, 0) >= 363, true, String(widths));
    assert.ok(after?.type === 'table');
    assert.equal(after.rowH, 75);
    assert.equal(resizeSelectionByKeys(0, 1), true);
    const taller = element('t');
    assert.ok(taller?.type === 'table');
    assert.equal(taller.rowH, 76);
    assert.deepEqual(taller.cols, after.cols);
  });

  it('changes both sides of a shape locked to its ratio, whichever is set', () => {
    const sized = (dw: number, dh: number, extra: Partial<ShapeElement>): number[] => {
      load([shape('s', 0, 0, { w: 200, h: 100, ...extra })], ['s']);
      assert.equal(resizeSelectionByKeys(dw, dh), true);
      const after = element('s');
      assert.ok(after?.type === 'shape');
      return [after.x, after.y, after.w, after.h].map(Math.round);
    };
    assert.deepEqual(sized(100, 0, { keepRatio: true }), [0, 0, 300, 150]);
    assert.deepEqual(sized(-100, 0, { keepRatio: true }), [0, 0, 100, 50]);
    assert.deepEqual(sized(0, 50, { keepRatio: true }), [0, 0, 300, 150]);
    assert.deepEqual(sized(0, -50, { keepRatio: true }), [0, 0, 100, 50]);
    assert.deepEqual(sized(100, 0, {}), [0, 0, 300, 100]);
    assert.deepEqual(sized(20, 0, { kind: 'ellipse', w: 100 }), [0, 0, 120, 120], 'a circle stays round');
  });

  it('leaves an oval free when a typed size only happens to make it round', () => {
    load([shape('s', 0, 0, { kind: 'ellipse', w: 200, h: 120 })], ['s']);
    resizeSelectionByKeys(-80, 0);
    const round = element('s');
    assert.ok(round?.type === 'shape' && Math.round(round.w) === 120 && Math.round(round.h) === 120);
    assert.equal(round.keepRatio, false);
    load([shape('s', 0, 0, { kind: 'ellipse', w: 200, h: 200 })], ['s']);
    resizeSelectionByKeys(-80, 0);
    const smaller = element('s');
    assert.ok(smaller?.type === 'shape' && smaller.keepRatio === undefined, 'a circle made smaller is still one');
  });

  it('locks and frees the ratio of a shape in one step', () => {
    load([shape('s', 0, 0, { kind: 'ellipse', w: 100, h: 100 }), shape('l', 300, 0, { locked: true })], ['s']);
    const kept = (id: string): boolean | undefined => {
      const found = element(id);
      return found?.type === 'shape' ? found.keepRatio : undefined;
    };
    setRatioLock('s', true);
    assert.equal(kept('s'), undefined, 'a circle is locked already');
    setRatioLock('s', false);
    assert.equal(kept('s'), false);
    setRatioLock('s', true);
    assert.equal(kept('s'), true);
    setRatioLock('l', true);
    assert.equal(kept('l'), undefined, 'a locked item does not change');
  });

  it('goes when the shape becomes plain text, and stays with another kind of shape', () => {
    const kept: ShapeElement = { ...shape('s', 0, 0), text: 'Words', keepRatio: true };
    const box = { x: 0, y: 0, w: kept.w, h: kept.h };
    assert.equal('keepRatio' in convertElementKind(kept, 'text', box), false);
    assert.equal((convertElementKind(kept, 'ellipse', box) as ShapeElement).keepRatio, true);
  });

  it('refuses a locked selection once, and says when nothing changed', () => {
    load([shape('s', 0, 0, { locked: true })], ['s']);
    assert.deepEqual(
      said(() => resizeSelectionByKeys(1, 0, true)),
      [],
    );
    load([shape('s', 0, 0, { w: 40, h: 40 })], ['s']);
    assert.deepEqual(
      said(() => resizeSelectionByKeys(-10, 0)),
      [SIZE_UNCHANGED_MESSAGE],
    );
  });
});

describe('moving an elbow arrow’s legs with the keys', () => {
  const arrow: ArrowElement = { type: 'arrow', id: 'a', from: 'l', to: 'r', fromSide: 'right', toSide: 'left', head: 'end', dash: false, color: 'ink' };
  const zBoard = (): BoardElement[] => [shape('l', 0, 0), shape('r', 400, 200), arrow];

  it('moves the middle leg across and remembers it', () => {
    load(zBoard(), ['a']);
    const bent = keyBentArrow('ArrowRight');
    assert.ok(bent, 'a lone attached elbow arrow takes the keys');
    const heard = said(() => assert.equal(moveArrowLegByKeys(bent, [1, 0], false), true));
    assert.deepEqual(heard, ['Arrow route moved']);
    const moved = element('a');
    assert.ok(moved?.type === 'arrow' && moved.bends !== undefined);
  });

  it('bends an arrow drawn around what is in its way from the route it shows, and keeps it clear when saved', () => {
    const through: ArrowElement = { type: 'arrow', id: 'a', from: 'l', to: 'r', head: 'end', dash: false, color: 'ink' };
    const wall = shape('w', 250, -40, { w: 160, h: 140 });
    load([shape('l', 0, 0), shape('r', 600, 0), wall, through], ['a']);
    const bent = keyBentArrow('ArrowUp');
    assert.ok(bent && bent.arrow.bends !== undefined, 'the keys start from the route around the wall');
    assert.equal(moveArrowLegByKeys(bent, [0, -1], false), true);
    const saved = element('a');
    assert.ok(saved?.type === 'arrow' && saved.bends !== undefined, 'the bent route is saved');
    const line = arrowGeometry(saved, useBoard.getState().byId, layoutBoxResolver())?.elbow ?? [];
    assert.ok(line.length > 2, 'a bent route');
    const crosses = line.slice(1).some(([x, y], at) => {
      const [px, py] = line[at]!;
      return Math.max(px, x) > wall.x && Math.min(px, x) < wall.x + wall.w && Math.max(py, y) > wall.y && Math.min(py, y) < wall.y + wall.h;
    });
    assert.equal(crosses, false, 'the saved route still keeps off the wall');
  });

  it('says so when no leg can move that way', () => {
    load(zBoard(), ['a']);
    const bent = keyBentArrow('ArrowRight');
    assert.ok(bent);
    // A route with no leg running across the key's way.
    assert.deepEqual(
      said(() => moveArrowLegByKeys({ ...bent, route: [bent.route[0]!, [bent.route[0]![0], bent.route[0]![1] + 50]] }, [0, 1], false)),
      [ARROW_CANT_BEND_MESSAGE],
    );
    assert.equal(ARROW_CANT_BEND_MESSAGE, 'The arrow can’t bend further that way');
  });

  it('leaves Left and Right to turning when no end is attached', () => {
    load([{ ...arrow, from: [0, 0], to: [300, 200] }], ['a']);
    assert.equal(keyBentArrow('ArrowLeft'), undefined);
  });
});

describe('the hints said for an item', () => {
  it('names Enter to edit, then the turn and resize keys and the menu that connects it', () => {
    load([shape('s', 0, 0)], ['s']);
    assert.deepEqual(itemHintKeys(element('s')!), ['edit', 'resize', 'more']);
    noteHintUsed('edit');
    assert.deepEqual(itemHintKeys(element('s')!), ['turn', 'resize', 'more']);
    noteHintUsed('resize');
    noteHintUsed('leave');
    noteHintUsed('turn');
    assert.deepEqual(itemHintKeys(element('s')!), ['more']);
    assert.equal(itemHintWords(['more']), 'Shift+F10 opens Item actions.');
    noteHintUsed('menu');
    assert.deepEqual(itemHintKeys(element('s')!), []);
  });

  it('says how to unlock a locked item', () => {
    load([shape('s', 0, 0, { locked: true })], ['s']);
    assert.deepEqual(itemHintKeys(element('s')!), ['read', 'unlock', 'more']);
    assert.match(itemHintWords(['unlock']), /^Press Shift with (Command|Ctrl) and L to unlock\.$/);
  });

  it('names the legs of an attached elbow arrow, and the menu that moves its ends', () => {
    load([shape('l', 0, 0), shape('r', 400, 200), { type: 'arrow', id: 'a', from: 'l', to: 'r', fromSide: 'right', toSide: 'left', head: 'end', dash: false, color: 'ink' }], ['a']);
    assert.deepEqual(itemHintKeys(element('a')!), ['label', 'legs', 'more']);
  });

  it('names the tool’s Enter while one is armed', () => {
    load([shape('s', 0, 0)], ['s']);
    useTool.getState().pick({ tool: 'note' });
    assert.deepEqual(itemHintKeys(element('s')!), ['note']);
  });

  it('opens a linked picture with Enter', () => {
    const picture: BoardElement = { type: 'image', id: 'p', x: 0, y: 0, w: 100, h: 100, src: '/_blob/x', href: 'https://example.com' };
    assert.equal(itemKeyAction(picture, true, true), 'open');
    assert.equal(itemKeyAction(picture, false, true), undefined);
    load([picture], ['p']);
    assert.equal(itemHintKeys(element('p')!)[0], 'open');
  });
});
