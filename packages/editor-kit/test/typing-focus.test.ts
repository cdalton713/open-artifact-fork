import assert from 'node:assert/strict';
import { it } from 'node:test';
import { typingIn } from '../src/typing-focus.ts';

type Root = Parameters<typeof typingIn>[0];

/** A page whose focus is on an element with these parts. */
function focusOn(parts: { localName?: string; field?: boolean; isContentEditable?: boolean; shadowRoot?: Root; contentDocument?: Root | null }): Root {
  const { field = false, ...rest } = parts;
  return { activeElement: { localName: 'div', matches: () => field, ...rest } as unknown as Element };
}

const nowhere: Root = { activeElement: null };
const field = focusOn({ localName: 'input', field: true });

it('finds the field being typed in', () => {
  assert.equal(typingIn(nowhere), false);
  assert.equal(typingIn(focusOn({ localName: 'button' })), false);
  assert.equal(typingIn(field), true);
  assert.equal(typingIn(focusOn({ isContentEditable: true })), true);
});

it('looks into shadow trees and frames, and takes a frame it cannot read as being typed in', () => {
  assert.equal(typingIn(focusOn({ shadowRoot: field })), true);
  assert.equal(typingIn(focusOn({ shadowRoot: focusOn({ localName: 'button' }) })), false);
  assert.equal(typingIn(focusOn({ shadowRoot: nowhere })), false);
  assert.equal(typingIn(focusOn({ localName: 'iframe', contentDocument: null })), true);
  assert.equal(typingIn(focusOn({ localName: 'iframe', contentDocument: nowhere })), false);
  assert.equal(typingIn(focusOn({ localName: 'iframe', contentDocument: focusOn({ shadowRoot: field }) })), true);
});

it('uses a custom text field rule in nested views too', () => {
  const view = focusOn({ shadowRoot: focusOn({ localName: 'iframe', contentDocument: field }) });
  assert.equal(typingIn(view, element => element === field.activeElement), true);
  assert.equal(typingIn(view, () => false), false);
  assert.equal(typingIn(focusOn({ localName: 'iframe', contentDocument: null }), () => false), true);
});
