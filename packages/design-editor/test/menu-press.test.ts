import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { emptyCanvas } from '@openartifactsai/design-core';
import { boardWorkedIn, lockedUnder, menuTarget, type MenuPress } from '../src/lib/menu-press.ts';
import { NO_SELECTION, selectionFrom, type ElementSelection, type Selection } from '../src/lib/selection.ts';
import { shiftBoard, shiftElement } from '../src/services/selecting.ts';
import { startWorkingBoard, workingBoard } from '../src/services/working-board.ts';
import { useDocument } from '../src/state/document.ts';
import { useView } from '../src/state/view.ts';

const el = (tid: number): ElementSelection => ({ tid, path: [tid], instance: 0 });
const inside = (board: string, ...tids: number[]): Selection => ({ kind: 'elements', board, items: tids.map(el) });
const whole = (...boards: string[]): Selection => ({ kind: 'objects', boards, notes: [] });
const across = selectionFrom({ boards: [], notes: [], elements: [{ board: 'first', items: [el(1)] }, { board: 'second', items: [el(1)] }] });

describe('the artboard worked in', () => {
  const framed = ['first', 'second'];

  it('is the first of the page until another one is worked in', () => {
    assert.equal(boardWorkedIn(NO_SELECTION, null, framed), 'first');
    assert.equal(boardWorkedIn(NO_SELECTION, 'second', framed), 'second');
    assert.equal(boardWorkedIn(NO_SELECTION, null, []), null);
  });

  it('is the first again when the last one is not on the page', () => {
    assert.equal(boardWorkedIn(NO_SELECTION, 'elsewhere', framed), 'first');
  });

  it('is a fragment only while elements in it are selected', () => {
    assert.equal(boardWorkedIn(inside('piece', 1), 'second', framed), 'piece');
    assert.equal(boardWorkedIn(whole('piece'), 'second', framed), 'second');
    assert.equal(boardWorkedIn(inside('first', 1), 'second', framed), 'second');
  });
});

describe('the locked element under a right click', () => {
  const find = (chain: string[], locked: string[], selected: string[] = []) => lockedUnder(chain, (each) => locked.includes(each), (each) => selected.includes(each));

  it('is the outermost one', () => {
    assert.equal(find(['words', 'card', 'page'], ['words', 'card']), 'card');
    assert.equal(find(['words', 'card', 'page'], []), null);
  });

  it('is not looked for around a selected element, unless that one is locked', () => {
    assert.equal(find(['words', 'card', 'page'], ['card'], ['words']), null);
    assert.equal(find(['words', 'card', 'page'], ['words', 'page'], ['card']), 'words');
    assert.equal(find(['words', 'card', 'page'], ['words', 'card'], ['words']), 'card');
  });
});

describe('what a right click on an artboard opens the menu of', () => {
  const press = (over: Partial<MenuPress>) =>
    menuTarget({ selection: NO_SELECTION, board: 'second', workedIn: 'first', locked: false, fragment: false, onSelected: () => false, lockedElement: () => null, element: () => el(1), ...over });
  const worked = { workedIn: 'second' };
  const lockedElement = () => el(7);

  it('picks an element in the artboard worked in, and takes any other whole', () => {
    assert.deepEqual(press(worked), { kind: 'element', item: el(1) });
    assert.deepEqual(press({}), { kind: 'board' });
    assert.deepEqual(press({ ...worked, element: () => null }), { kind: 'board' });
  });

  it('keeps a selection the element is part of', () => {
    assert.deepEqual(press({ ...worked, selection: inside('second', 1, 2) }), { kind: 'selection' });
    assert.deepEqual(press({ ...worked, selection: inside('second', 2) }), { kind: 'element', item: el(1) });
    // Added with Shift or a box, without working in that artboard.
    assert.deepEqual(press({ selection: inside('second', 1) }), { kind: 'board' });
  });

  it('keeps the artboards that are selected', () => {
    assert.deepEqual(press({ ...worked, selection: whole('second') }), { kind: 'selection' });
    assert.deepEqual(press({ selection: whole('first', 'second') }), { kind: 'selection' });
    assert.deepEqual(press({ ...worked, selection: whole('first', 'third') }), { kind: 'board' });
  });

  it('finds a locked element in any artboard, also in a selected one', () => {
    assert.deepEqual(press({ lockedElement }), { kind: 'element', item: el(7) });
    assert.deepEqual(press({ ...worked, lockedElement }), { kind: 'element', item: el(7) });
    assert.deepEqual(press({ selection: whole('second'), lockedElement }), { kind: 'element', item: el(7) });
    assert.deepEqual(press({ selection: inside('second', 7), lockedElement }), { kind: 'selection' });
    assert.deepEqual(press({ selection: whole('first', 'third'), lockedElement }), { kind: 'board' });
  });

  it('takes a locked artboard whole', () => {
    assert.deepEqual(press({ ...worked, locked: true, lockedElement }), { kind: 'board' });
  });

  it('takes a fragment whole until something in it is selected', () => {
    assert.deepEqual(press({ fragment: true, lockedElement }), { kind: 'board' });
    assert.deepEqual(press({ ...worked, fragment: true, selection: inside('second', 2) }), { kind: 'element', item: el(1) });
  });

  it('opens for elements of several artboards only on them', () => {
    assert.deepEqual(press({ ...worked, selection: across }), { kind: 'none' });
    assert.deepEqual(press({ selection: across, onSelected: () => true }), { kind: 'selection' });
    const withBoard = selectionFrom({ boards: ['second'], notes: [], elements: [{ board: 'first', items: [el(1)] }, { board: 'third', items: [el(1)] }] });
    assert.deepEqual(press({ selection: withBoard }), { kind: 'selection' });
    assert.deepEqual(press({ board: 'fourth', selection: withBoard, lockedElement }), { kind: 'none' });
  });
});

describe('working in an artboard', () => {
  const board = { x: 0, y: 0, w: 100, h: 100 };
  const canvas = { ...emptyCanvas(), order: ['first', 'piece', 'second'], boards: { first: board, piece: { ...board, frameless: true as const }, second: board } };
  const select = (selection: Selection) => useView.getState().select(selection);

  startWorkingBoard();
  beforeEach(() => {
    useDocument.setState({ canvas });
    useView.setState({ page: null, selection: NO_SELECTION, workedIn: null });
  });

  it('starts with elements picked in it and lasts when nothing is selected', () => {
    assert.equal(workingBoard(), 'first');
    select(inside('second', 1));
    select(NO_SELECTION);
    assert.equal(workingBoard(), 'second');
  });

  it('is not changed by selecting an artboard whole, or by Shift', () => {
    select(whole('second'));
    assert.equal(workingBoard(), 'first');
    select(NO_SELECTION);
    shiftElement('second', el(1));
    assert.equal(useView.getState().selection.kind, 'elements');
    assert.equal(workingBoard(), 'first');
    shiftBoard('second');
    assert.equal(workingBoard(), 'first');
  });

  it('goes on in the last one with a frame after a fragment', () => {
    select(inside('second', 1));
    select(inside('piece', 1));
    assert.equal(workingBoard(), 'piece');
    select(NO_SELECTION);
    assert.equal(workingBoard(), 'second');
  });

  it('starts over when the page turns or the artboard is deleted, also after undo', () => {
    useView.getState().workIn('second');
    useView.getState().setPage('two');
    useView.getState().setPage(null);
    assert.equal(workingBoard(), 'first');
    useView.getState().workIn('second');
    const { second: _, ...boards } = canvas.boards;
    useDocument.setState({ canvas: { ...canvas, order: ['first', 'piece'], boards } });
    useDocument.setState({ canvas });
    assert.equal(workingBoard(), 'first');
  });
});
