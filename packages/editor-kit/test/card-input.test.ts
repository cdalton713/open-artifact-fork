import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { CardTakes } from '@openartifactsai/runtime';
import { watchCardInput } from '../src/card-input.ts';

const ALL: CardTakes = { keys: true, wheel: true, zoom: true, drag: true };

/** The events of the browser that Node has not, with the fields they were made with. */
class MadeEvent extends Event {
  constructor(type: string, init: EventInit & Record<string, unknown>) {
    super(type, init);
    for (const [name, value] of Object.entries(init)) if (!(name in this)) Object.defineProperty(this, name, { value });
  }
}

describe('what a live card leaves, done again on its board', () => {
  const view = new EventTarget();
  let frame: ReturnType<typeof makeFrame>;
  let top: unknown;
  let keys: string[];
  let stop: () => void;
  const makeFrame = () => {
    const seen: { type: string; at: unknown[] }[] = [];
    const told: unknown[] = [];
    const element = Object.assign(new EventTarget(), {
      seen,
      told,
      inert: false,
      box: { left: 100, top: 40, width: 400, height: 200 },
      ownerDocument: { defaultView: view },
      contentWindow: { postMessage: (message: unknown) => told.push(message) },
      closest: () => (element.inert ? {} : null),
      getRootNode: () => ({}),
      getBoundingClientRect: () => element.box,
    });
    for (const type of ['wheel', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      element.addEventListener(type, (event) => {
        const { clientX, clientY, deltaX, deltaY, ctrlKey, button, buttons } = event as unknown as Record<string, number>;
        seen.push({ type, at: type === 'wheel' ? [clientX, clientY, deltaX, deltaY, ctrlKey] : [clientX, clientY, button, buttons] });
      });
    }
    return element;
  };
  const say = (data: unknown, origin = 'http://cards.test', source: unknown = frame.contentWindow): void => {
    view.dispatchEvent(Object.assign(new Event('message'), { data, source, origin }));
  };
  const gesture = (fields: object): void => say({ openArtifacts: 'card_gesture', gesture: fields });
  const mouse = (clientX: number, screenX: number, buttons = 0): void => {
    window.dispatchEvent(Object.defineProperty(Object.assign(new Event('pointermove'), { pointerType: 'mouse', pointerId: 1, clientX, clientY: 0, screenX, screenY: 0, buttons }), 'isTrusted', { value: true }));
  };
  const watch = (takes: CardTakes): void => {
    stop?.();
    stop = watchCardInput(frame as unknown as HTMLIFrameElement, 'http://cards.test/a/x', takes, (key) => keys.push(key));
  };

  beforeEach(() => {
    const globals = { window: Object.assign(new EventTarget()), document: { elementFromPoint: () => top }, ShadowRoot: class {}, WheelEvent: MadeEvent, PointerEvent: MadeEvent };
    // One window for the whole file: the kit listens to its mouse once.
    for (const [name, value] of Object.entries(globals)) if (name !== 'window' || !('window' in globalThis)) Object.assign(globalThis, { [name]: value });
    frame = makeFrame();
    top = frame;
    keys = [];
    watch(ALL);
  });
  afterEach(() => stop());

  it('the card hears what the board takes, at once and when it says it listens', () => {
    const said = { openArtifacts: 'card_takes', takes: ALL };
    assert.deepEqual(frame.told, [said]);
    say({ openArtifacts: 'card_ready' });
    assert.deepEqual(frame.told, [said, said]);
  });

  it("a key goes to the board, from the card's own frame and address only", () => {
    say({ openArtifacts: 'card_key', key: 'PageDown' }, 'http://other.test');
    say({ openArtifacts: 'card_key', key: 'PageDown' }, undefined, {});
    say({ openArtifacts: 'card_key', key: 'Enter' });
    say(null);
    say({ openArtifacts: 'card_key', key: 'PageDown' });
    assert.deepEqual(keys, ['PageDown']);
  });

  it('the wheel turns on the frame, where it turned in the card', () => {
    gesture({ kind: 'wheel', x: 0.25, y: 0.5, dx: 3, dy: 40 });
    gesture({ kind: 'zoom', x: 1, y: 0, dy: -5 });
    assert.deepEqual(frame.seen, [
      { type: 'wheel', at: [200, 140, 3, 40, undefined] },
      { type: 'wheel', at: [500, 40, undefined, -5, true] },
    ]);
    frame.inert = true;
    gesture({ kind: 'zoom', x: 1, y: 0, dy: -5 });
    assert.equal(frame.seen.length, 2);
  });

  it('a drag goes on from where it began, by the screen, while the card moves along', () => {
    gesture({ kind: 'drag-start', x: 0.5, y: 0.5, screenX: 900, screenY: 300 });
    frame.box = { ...frame.box, left: 130 };
    gesture({ kind: 'drag-move', screenX: 930, screenY: 305 });
    gesture({ kind: 'drag-end', screenX: 930, screenY: 310 });
    gesture({ kind: 'drag-move', screenX: 990, screenY: 310 });
    assert.deepEqual(frame.seen, [
      { type: 'pointerdown', at: [300, 140, 0, 1] },
      { type: 'pointermove', at: [330, 145, -1, 1] },
      { type: 'pointerup', at: [330, 150, 0, 0] },
    ]);
  });

  it('after the press a drag goes on what follows it, where the board names that', () => {
    const canvas = makeFrame();
    stop();
    stop = watchCardInput(frame as unknown as HTMLIFrameElement, 'http://cards.test/a/x', ALL, undefined, () => canvas as unknown as Element);
    gesture({ kind: 'drag-start', x: 0, y: 0, screenX: 1, screenY: 1 });
    gesture({ kind: 'drag-move', screenX: 9, screenY: 1 });
    gesture({ kind: 'drag-end', screenX: 9, screenY: 1 });
    assert.deepEqual([frame, canvas].map((one) => one.seen.map(({ type }) => type)), [['pointerdown'], ['pointermove', 'pointerup']]);
  });

  it('a page shown larger has fewer of its own px for each of the screen', () => {
    mouse(0, 0);
    mouse(30, 40);
    mouse(100, 200);
    gesture({ kind: 'drag-start', x: 0, y: 0, screenX: 900, screenY: 300 });
    gesture({ kind: 'drag-move', screenX: 1000, screenY: 300 });
    gesture({ kind: 'drag-cancel', screenX: 1000, screenY: 300 });
    assert.deepEqual(frame.seen.map((one) => one.at[0]), [100, 150, 150]);
    window.dispatchEvent(new Event('resize'));
    mouse(0, 0);
    mouse(100, 100);
  });

  it('no drag begins under something of the board, and one that nobody ends is over once the mouse moves freely', () => {
    top = {};
    gesture({ kind: 'drag-start', x: 0, y: 0, screenX: 1, screenY: 1 });
    gesture({ kind: 'drag-move', screenX: 9, screenY: 1 });
    assert.equal(frame.seen.length, 0);
    top = frame;
    gesture({ kind: 'drag-start', x: 0, y: 0, screenX: 1, screenY: 1 });
    mouse(5, 5, 1);
    mouse(6, 6);
    assert.deepEqual(frame.seen.map((one) => one.type), ['pointerdown', 'pointerup']);
    gesture({ kind: 'drag-start', x: 0, y: 0, screenX: 1, screenY: 1 });
    stop();
    assert.equal(frame.seen.at(-1)?.type, 'pointercancel', 'the card goes away');
  });

  it('Safari takes no drags', () => {
    const { navigator } = globalThis;
    Object.defineProperty(globalThis, 'navigator', { value: { vendor: 'Apple Computer, Inc.' }, configurable: true });
    watch(ALL);
    Object.defineProperty(globalThis, 'navigator', { value: navigator, configurable: true });
    assert.deepEqual(frame.told.at(-1), { openArtifacts: 'card_takes', takes: { ...ALL, drag: false } });
  });
});
