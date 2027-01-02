/**
 * Dragging a resize handle or an arrow's end, or drawing an arrow: what the
 * keys, the view and the board do to a drag whose pointer rests.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { FIRST_PAGE_ID, withPageContent, type ArrowElement, type BoardElement, type Box, type LinkElement, type NoteElement, type ShapeElement, type StickerElement, type TextElement, type TimerElement } from '@openartifactsai/whiteboard-core';
import { arrowEndGesture, arrowLegGesture, fingerHandles, resizeGesture, resizeHandlesFor, turnGesture } from '../src/selection/transform.ts';
import { setBoardSnapshot, tellRemoteChange, useBoard } from '../src/state/board.ts';
import { useCamera } from '../src/state/camera.ts';
import { useSelection } from '../src/state/selection.ts';
import { useInteraction } from '../src/selection/store.ts';
import { arrowDrawGesture } from '../src/tools/arrow.ts';
import type { PointerSample } from '../src/tools/gesture.ts';

interface Keys {
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
}

const NO_KEYS = { shiftKey: false, altKey: false, metaKey: false, ctrlKey: false };

function shape(id: string, x: number, y: number, extra: Partial<ShapeElement> = {}): ShapeElement {
  return { type: 'shape', id, kind: 'rect', color: 'white', text: '', x, y, w: 200, h: 100, ...extra };
}

const timer: TimerElement = { type: 'timer', id: 'm', x: 300, y: 0, durationMs: 300000, endsAt: null, remainingMs: 300000 };

/** The pointer at a point of the board (the view starts at 1:1, so the same on screen). */
function at(x: number, y: number, keys: Keys = {}, pointerType = 'mouse'): PointerSample {
  return { event: { pointerType, button: 0, ...NO_KEYS, ...keys } as PointerEvent, screen: { x, y }, board: { x, y }, target: null, node: null };
}

function load(elements: BoardElement[], selected: string[]): void {
  setBoardSnapshot({ title: 'Board', content: { elements } }, { status: 'ready', pending: 0 });
  useSelection.getState().clear();
  useSelection.getState().select(selected);
}

function boxOf(id: string): Box {
  const element = useBoard.getState().byId.get(id);
  assert.ok(element && 'w' in element && 'h' in element, `${id} has a box`);
  const [x, y, w, h] = [element.x, element.y, element.w ?? 0, element.h ?? 0].map((side) => Math.round(side * 1e6) / 1e6) as [number, number, number, number];
  return { x, y, w, h };
}

/** A key goes down or up while the pointer rests. */
function press(type: 'keydown' | 'keyup', key: string, held: Keys, repeat = false): void {
  window.dispatchEvent(Object.assign(new Event(type), { key, repeat, ...NO_KEYS, ...held }));
}

/** Removes a listener as a browser does: up to Node 24, `EventTarget` does not take `true` for `{ capture: true }` here. */
class WindowEvents extends EventTarget {
  override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: EventListenerOptions | boolean): void {
    super.removeEventListener(type, listener, typeof options === 'boolean' ? { capture: options } : options);
  }
}

const hadWindow = 'window' in globalThis;

beforeEach(() => {
  if (!hadWindow) Object.assign(globalThis, { window: new WindowEvents() });
  useCamera.setState({ camera: { x: 0, y: 0, zoom: 1 }, width: 2000, height: 1500 });
});

afterEach(() => {
  useSelection.getState().clear();
  useInteraction.getState().reset();
  if (!hadWindow) Reflect.deleteProperty(globalThis, 'window');
});

describe('a resize whose pointer rests', () => {
  it('takes the keys as they go down and up', () => {
    load([shape('s', 100, 100)], ['s']);
    const drag = resizeGesture(at(300, 200), 'se');
    assert.ok(drag);
    press('keydown', 'Alt', { altKey: true });
    assert.deepEqual(boxOf('s'), { x: 100, y: 100, w: 200, h: 100 }, 'nothing before the pointer moves');
    drag.move?.(at(320, 210));
    assert.deepEqual(boxOf('s'), { x: 100, y: 100, w: 220, h: 110 });
    press('keydown', 'Alt', { altKey: true });
    assert.deepEqual(boxOf('s'), { x: 80, y: 90, w: 240, h: 120 }, 'from the middle');
    press('keyup', 'Alt', {});
    assert.deepEqual(boxOf('s'), { x: 100, y: 100, w: 220, h: 110 });
    press('keydown', 'Alt', { altKey: true }, true);
    press('keydown', 'a', { altKey: true });
    assert.deepEqual(boxOf('s'), { x: 100, y: 100, w: 220, h: 110 }, 'a repeat and other keys change nothing');
    drag.up?.(at(320, 210));
    press('keydown', 'Alt', { altKey: true });
    assert.deepEqual(boxOf('s'), { x: 100, y: 100, w: 220, h: 110 }, 'nor does a key after the drag');
  });

  it('follows the view as it moves under the pointer', () => {
    load([shape('s', 100, 100)], ['s']);
    const drag = resizeGesture(at(300, 200), 'se');
    drag?.move?.(at(320, 210));
    useCamera.getState().setCamera({ x: 50, y: 20, zoom: 1 });
    assert.deepEqual(boxOf('s'), { x: 100, y: 100, w: 270, h: 130 });
    drag?.cancel?.();
    assert.deepEqual(boxOf('s'), { x: 100, y: 100, w: 200, h: 100 });
    useCamera.getState().setCamera({ x: 90, y: 90, zoom: 1 });
    assert.deepEqual(boxOf('s'), { x: 100, y: 100, w: 200, h: 100 }, 'the drag is over');
  });

  it('keeps the ratio of a shape that is locked to it, and frees it with the command key', () => {
    load([shape('s', 100, 100, { keepRatio: true })], ['s']);
    const drag = resizeGesture(at(300, 200), 'se');
    drag?.move?.(at(400, 200));
    assert.deepEqual(boxOf('s'), { x: 100, y: 100, w: 300, h: 150 });
    press('keydown', 'Meta', { metaKey: true });
    assert.deepEqual(boxOf('s'), { x: 100, y: 100, w: 300, h: 100 });
    drag?.up?.(at(400, 200));
  });

  it('scales a note and a shape together with Shift, from the side dragged', () => {
    const note: NoteElement = { type: 'note', id: 'n', x: 0, y: 0, w: 200, h: 200, tilt: 0, color: 'yellow', text: '' };
    load([note, shape('r', 300, 0)], ['n', 'r']);
    const drag = resizeGesture(at(500, 100), 'e');
    drag?.move?.(at(750, 100, { shiftKey: true, metaKey: true }));
    assert.deepEqual(boxOf('n'), { x: 0, y: -50, w: 300, h: 300 });
    assert.deepEqual(boxOf('r'), { x: 450, y: -50, w: 300, h: 150 });
    drag?.up?.(at(750, 100));
  });

  it('leaves the locked items of a selection as they are', () => {
    load([shape('a', 0, 0), shape('b', 300, 0, { locked: true })], ['a', 'b']);
    const drag = resizeGesture(at(500, 100), 'se');
    drag?.move?.(at(750, 150, { metaKey: true }));
    assert.deepEqual(boxOf('b'), { x: 300, y: 0, w: 200, h: 100 });
    assert.deepEqual(boxOf('a'), { x: 0, y: 0, w: 300, h: 150 });
    drag?.up?.(at(750, 150));
    load([shape('b', 300, 0, { locked: true })], ['b']);
    assert.equal(resizeGesture(at(500, 100), 'se'), null);
  });

  it('moves an item that cannot be sized along with the ones it scales', () => {
    const height = 132;
    load([shape('a', 0, 0, { h: height }), timer], ['a', 'm']);
    const drag = resizeGesture(at(540, height), 'se');
    drag?.move?.(at(810, height * 1.5, { metaKey: true }));
    assert.deepEqual(boxOf('a'), { x: 0, y: 0, w: 300, h: 198 });
    assert.deepEqual(useBoard.getState().byId.get('m'), { ...timer, x: 450 });
    drag?.cancel?.();
    assert.deepEqual(boxOf('a'), { x: 0, y: 0, w: 200, h: height });
    assert.deepEqual(useBoard.getState().byId.get('m'), timer);
  });

  it('snaps to the guides near where the side is pulled to, not where it started', () => {
    load([shape('s', 0, 0), shape('far', 703, 300)], ['s']);
    const drag = resizeGesture(at(200, 50), 'e');
    drag?.move?.(at(700, 50));
    assert.equal(boxOf('s').w, 703);
    assert.ok(useInteraction.getState().guides.length > 0);
    drag?.move?.(at(700, 50, { metaKey: true }));
    assert.equal(boxOf('s').w, 700, 'free of the guides with the command key');
    assert.equal(useInteraction.getState().guides.length, 0);
    drag?.up?.(at(700, 50));
  });
});

describe('pressing a handle without dragging it', () => {
  const still = { x: 100, y: 100, w: 200, h: 100 };

  it('changes nothing until the pointer has gone 4 pixels, then follows it anywhere', () => {
    load([shape('s', 100, 100), shape('near', 104, 300)], ['s']);
    const drag = resizeGesture(at(300, 200), 'se');
    drag?.move?.(at(302, 202));
    assert.deepEqual(boxOf('s'), still);
    drag?.move?.(at(304, 200, { metaKey: true }));
    assert.deepEqual(boxOf('s'), { ...still, w: 204 });
    drag?.move?.(at(301, 200, { metaKey: true }));
    assert.deepEqual(boxOf('s'), { ...still, w: 201 });
    drag?.up?.(at(301, 200));
  });

  it('measures on the screen, and gives a stylus on a touch screen 6 pixels', () => {
    useCamera.setState({ camera: { x: 0, y: 0, zoom: 2 } });
    load([shape('s', 100, 100)], ['s']);
    const drag = resizeGesture(at(300, 200), 'se');
    drag?.move?.(at(301, 200, { metaKey: true }));
    assert.deepEqual(boxOf('s'), still);
    drag?.move?.(at(302, 200, { metaKey: true }));
    assert.deepEqual(boxOf('s'), { ...still, w: 202 });
    drag?.cancel?.();
    const pen = resizeGesture(at(300, 200, {}, 'pen'), 'se');
    pen?.move?.(at(302.5, 200, { metaKey: true }, 'pen'));
    assert.deepEqual(boxOf('s'), still);
    pen?.move?.(at(303, 200, { metaKey: true }, 'pen'));
    assert.deepEqual(boxOf('s'), { ...still, w: 203 });
    pen?.cancel?.();
  });

  it('leaves the keys, the view and Escape nothing to change', () => {
    load([shape('s', 100, 100)], ['s']);
    const before = useBoard.getState().board.content;
    const drag = resizeGesture(at(300, 200), 'se');
    drag?.move?.(at(302, 200));
    press('keydown', 'Alt', { altKey: true });
    useCamera.getState().setCamera({ x: 50, y: 20, zoom: 1 });
    drag?.cancel?.();
    assert.equal(useBoard.getState().board.content, before);
  });

  it('turns nothing either', () => {
    load([shape('s', 100, 100, { turn: 20 })], ['s']);
    const before = useBoard.getState().board.content;
    const press = turnGesture(at(310, 90));
    press?.move?.(at(312, 92));
    press?.cancel?.();
    assert.equal(useBoard.getState().board.content, before);
    const drag = turnGesture(at(310, 90));
    drag?.move?.(at(330, 130));
    assert.notEqual(useBoard.getState().board.content, before);
    drag?.cancel?.();
    assert.deepEqual(useBoard.getState().board.content, before);
  });
});

describe('the handles of a selection', () => {
  const sticker = { type: 'sticker', id: 'k', x: 0, y: 0, w: 80, h: 80, glyph: '\u2b50' } as StickerElement;
  const picture = { type: 'image', id: 'i', x: 0, y: 0, w: 100, h: 80, src: 'data:image/png;base64,' } as BoardElement;
  const stroke = { type: 'stroke', id: 'd', x: 0, y: 0, w: 60, h: 40, points: [0, 0, 60, 40], width: 4, color: 'ink' } as BoardElement;
  const text: TextElement = { type: 'text', id: 't', x: 0, y: 0, text: 'hi', color: 'ink', size: 20 };
  const card: LinkElement = { type: 'link', id: 'l', x: 0, y: 0, href: 'open-artifacts://artifact/plan' };
  const liveCard: LinkElement = { ...card, id: 'v', preview: { w: 400, h: 300, editable: false } };
  const line: ArrowElement = { type: 'arrow', id: 'a', from: [0, 0], to: [300, 0], head: 'end', dash: false, color: 'ink' };
  const corners = ['nw', 'ne', 'se', 'sw'];

  it('has only corners with a picture or a turned item among several', () => {
    assert.deepEqual(resizeHandlesFor([shape('a', 0, 0), picture]), corners);
    assert.deepEqual(resizeHandlesFor([shape('a', 0, 0), shape('b', 300, 0, { turn: 30 })]), corners);
    assert.equal(resizeHandlesFor([shape('b', 300, 0, { turn: 30 })]).length, 8, 'a turned shape alone has them all');
  });

  it('has the sides when only some of several are stickers, and for a drawing', () => {
    assert.deepEqual(resizeHandlesFor([sticker, { ...sticker, id: 'k2' }]), corners);
    assert.equal(resizeHandlesFor([sticker, shape('a', 0, 0)]).length, 8);
    assert.equal(resizeHandlesFor([stroke]).length, 8);
    assert.equal(resizeHandlesFor([text, shape('a', 0, 0)]).length, 8);
  });

  it('has none when nothing in it can be sized', () => {
    for (const element of [timer, card, line, shape('a', 0, 0, { locked: true })]) assert.deepEqual(resizeHandlesFor([element]), [], element.id);
    assert.deepEqual(resizeHandlesFor([timer, card]), []);
    assert.deepEqual(resizeHandlesFor([shape('a', 0, 0, { locked: true }), timer]), []);
  });

  it('counts a text only when it is alone', () => {
    assert.deepEqual(resizeHandlesFor([text]), ['w', 'e']);
    for (const other of [{ ...text, id: 't2' }, line, timer]) assert.deepEqual(resizeHandlesFor([text, other]), [], other.id);
  });

  it('goes by what can be sized when a timer or a card is among them', () => {
    assert.equal(resizeHandlesFor([shape('a', 0, 0), timer, card]).length, 8);
    assert.equal(resizeHandlesFor([liveCard]).length, 8, 'a card that shows its artifact');
    assert.equal(resizeHandlesFor([liveCard, timer]).length, 8);
    assert.deepEqual(resizeHandlesFor([sticker, timer]), corners);
    assert.deepEqual(resizeHandlesFor([shape('a', 0, 0, { kind: 'ellipse', w: 100 }), timer]), corners);
  });

  it('has one for a finger when the box is small on screen', () => {
    const all = resizeHandlesFor([shape('a', 0, 0)]);
    const box = (w: number, h: number, turn = 0) => ({ box: { x: 0, y: 0, w, h }, turn });
    assert.deepEqual(fingerHandles(all, box(79, 200), 1), ['se']);
    assert.deepEqual(fingerHandles(all, box(200, 79), 1), ['se']);
    assert.deepEqual(fingerHandles(all, box(80, 80), 1), all);
    assert.deepEqual(fingerHandles(corners as typeof all, box(159, 200), 0.5), ['se']);
    assert.deepEqual(fingerHandles(all, box(160, 200), 0.5), all);
    assert.deepEqual(fingerHandles(all, box(200, 60, 45), 1), all, 'a turned box by the room it takes');
    assert.deepEqual(fingerHandles(all, box(200, 60, 90), 1), ['se']);
    assert.deepEqual(fingerHandles(['w', 'e'], box(79, 20), 1), ['e']);
    assert.deepEqual(fingerHandles(['w', 'e'], box(80, 20), 1), ['w', 'e'], 'words by their width alone');
    assert.deepEqual(fingerHandles([], box(20, 20), 1), []);
  });
});

/** Someone else's edit arrives. */
function remote(edit: (elements: readonly BoardElement[]) => BoardElement[]): void {
  const { board, whole } = useBoard.getState();
  setBoardSnapshot({ ...whole, content: withPageContent(whole.content, FIRST_PAGE_ID, board.content, { ...board.content, elements: edit(board.content.elements) }) });
  useSelection.getState().prune((id) => useBoard.getState().byId.has(id));
  tellRemoteChange(useBoard.getState().board, board);
}

const without = (id: string) => (elements: readonly BoardElement[]) => elements.filter((element) => element.id !== id);
const putAt = (id: string, x: number, y: number) => (elements: readonly BoardElement[]) => elements.map((element) => (element.id === id ? shape(id, x, y) : element));

describe('dragging the end of an arrow', () => {
  const loose: ArrowElement = { type: 'arrow', id: 'a', from: [0, 0], to: [300, 0], head: 'end', dash: false, color: 'ink' };

  function arrow(): ArrowElement {
    const element = useBoard.getState().byId.get('a');
    assert.ok(element?.type === 'arrow');
    return element;
  }

  it('leaves the arrow alone until the pointer has gone far enough', () => {
    load([loose], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    drag?.move?.(at(303, 0));
    assert.equal(arrow(), loose);
    assert.equal(useInteraction.getState().transform, null, 'nothing hides for a press that only shakes');
    drag?.up?.(at(303, 0));
    assert.equal(arrow(), loose);
    const finger = arrowEndGesture(at(300, 0, {}, 'touch'), 'a', 'to');
    finger?.move?.(at(312, 0, {}, 'touch'));
    assert.equal(arrow(), loose);
    finger?.move?.(at(320, 0, {}, 'touch'));
    assert.deepEqual(arrow().to, [320, 0]);
    finger?.cancel?.();
    assert.deepEqual(arrow().to, [300, 0]);
  });

  it('lets go of an item that someone else deletes while the end rests on it', () => {
    load([loose, shape('s', 400, 200)], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    drag?.move?.(at(500, 250));
    assert.equal(arrow().to, 's');
    remote(without('s'));
    assert.deepEqual(arrow().to, [500, 250], 'the arrow stays, its end free');
    assert.equal(useInteraction.getState().connect, null);
    assert.deepEqual(useSelection.getState().ids, ['a'], 'and stays selected, so its handle keeps the drag');
    drag?.up?.(at(500, 250));
    remote(() => []);
    assert.equal(useBoard.getState().byId.size, 0, 'an arrow deleted after the drag stays deleted');
  });

  it('keeps an arrow whose dragged end began on the item that someone else deletes', () => {
    const attached: ArrowElement = { ...loose, to: 's', toSide: 'left' };
    load([attached, shape('s', 400, 200)], ['a']);
    const drag = arrowEndGesture(at(400, 250), 'a', 'to');
    drag?.move?.(at(500, 250));
    assert.equal(arrow().to, 's');
    remote(without('s'));
    assert.deepEqual(arrow().to, [500, 250]);
    drag?.cancel?.();
    assert.deepEqual(arrow().to, [500, 250], 'canceling has no item to go back to');
    assert.equal('toSide' in arrow(), false);
  });

  it('cancels to a free end when the item it began on goes while the end is elsewhere', () => {
    load([{ ...loose, to: 's' }, shape('s', 400, 200)], ['a']);
    const drag = arrowEndGesture(at(400, 250), 'a', 'to');
    drag?.move?.(at(100, 700));
    assert.deepEqual(arrow().to, [100, 700]);
    remote(without('s'));
    drag?.cancel?.();
    assert.deepEqual(arrow().to, [100, 700]);
  });

  it('lets go of an item that someone else moves away', () => {
    load([loose, shape('s', 400, 200)], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    drag?.move?.(at(500, 250));
    remote(putAt('s', 900, 900));
    assert.deepEqual(arrow().to, [500, 250]);
    drag?.up?.(at(500, 250));
  });

  it('does not bring back an arrow that someone else deletes', () => {
    load([loose, shape('s', 400, 200)], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    drag?.move?.(at(500, 250));
    remote(without('a'));
    drag?.move?.(at(520, 260));
    drag?.cancel?.();
    assert.equal(useBoard.getState().byId.has('a'), false);
  });

  it('keeps the end under the pointer as the view moves', () => {
    load([loose], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    drag?.move?.(at(340, 40));
    useCamera.getState().setCamera({ x: 100, y: 0, zoom: 1 });
    assert.deepEqual(arrow().to, [440, 40]);
    drag?.up?.(at(340, 40));
  });

  it('takes hold of an item that someone else puts under a free end', () => {
    load([loose, shape('s', 900, 900)], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    drag?.move?.(at(500, 250));
    const free = arrow();
    remote((elements) => [...elements, shape('far', 1500, 1200)]);
    assert.equal(arrow(), free, 'a change elsewhere writes nothing');
    remote(putAt('s', 400, 200));
    assert.equal(arrow().to, 's');
    assert.equal(useInteraction.getState().connect?.id, 's');
    drag?.up?.(at(500, 250));
  });

  it('leaves an arrow deleted when it goes with the item at its other end', () => {
    load([{ ...loose, from: 's' }, shape('s', 0, 200)], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    drag?.move?.(at(700, 600));
    remote(() => []);
    drag?.move?.(at(720, 620));
    drag?.up?.(at(720, 620));
    assert.equal(useBoard.getState().byId.size, 0);
  });

  it('lines up with the other end when it is nearly level with or plumb to it', () => {
    load([loose], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    const to = (x: number, y: number, keys?: Keys) => {
      drag?.move?.(at(x, y, keys));
      return arrow().to;
    };
    assert.deepEqual(to(400, 8), [400, 0]);
    assert.deepEqual(to(400, 9), [400, 9]);
    assert.deepEqual(to(-7, 300), [0, 300]);
    assert.deepEqual(to(400, 5, { metaKey: true }), [400, 5], 'not with the command key');
    assert.deepEqual(to(400, 5, { ctrlKey: true }), [400, 5]);
    assert.deepEqual(to(400, 5), [400, 0]);
    useCamera.getState().setCamera({ x: 0, y: 0, zoom: 2 });
    assert.deepEqual(to(400, 5), [400, 5], 'by the distance on screen');
    drag?.cancel?.();
  });

  it('lines up with the side the other end is on, or the middle of its item', () => {
    load([{ ...loose, from: 's', fromSide: 'right' }, shape('s', 0, 0)], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    drag?.move?.(at(500, 56));
    assert.deepEqual(arrow().to, [500, 50]);
    remote(putAt('s', 0, 100));
    assert.deepEqual(arrow().to, [500, 56], 'where the item is now');
    drag?.move?.(at(500, 156));
    assert.deepEqual(arrow().to, [500, 150]);
    drag?.up?.(at(500, 156));

    load([{ ...loose, from: [400, 60], to: 's' }, shape('s', 0, 0)], ['a']);
    const start = arrowEndGesture(at(400, 60), 'a', 'from');
    start?.move?.(at(106, 400));
    assert.deepEqual(arrow().from, [100, 400]);
    start?.up?.(at(106, 400));
  });

  it('lines up with the middle of a screen when the other end is on one of its parts', () => {
    load([{ ...loose, from: 's', fromSide: 'Email' }, shape('s', 0, 0)], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    drag?.move?.(at(500, 56));
    assert.deepEqual(arrow().to, [500, 50]);
    assert.equal(arrow().fromSide, 'Email');
    drag?.up?.(at(500, 56));
  });

  it('goes by the arrow as someone else leaves it', () => {
    load([loose], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    drag?.move?.(at(400, 60));
    remote((elements) => elements.map((element) => (element.type === 'arrow' ? { ...element, from: [0, 100], dash: true } : element)));
    drag?.move?.(at(400, 105));
    assert.deepEqual([arrow().from, arrow().to, arrow().dash], [[0, 100], [400, 100], true]);
    drag?.up?.(at(400, 105));
  });

  it('does not bring back a deleted arrow when the item its end was on goes later', () => {
    load([loose, shape('s', 400, 200)], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    drag?.move?.(at(500, 250));
    remote(without('a'));
    assert.equal(useInteraction.getState().connect, null);
    remote(without('s'));
    drag?.up?.(at(500, 250));
    assert.equal(useBoard.getState().byId.size, 0);
  });

  it('keeps to the item under the pointer rather than the line', () => {
    load([loose, shape('s', 400, -44)], ['a']);
    const drag = arrowEndGesture(at(300, 0), 'a', 'to');
    drag?.move?.(at(500, 5));
    assert.equal(arrow().to, 's');
    drag?.up?.(at(500, 5));
  });

  it('says a bend is under way only once it is', () => {
    load([loose], ['a']);
    const bend = arrowLegGesture(at(150, 0), 'a', 0, []);
    bend?.move?.(at(152, 2));
    assert.equal(useInteraction.getState().transform, null);
    bend?.move?.(at(150, 40));
    assert.equal(useInteraction.getState().transform, 'arrow');
    bend?.cancel?.();
  });
});

describe('drawing an arrow', () => {
  /** Draws from the right side of `s` (its middle at 200, 50), as from its dot. */
  const draw = (onClick?: () => void) => arrowDrawGesture(at(210, 50), { end: 's', side: 'right' }, { byTool: false, color: 'ink', ...(onClick ? { onClick } : {}) });
  const drawn = (): ArrowElement | undefined => {
    const added = [...useBoard.getState().byId.values()].filter((element) => element.type === 'arrow');
    assert.ok(added.length < 2);
    return added[0];
  };

  it('aims the end again when what is under it changes', () => {
    load([shape('s', 0, 0), shape('t', 500, 200)], []);
    const drag = draw();
    drag.move?.(at(600, 250));
    assert.equal(useInteraction.getState().connect?.id, 't');
    remote(putAt('t', 1200, 900));
    assert.equal(useInteraction.getState().connect, null);
    assert.deepEqual(useInteraction.getState().arrowDraft?.to, { x: 600, y: 250 });
    remote(putAt('t', 500, 200));
    assert.equal(useInteraction.getState().connect?.id, 't');
    remote(without('t'));
    drag.up?.(at(600, 250));
    assert.equal(drawn()?.from, 's');
    assert.deepEqual(drawn()?.to, [600, 250]);
  });

  it('lines the end up with the start, on a 45 degree line with Shift, and freely with the command key', () => {
    load([shape('s', 0, 0)], []);
    const drag = draw();
    const to = (x: number, y: number, keys?: Keys) => {
      drag.move?.(at(x, y, keys));
      return useInteraction.getState().arrowDraft?.to;
    };
    assert.deepEqual(to(600, 56), { x: 600, y: 50 });
    assert.deepEqual(to(600, 56, { metaKey: true }), { x: 600, y: 56 });
    assert.deepEqual(to(600, 56, { ctrlKey: true }), { x: 600, y: 56 });
    const slanted = to(600, 400, { shiftKey: true });
    assert.ok(slanted && slanted.x > 500 && Math.abs(slanted.x - 200 - (slanted.y - 50)) < 1e-9, JSON.stringify(slanted));
    drag.cancel?.();
    assert.equal(drawn(), undefined);
  });

  it('keeps the end under the pointer as the view moves', () => {
    load([shape('s', 0, 0)], []);
    const drag = draw();
    drag.move?.(at(600, 250));
    useCamera.getState().setCamera({ x: 100, y: 0, zoom: 1 });
    assert.deepEqual(useInteraction.getState().arrowDraft?.to, { x: 700, y: 250 });
    drag.up?.(at(600, 250));
    assert.deepEqual(drawn()?.to, [700, 250]);
  });

  it('starts where it was pressed once the item it started on is gone', () => {
    load([shape('s', 0, 0)], []);
    const drag = draw();
    drag.move?.(at(600, 250));
    assert.deepEqual(useInteraction.getState().arrowDraft?.from, { x: 200, y: 50 });
    remote(without('s'));
    assert.deepEqual(useInteraction.getState().arrowDraft?.from, { x: 210, y: 50 });
    drag.up?.(at(600, 250));
    assert.deepEqual(drawn()?.from, [210, 50]);
    assert.equal(drawn()?.fromSide, undefined);
  });

  it('stays a click however the board changes before the pointer moves', () => {
    load([shape('s', 0, 0)], []);
    let clicks = 0;
    const drag = draw(() => (clicks += 1));
    drag.move?.(at(212, 50));
    useCamera.getState().setCamera({ x: 300, y: 0, zoom: 1 });
    remote((elements) => [...elements, shape('t', 500, 0)]);
    assert.equal(useInteraction.getState().connect, null);
    drag.up?.(at(212, 50));
    assert.equal(clicks, 1);
    assert.equal(drawn(), undefined);
  });

  it('is over once released or canceled', () => {
    for (const end of ['up', 'cancel'] as const) {
      load([shape('s', 0, 0), shape('t', 500, 200)], []);
      const drag = draw();
      drag.move?.(at(600, 250));
      drag[end]?.(at(600, 250));
      remote(putAt('t', 520, 200));
      useCamera.getState().setCamera({ x: 10, y: 10, zoom: 1 });
      assert.equal(useInteraction.getState().arrowDraft, null, end);
      assert.equal(useInteraction.getState().connect, null, end);
      useCamera.getState().setCamera({ x: 0, y: 0, zoom: 1 });
    }
  });
});
