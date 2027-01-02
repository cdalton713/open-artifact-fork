/** What a click from a screen reader does to the item that has the focus. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assistiveClickAction, clickHasNoPress, isVoiceOverTap, type AssistedItem } from '../src/lib/assistive-click.ts';

const act = (over: Partial<AssistedItem> = {}) =>
  assistiveClickAction({ type: 'note', locked: false, embed: undefined, live: false, alone: true, tool: 'select', commenting: false, editable: true, voiceOver: true, ...over });

describe('clicks nobody pressed', () => {
  it('are told from pointer clicks', () => {
    assert.equal(clickHasNoPress({ detail: 1, buttons: 0, pointerType: 'mouse' }), false);
    assert.equal(clickHasNoPress({ detail: 2, buttons: 0, pointerType: 'touch', mozInputSource: 5 }), false);
    assert.equal(clickHasNoPress({ detail: 0, buttons: 0 }), true);
    assert.equal(clickHasNoPress({ detail: 1, buttons: 1 }), true);
    assert.equal(clickHasNoPress({ detail: 1, buttons: 0, mozInputSource: 0 }), true);
  });

  it('type only when they are VoiceOver on a touch screen', () => {
    const pad = { apple: true, touchPoints: 5 };
    assert.equal(isVoiceOverTap({ detail: 0, buttons: 0, pointerType: '' }, pad), true);
    assert.equal(isVoiceOverTap({ detail: 0, buttons: 0 }, pad), true);
    assert.equal(isVoiceOverTap({ detail: 0, buttons: 0, pointerType: 'touch' }, pad), false);
    assert.equal(isVoiceOverTap({ detail: 1, buttons: 1 }, pad), false);
    assert.equal(isVoiceOverTap({ detail: 0, buttons: 0 }, { apple: true, touchPoints: 0 }), false, 'a Mac');
    assert.equal(isVoiceOverTap({ detail: 0, buttons: 0 }, { apple: true, touchPoints: 1 }), false);
    assert.equal(isVoiceOverTap({ detail: 0, buttons: 0 }, { apple: false, touchPoints: 5 }), false);
  });
});

describe('an assistive click on the focused item', () => {
  it('edits a note, shape, text or table selected alone', () => {
    for (const type of ['note', 'shape', 'text', 'table'] as const) assert.equal(act({ type }), 'edit', type);
    for (const type of ['container', 'arrow', 'image', 'link', 'timer', 'html'] as const) assert.equal(act({ type }), undefined, type);
    for (const over of [{ locked: true }, { alone: false }, { editable: false }, { tool: 'hand' }, { tool: 'note' }, { commenting: true }, { voiceOver: false }] as const) {
      assert.equal(act(over), undefined, JSON.stringify(over));
    }
  });

  it('uses or restarts an embed, on any device and on a board that cannot be edited', () => {
    for (const voiceOver of [true, false]) for (const editable of [true, false]) {
      assert.equal(act({ type: 'html', embed: 'use', voiceOver, editable }), 'use');
      assert.equal(act({ type: 'html', embed: 'run-again', voiceOver, editable, locked: true, alone: false }), 'run-again');
    }
    assert.equal(act({ type: 'html', embed: 'use', commenting: true }), undefined);
  });

  it('goes into the page a card shows, never into its words', () => {
    assert.equal(act({ type: 'link', live: true }), 'go-in');
    assert.equal(act({ type: 'link', live: true, voiceOver: false, editable: false }), 'go-in');
    assert.equal(act({ type: 'link', live: true, commenting: true }), undefined);
  });

  it('leaves embeds and cards alone while a tool would draw there', () => {
    for (const tool of ['note', 'sticker', 'container', 'arrow'] as const) {
      assert.equal(act({ type: 'html', embed: 'use', tool }), undefined, tool);
      assert.equal(act({ type: 'link', live: true, tool }), undefined, tool);
    }
    assert.equal(act({ type: 'html', embed: 'use', tool: 'pen' }), 'use');
    assert.equal(act({ type: 'html', embed: 'use', tool: 'hand' }), 'use');
  });
});
