import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { closeMenusForFiles, guardFileDrops, type FileDragEvent, type FileDropTarget, type FileDropWindow } from '../src/file-drop.ts';

function fakeWindow() {
  const listeners = new Map<string, Set<(event: FileDragEvent) => void>>();
  const win: FileDropWindow = {
    addEventListener: (type, listener) => void (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(listener),
    removeEventListener: (type, listener) => void listeners.get(type)?.delete(listener),
  };
  const fire = (type: string, types: string[], options: { defaultPrevented?: boolean; target?: FileDropTarget | null; path?: readonly unknown[] } = {}) => {
    const event = {
      type,
      defaultPrevented: options.defaultPrevented ?? false,
      target: options.target ?? null,
      composedPath: options.path ? () => options.path! : undefined,
      dataTransfer: { types, dropEffect: 'copy' },
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    for (const listener of listeners.get(type) ?? []) listener(event);
    return event;
  };
  return { win, fire, count: () => [...listeners.values()].reduce((n, set) => n + set.size, 0) };
}

describe('guardFileDrops', () => {
  it('keeps a file dropped where nothing takes it from opening in place of the editor', () => {
    const { win, fire, count } = fakeWindow();
    const stop = guardFileDrops(win);
    const over = fire('dragover', ['Files']);
    assert.equal(over.defaultPrevented, true);
    assert.equal(over.dataTransfer.dropEffect, 'none');
    assert.equal(fire('drop', ['Files']).defaultPrevented, true);
    stop();
    assert.equal(count(), 0);
  });

  it('refuses text dragged in from outside except over an editable field, and leaves drops a handler took alone', () => {
    const { win, fire } = fakeWindow();
    guardFileDrops(win);
    assert.equal(fire('drop', ['text/plain']).defaultPrevented, true);
    assert.equal(fire('drop', ['text/plain'], { path: [{ isContentEditable: true }] }).defaultPrevented, false);
    assert.equal(fire('drop', ['text/uri-list'], { path: [{ matches: (selector: string) => selector.includes('textarea:read-write') }] }).defaultPrevented, false);
    assert.equal(fire('drop', ['Files'], { path: [{ isContentEditable: true }] }).defaultPrevented, true, 'a file still is not dropped into text');
    const taken = fire('dragover', ['Files'], { defaultPrevented: true });
    assert.equal(taken.dataTransfer.dropEffect, 'copy');
  });

  it('leaves a drag that started inside the page to the page', () => {
    const { win, fire } = fakeWindow();
    guardFileDrops(win);
    fire('dragstart', ['text/plain']);
    assert.equal(fire('dragover', ['text/plain']).defaultPrevented, false);
    fire('dragend', []);
    assert.equal(fire('dragover', ['text/plain']).defaultPrevented, true);
  });

  it('only dismisses a popup for incoming files and forgets an accepted target when the drag moves on', () => {
    const { win, fire, count } = fakeWindow();
    let focused = 0;
    let dismissed = 0;
    const stop = guardFileDrops({ ...win, document: { hasFocus: () => false }, focus: () => focused++ }, () => dismissed++);
    fire('dragstart', ['Files']);
    assert.equal(fire('dragenter', ['Files']).defaultPrevented, false);
    fire('dragend', []);
    fire('dragenter', ['text/plain']);
    assert.equal(dismissed, 0);
    fire('dragover', ['Files'], { defaultPrevented: true });
    assert.equal(fire('dragenter', ['Files']).defaultPrevented, true);
    assert.equal(dismissed, 1);
    fire('drop', ['Files']);
    assert.equal(focused, 0);
    fire('dragover', ['Files'], { defaultPrevented: true });
    fire('drop', ['Files']);
    assert.equal(focused, 1);
    stop();
    assert.equal(count(), 0);
  });

  it('leaves enabled file inputs alone, but blocks drops on disabled ones', () => {
    const { win, fire } = fakeWindow();
    guardFileDrops(win);
    const enabled = fire('drop', ['Files'], { path: [{ tagName: 'INPUT', type: 'file', disabled: false }] });
    assert.equal(enabled.defaultPrevented, false);
    const disabled = fire('drop', ['Files'], { target: { tagName: 'INPUT', type: 'file', disabled: true } });
    assert.equal(disabled.defaultPrevented, true);
  });
});

describe('closeMenusForFiles', () => {
  class KeyboardEvent extends Event {
    readonly key: string;
    constructor(type: string, init: EventInit & { key: string }) {
      super(type, init);
      this.key = init.key;
    }
  }

  /** A page with these menus open; `closed` lists the ones an Escape reached, in order. */
  function pageWith(menus: readonly { name: string; width?: number }[], { focused = true, active = null as string | null } = {}) {
    const closed: string[] = [];
    const elements = menus.map(({ name, width = 100 }) => {
      const menu = Object.assign(new EventTarget(), { offsetWidth: width });
      menu.addEventListener('keydown', (event) => void ((event as unknown as KeyboardEvent).key === 'Escape' && closed.push(name)));
      return menu;
    });
    const doc = {
      hasFocus: () => focused,
      activeElement: active === null ? null : { matches: (selector: string) => selector.split(', ').includes(active) },
      querySelectorAll: () => elements,
      defaultView: { KeyboardEvent },
    } as unknown as Document;
    return { doc, closed, elements };
  }

  const dragOnto = (target: EventTarget | null = null) => {
    const event = { type: 'dragenter', defaultPrevented: false, target, dataTransfer: { types: ['Files'], dropEffect: 'none' }, preventDefault() { this.defaultPrevented = true; } };
    return event satisfies FileDragEvent;
  };

  it('closes the open menus, the innermost first, and takes the drag', () => {
    const { doc, closed } = pageWith([{ name: 'menu' }, { name: 'hidden', width: 0 }, { name: 'submenu' }]);
    const event = dragOnto();
    closeMenusForFiles(event, doc);
    assert.deepEqual(closed, ['submenu', 'menu']);
    assert.equal(event.defaultPrevented, true);
    assert.equal(event.dataTransfer.dropEffect, 'copy');
  });

  it('leaves the drag alone with no menu open, and the menus of a page without the focus', () => {
    const alone = dragOnto();
    closeMenusForFiles(alone, pageWith([]).doc);
    assert.equal(alone.defaultPrevented, false);
    for (const active of [null, 'body', 'iframe']) {
      const { doc, closed } = pageWith([{ name: 'menu' }], { focused: false, active });
      closeMenusForFiles(dragOnto(), doc);
      assert.deepEqual(closed, []);
    }
    const { doc, closed } = pageWith([{ name: 'menu' }], { focused: false, active: 'input' });
    closeMenusForFiles(dragOnto(), doc);
    assert.deepEqual(closed, ['menu']);
  });

  it('places nothing for a file let go on the closing menu, until the drag has left it', () => {
    const drop = (on: EventTarget): Event => {
      const event = new Event('drop', { cancelable: true });
      on.dispatchEvent(event);
      return event;
    };
    const { doc, elements } = pageWith([{ name: 'menu' }]);
    const over = Object.assign(elements[0]!, { closest: () => elements[0] });
    closeMenusForFiles(dragOnto(over), doc);
    assert.equal(drop(over).defaultPrevented, true);
    assert.equal(drop(over).defaultPrevented, false, 'one drop only');
    closeMenusForFiles(dragOnto(over), doc);
    over.dispatchEvent(new Event('dragleave'));
    assert.equal(drop(over).defaultPrevented, false);
    const page = Object.assign(new EventTarget(), { closest: () => null });
    closeMenusForFiles(dragOnto(page), doc);
    assert.equal(drop(page).defaultPrevented, false);
  });
});
