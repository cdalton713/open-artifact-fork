import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { onOtherCopies } from '../src/lib/other-copies.ts';

const event = (kind: string): Event => new Event(kind, { cancelable: true });

/** A page's listeners as a browser keeps them: Node 24 ignores a boolean capture when removing one. */
class Page extends EventTarget {
  override removeEventListener(type: string, listener: Parameters<EventTarget['removeEventListener']>[1], options?: boolean | { capture?: boolean }): void {
    super.removeEventListener(type, listener, typeof options === 'boolean' ? { capture: options } : options);
  }
}

describe('the copy kept for the menus', () => {
  it('is forgotten when something else is copied or cut', () => {
    const page = new Page();
    let forgotten = 0;
    const stop = onOtherCopies(page, () => forgotten++);
    page.dispatchEvent(event('copy'));
    page.dispatchEvent(event('cut'));
    page.dispatchEvent(event('paste'));
    assert.equal(forgotten, 2);
    stop();
    page.dispatchEvent(event('copy'));
    assert.equal(forgotten, 2);
  });
  it('is kept when another listener already handled the copy', () => {
    const page = new EventTarget();
    page.addEventListener('copy', (copy) => copy.preventDefault(), true);
    let kept = true;
    onOtherCopies(page, () => (kept = false));
    page.dispatchEvent(event('copy'));
    assert.equal(kept, true);
  });
});
