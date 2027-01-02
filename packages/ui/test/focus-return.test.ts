import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFocusKeeper } from '../src/focus-return.ts';

function page() {
  const doc = Object.assign(new EventTarget(), { body: {}, activeElement: null as object | null });
  const focused: string[] = [];
  const button = (name: string) => {
    const node = Object.assign(new EventTarget(), {
      disabled: false,
      ownerDocument: doc,
      focus: () => {
        focused.push(name);
        doc.activeElement = node;
      },
    });
    return node;
  };
  return { doc, button, focused };
}

type Fake = ReturnType<ReturnType<typeof page>['button']>;
const keeperFor = (node: Fake) => {
  const keeper = createFocusKeeper<Fake>();
  return { keeper, stop: keeper.attach(node) };
};
const blur = (node: Fake, relatedTarget: unknown) => node.dispatchEvent(Object.assign(new Event('blur'), { relatedTarget }));

function disableWhileFocused(at: ReturnType<typeof page>, node: Fake): void {
  node.dispatchEvent(new Event('focus'));
  node.disabled = true;
  blur(node, null);
  at.doc.activeElement = at.doc.body;
}

test('focus comes back to a button that lost it by being disabled', () => {
  const at = page();
  const node = at.button('save');
  const { keeper } = keeperFor(node);
  disableWhileFocused(at, node);
  node.disabled = false;
  keeper.restore();
  assert.deepEqual(at.focused, ['save']);
});

test('it stays where someone else put it meanwhile', () => {
  const at = page();
  const node = at.button('save');
  const { keeper } = keeperFor(node);
  disableWhileFocused(at, node);
  at.doc.dispatchEvent(new Event('focusin'));
  keeper.restore();
  disableWhileFocused(at, node);
  at.doc.dispatchEvent(new Event('pointerdown'));
  keeper.restore();
  assert.deepEqual(at.focused, []);
});

test('a button left by keyboard or by a script takes nothing back', () => {
  const at = page();
  const node = at.button('save');
  const { keeper } = keeperFor(node);
  for (const to of [{}, null]) {
    node.dispatchEvent(new Event('focus'));
    blur(node, to);
    at.doc.activeElement = at.doc.body;
    keeper.restore();
  }
  assert.deepEqual(at.focused, []);
});

test('the element that replaces the button is the one focused', () => {
  const at = page();
  const first = at.button('first');
  const { keeper, stop } = keeperFor(first);
  first.dispatchEvent(new Event('focus'));
  stop();
  at.doc.activeElement = at.doc.body;
  const second = at.button('second');
  keeper.attach(second);
  keeper.restore();
  assert.deepEqual(at.focused, ['second']);
});
