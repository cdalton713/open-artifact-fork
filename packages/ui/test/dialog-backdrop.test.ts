import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { noteDialogLeft, noteDialogShown } from '../src/dialog-backdrop.ts';

const page = {};

function dialog({ nested = false } = {}) {
  const starting = new Set(['data-starting-style']);
  const fade = { currentTime: 0 };
  const backdrop = { removeAttribute: (name: string) => starting.delete(name), getAnimations: () => [fade] };
  const popup = {
    ownerDocument: page,
    hasAttribute: (name: string) => name === 'data-open' || (name === 'data-nested' && nested),
    parentElement: { querySelector: () => backdrop },
  } as unknown as Element;
  return { popup, fade, fadesIn: () => starting.size > 0 };
}

describe('the backdrop of a dialog that replaces another', () => {
  const before = globalThis.getComputedStyle;
  beforeEach(() => {
    globalThis.getComputedStyle = (() => ({ opacity: '0' })) as unknown as typeof getComputedStyle;
  });
  afterEach(() => {
    globalThis.getComputedStyle = before;
  });

  it('goes on from where the first one was, also through a third', () => {
    const [first, second, third] = [dialog(), dialog(), dialog()];
    noteDialogShown(first.popup, 1000);
    assert.equal(first.fadesIn(), true);
    noteDialogLeft(first.popup);
    noteDialogShown(second.popup, 1060);
    assert.deepEqual([second.fadesIn(), second.fade.currentTime], [false, 60]);
    noteDialogLeft(second.popup);
    noteDialogShown(third.popup, 1090);
    assert.deepEqual([third.fadesIn(), third.fade.currentTime], [false, 90]);
  });

  it('fades in by itself later on, and over a dialog that stays', async () => {
    const [first, over, later] = [dialog(), dialog({ nested: true }), dialog()];
    noteDialogShown(first.popup, 1000);
    noteDialogLeft(first.popup);
    noteDialogShown(over.popup, 1010);
    assert.equal(over.fadesIn(), true);
    await Promise.resolve();
    noteDialogShown(later.popup, 1020);
    assert.equal(later.fadesIn(), true);
  });
});
