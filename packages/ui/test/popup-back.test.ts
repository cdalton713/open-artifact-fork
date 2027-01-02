import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { watchPopupBack } from '../src/android-back.ts';

class KeyPress extends Event {
  key: string;
  constructor(type: string, init: KeyboardEventInit) {
    super(type, init);
    this.key = init.key ?? '';
  }
}

function phone() {
  const watchers = new Set<{ onclose: (() => void) | null }>();
  const redrawn = new Set<() => void>();
  const view = Object.assign(new EventTarget(), {
    navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 15)' },
    KeyboardEvent: KeyPress,
    CloseWatcher: class {
      onclose: (() => void) | null = null;
      constructor() { watchers.add(this); }
      destroy() { watchers.delete(this); }
    },
    MutationObserver: class {
      changed: () => void;
      constructor(changed: () => void) { this.changed = changed; }
      observe() { redrawn.add(this.changed); }
      disconnect() { redrawn.delete(this.changed); }
    },
  });
  const popup = (open: boolean) => {
    const state = { open };
    const element = Object.assign(new EventTarget(), { ownerDocument: { defaultView: view }, hasAttribute: () => state.open });
    return { element: element as unknown as HTMLElement, show(next: boolean) { state.open = next; for (const run of [...redrawn]) run(); } };
  };
  const back = () => {
    const [watcher] = watchers;
    if (!watcher) return false;
    watchers.delete(watcher);
    watcher.onclose?.();
    return true;
  };
  return { popup, back };
}

describe('a popup that takes Back', () => {
  it('hears Back as its own Escape, out of a shadow root too, only while it is open', () => {
    const { popup, back } = phone();
    const menu = popup(false);
    const heard: Event[] = [];
    menu.element.addEventListener('keydown', (event) => {
      heard.push(event);
      menu.show(false);
    });
    const release = watchPopupBack(menu.element);
    assert.equal(back(), false);
    menu.show(true);
    assert.equal(back(), true);
    assert.deepEqual(heard.map((event) => [(event as KeyboardEvent).key, event.bubbles, event.cancelable, event.composed]), [['Escape', true, true, true]]);
    assert.equal(back(), false);
    menu.show(true);
    release?.();
    assert.equal(back(), false);
  });

  it('stands as a ref: nothing to watch once the popup is gone', () => {
    assert.equal(watchPopupBack(null), undefined);
  });
});
