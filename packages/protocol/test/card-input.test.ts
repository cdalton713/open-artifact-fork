import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cardGestureOf, cardKeyOf, cardTakesOf, hostToShellOf, shellToHostOf } from '../src/index.ts';

describe('what a live card leaves to its board', () => {
  it('is taken only where the board says so outright', () => {
    assert.deepEqual(cardTakesOf({ keys: true, wheel: 1, zoom: 'yes' }), { keys: true, wheel: false, zoom: false, drag: false });
    for (const none of [undefined, null, 'keys', 7]) assert.deepEqual(cardTakesOf(none), { keys: false, wheel: false, zoom: false, drag: false });
    assert.deepEqual(hostToShellOf({ openArtifacts: 'card_takes', takes: { drag: true, more: 1 } }), { openArtifacts: 'card_takes', takes: { keys: false, wheel: false, zoom: false, drag: true } });
  });

  it('is a key that turns or scrolls', () => {
    for (const key of ['ArrowLeft', 'PageDown', ' ']) assert.equal(cardKeyOf(key), key);
    for (const other of ['Escape', 'Enter', 'a', undefined, {}]) assert.equal(cardKeyOf(other), null);
    assert.deepEqual(shellToHostOf({ openArtifacts: 'card_key', key: ' ', more: 1 }), { openArtifacts: 'card_key', key: ' ' });
    assert.equal(shellToHostOf({ openArtifacts: 'card_key', key: 'a' }), null);
  });

  it('is a gesture with the numbers of its kind, and no other fields', () => {
    assert.deepEqual(cardGestureOf({ kind: 'wheel', x: 0.5, y: 1, dx: 0, dy: -3, html: '<b>' }), { kind: 'wheel', x: 0.5, y: 1, dx: 0, dy: -3 });
    assert.deepEqual(cardGestureOf({ kind: 'drag-end', screenX: 4, screenY: 5, x: 1 }), { kind: 'drag-end', screenX: 4, screenY: 5 });
    for (const bad of [null, {}, { kind: 'toString' }, { kind: 'zoom', x: 0, y: 0 }, { kind: 'zoom', x: 0, y: 0, dy: NaN }, { kind: 'drag-move', screenX: '4', screenY: 5 }]) assert.equal(cardGestureOf(bad), null);
    assert.deepEqual(shellToHostOf({ openArtifacts: 'card_gesture', gesture: { kind: 'zoom', x: 0, y: 0, dy: 2 } }), { openArtifacts: 'card_gesture', gesture: { kind: 'zoom', x: 0, y: 0, dy: 2 } });
    assert.equal(shellToHostOf({ openArtifacts: 'card_gesture' }), null);
  });
});
