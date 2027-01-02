import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { watchClosingClick } from '../src/popup-clicks.ts';

/** A window's listeners as a browser keeps them: Node 24 ignores a boolean capture when removing one. */
class Listeners extends EventTarget {
  override removeEventListener(type: string, listener: Parameters<EventTarget['removeEventListener']>[1], options?: boolean | { capture?: boolean }): void {
    super.removeEventListener(type, listener, typeof options === 'boolean' ? { capture: options } : options);
  }
}

function page() {
  const observers = new Set<() => void>();
  const view = Object.assign(new Listeners(), {
    setTimeout: () => 1,
    clearTimeout: () => {},
    MutationObserver: class {
      run: () => void;
      constructor(run: () => void) { this.run = run; }
      observe() { observers.add(this.run); }
      disconnect() { observers.delete(this.run); }
    },
  });
  let open = true;
  const popup = { ownerDocument: { defaultView: view }, hasAttribute: () => open } as unknown as HTMLElement;
  return {
    popup,
    close() {
      open = false;
      for (const run of [...observers]) run();
    },
    /** Sends a mouse event; true when it was held back. */
    send(type: string, detail: number) {
      const event = Object.assign(new Event(type, { cancelable: true }), { clientX: 5, clientY: 5, detail, view });
      view.dispatchEvent(event);
      return event.defaultPrevented;
    },
  };
}

describe('the click that closes a popup', () => {
  it('holds back the second click of a double click, not a click of its own', () => {
    const { popup, close, send } = page();
    watchClosingClick(popup);
    assert.equal(send('click', 1), false);
    close();
    assert.equal(send('mousedown', 2), true);
    assert.equal(send('click', 2), true);
    assert.equal(send('mousedown', 1), false);
    assert.equal(send('mousedown', 2), false);
  });

  it('counts when the popup leaves the page at once', () => {
    const { popup, send } = page();
    const release = watchClosingClick(popup);
    send('click', 1);
    release?.();
    assert.equal(send('mousedown', 2), true);
  });

  it('changes nothing while the popup stays open, or when a key closed it', () => {
    const staying = page();
    watchClosingClick(staying.popup);
    staying.send('click', 1);
    assert.equal(staying.send('mousedown', 2), false);
    const typed = page();
    watchClosingClick(typed.popup);
    typed.send('click', 0);
    typed.close();
    assert.equal(typed.send('mousedown', 2), false);
  });
});
