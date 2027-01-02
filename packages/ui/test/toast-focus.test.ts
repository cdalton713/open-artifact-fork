import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { closeUnderFocus, toastsTakeKey } from '../src/toast-focus.ts';

/** A page with two notifications and a button outside them, as far as the focus goes. */
function page() {
  const doc = { activeElement: null as unknown, shown: true, querySelector: (): object | null => (doc.shown ? {} : null) };
  const part = (toast: string | null) => {
    const element = {
      toast,
      isConnected: true,
      ownerDocument: doc,
      closest: (selector: string): unknown => (toast === null ? null : selector === '[data-toast]' ? cards[toast] : {}),
      contains: (other: { toast?: string | null } | null): boolean => other !== null && toast !== null && other.toast === toast,
      focus: (): void => {
        doc.activeElement = element;
      },
    };
    return element;
  };
  const cards: Record<string, unknown> = {};
  const first = (cards.first = part('first')) as ReturnType<typeof part>;
  const second = (cards.second = part('second')) as ReturnType<typeof part>;
  return { doc, first, second, inFirst: part('first'), button: part(null) };
}
const asCard = (card: unknown) => card as Element;
const asElement = (element: unknown) => element as HTMLElement;
const asPage = (doc: unknown) => doc as Document;

describe('closeUnderFocus', () => {
  it('goes back to where the keyboard was, wherever the close itself left it', () => {
    const { doc, first, inFirst, button } = page();
    inFirst.focus();
    closeUnderFocus(asCard(first), () => {}, () => asElement(button));
    assert.equal(doc.activeElement, button);
    inFirst.focus();
    closeUnderFocus(asCard(first), () => void (doc.activeElement = null), () => asElement(button));
    assert.equal(doc.activeElement, button);
  });

  it('stays in the next notification', () => {
    const { doc, first, second, inFirst, button } = page();
    inFirst.focus();
    closeUnderFocus(asCard(first), () => second.focus(), () => asElement(button));
    assert.equal(doc.activeElement, second);
  });

  it('leaves a focus that was not in the notification, or has nowhere to go back to', () => {
    const { doc, first, second, inFirst, button } = page();
    second.focus();
    closeUnderFocus(asCard(first), () => {}, () => asElement(button));
    assert.equal(doc.activeElement, second);
    inFirst.focus();
    closeUnderFocus(asCard(first), () => {}, () => asElement({ ...button, isConnected: false }));
    assert.equal(doc.activeElement, inFirst);
  });
});

describe('toastsTakeKey', () => {
  it('is true while one shows and the focus is elsewhere', () => {
    const { doc, inFirst, button } = page();
    assert.equal(toastsTakeKey(asPage(doc)), true);
    button.focus();
    assert.equal(toastsTakeKey(asPage(doc)), true);
    inFirst.focus();
    assert.equal(toastsTakeKey(asPage(doc)), false);
    doc.shown = false;
    button.focus();
    assert.equal(toastsTakeKey(asPage(doc)), false);
  });
});
