import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { androidBack } from '../src/android-back.ts';

function device(platform = 'Android', userAgent = 'Chrome') {
  const active = new Set<CloseWatcher>();
  class CloseWatcher {
    onclose: (() => void) | null = null;
    constructor() { active.add(this); }
    destroy() { active.delete(this); }
    close() {
      this.destroy();
      this.onclose?.();
    }
  }
  const view = Object.assign(new EventTarget(), { navigator: { userAgent, userAgentData: { platform } }, CloseWatcher });
  const back = () => {
    assert.equal(active.size, 1);
    for (const watcher of [...active]) watcher.close();
  };
  return { view, back, active };
}

describe('Back on Android', () => {
  it('requires Android and a browser that accepts close requests', () => {
    assert.equal(androidBack(device('Linux').view), undefined);
    const view = Object.assign(new EventTarget(), { navigator: { userAgent: 'Android' } });
    assert.equal(androidBack(view), undefined);
    const blocked = Object.assign(view, { CloseWatcher: class {
      onclose = null;
      constructor() { throw new Error('Inactive document'); }
      destroy() {}
    } });
    const release = androidBack(blocked)!(() => assert.fail());
    release();
  });

  it('retains the dialog until the next Back even when a popup was opened with the same gesture', () => {
    const { view, active, back } = device();
    const calls: string[] = [];
    const hideDialog = androidBack(view)!(() => { calls.push('dialog'); hideDialog(); });
    const hideMenu = androidBack(view)!(() => { calls.push('menu'); hideMenu(); });
    back();
    assert.deepEqual(calls, ['menu']);
    back();
    assert.deepEqual(calls, ['menu', 'dialog']);
    assert.equal(active.size, 0);
  });

  it('waits for a gesture when closing was refused, and drops listeners when dismissed another way', () => {
    const { view, active, back } = device('', 'Mobile Android');
    let requests = 0;
    const release = androidBack(view)!(() => { requests++; });
    back();
    assert.equal(active.size, 0);
    view.dispatchEvent(new Event('pointerup'));
    back();
    view.dispatchEvent(new Event('keydown'));
    back();
    assert.equal(requests, 3);
    release();
    view.dispatchEvent(new Event('pointerup'));
    view.dispatchEvent(new Event('keydown'));
    assert.equal(active.size, 0);
  });

  it('listens only in the window with the popup and releases the browser when it unmounts', () => {
    const first = device();
    const second = device();
    const removeFirst = androidBack(first.view)!(() => assert.fail());
    const removeSecond = androidBack(second.view)!(() => assert.fail());
    assert.equal(first.active.size, 1);
    removeFirst();
    assert.equal(first.active.size, 0);
    assert.equal(second.active.size, 1);
    removeSecond();
    assert.equal(second.active.size, 0);
  });
});
