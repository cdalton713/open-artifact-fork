/**
 * What the page module (client/page.ts) does with the focus a reload for a file change puts back, run in a vm against a
 * small fake window and document. The shell gives a new page's frame the focus as it takes the last one's place, and
 * the browser tells the page a moment later: before the page's first frame or after it. Either way the field the person
 * was in has the focus again, unless the page or the person put it elsewhere meanwhile.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const PAGE = new vm.Script(stripTypeScriptTypes(readFileSync(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'page.ts'), 'utf8')), { filename: 'page.ts' });
const SHELL = 'http://art-a.localhost:1';

/** An event as the page module reads one. */
class FakeEvent {
  readonly type: string;
  target: Any = null;
  readonly isTrusted: boolean;
  defaultPrevented = false;
  constructor(type: string, init: Any = {}) {
    this.isTrusted = false;
    Object.assign(this, init);
    this.type = type;
  }
  composedPath(): Any[] {
    return [this.target];
  }
}

/** Listeners by type, called in the order they came (capture and bubble alike). */
class Target {
  private readonly heard = new Map<string, ((event: Any) => void)[]>();
  addEventListener = (type: string, fn: (event: Any) => void): void => void this.heard.set(type, [...(this.heard.get(type) ?? []), fn]);
  removeEventListener = (type: string, fn: (event: Any) => void): void => void this.heard.set(type, (this.heard.get(type) ?? []).filter((f) => f !== fn));
  fire(event: FakeEvent): void {
    for (const fn of this.heard.get(event.type) ?? []) fn(event);
  }
}

/** A page with the text fields `name` and `notes`, loaded by a reload whose state is `focus` and `inputs`. */
function reloaded(focus: Any, inputs: Any[] = []) {
  const win = new Target();
  const doc = new Target() as Any;
  /** What the person or a script does to an element is heard by the window, then the document. */
  const heard = (event: FakeEvent): void => {
    win.fire(event);
    doc.fire(event);
  };
  class HTMLElement {
    nodeType = 1;
    isConnected = true;
    localName = 'div';
    id = '';
    style = {};
    dataset = {};
    scrollTop = 0;
    scrollLeft = 0;
    parentElement: Any = null;
    ownerDocument = doc;
    getAttribute = (): null => null;
    hasAttribute = (): boolean => false;
    setAttribute(): void {}
    querySelectorAll = (): Any[] => [];
    matches = (): boolean => false;
    closest = (): null => null;
    focus(): void {
      doc.activeElement = this;
      heard(new FakeEvent('focusin', { target: this }));
    }
    dispatchEvent(event: Any): boolean {
      event.target = this;
      heard(event);
      return true;
    }
  }
  class HTMLInputElement extends HTMLElement {
    override localName = 'input';
    type = 'text';
    name = '';
    value = '';
    defaultValue = '';
    form = null;
    selectionStart = 0;
    selectionEnd = 0;
    constructor(id: string) {
      super();
      this.id = id;
    }
    setSelectionRange(from: number, to: number): void {
      [this.selectionStart, this.selectionEnd] = [from, to];
    }
    setRangeText(text: string, from: number, to: number): void {
      this.value = this.value.slice(0, from) + text + this.value.slice(to);
      this.selectionStart = this.selectionEnd = from + text.length;
    }
  }
  class Other extends HTMLElement {}
  const fields: Record<string, HTMLInputElement> = { name: new HTMLInputElement('name'), notes: new HTMLInputElement('notes') };
  const body = new HTMLElement();
  body.localName = 'body';
  let windowFocused = false;
  Object.assign(doc, {
    readyState: 'loading', hidden: false, body, documentElement: new HTMLElement(), activeElement: body, styleSheets: [], adoptedStyleSheets: [],
    hasFocus: () => windowFocused,
    getElementById: (id: string) => fields[id] ?? null,
    getElementsByName: () => [],
    querySelector: () => null,
    querySelectorAll: (selector: string) => (selector.includes('input[id]') ? Object.values(fields) : []),
  });
  const kept = new Map<string, string>([
    ['open-artifacts:reload', JSON.stringify({ gen: 1, at: Date.now(), path: '', seq: 0, focus })],
    ['open-artifacts:reload-input', JSON.stringify(inputs.map((input, i) => ({ seq: i + 1, ...input })))],
  ]);
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  const frames: (() => void)[] = [];
  const timers: (() => void)[] = [];
  const run = (queue: (() => void)[]): void => queue.splice(0).forEach((fn) => fn());
  class Watcher {
    observe(): void {}
    disconnect(): void {}
    takeRecords = (): Any[] => [];
  }
  const parent = { postMessage(): void {} };
  const sandbox: Any = {
    __OPEN_ARTIFACTS_FRAME: { shellOrigin: SHELL }, parent, frameElement: null, name: '',
    document: doc, sessionStorage: storage, localStorage: storage,
    addEventListener: win.addEventListener, removeEventListener: win.removeEventListener,
    location: { pathname: '/_f/v2/index.html', hash: '', origin: 'http://page.localhost:1', protocol: 'http:', host: 'page.localhost:1', search: '', href: 'http://page.localhost:1/_f/v2/index.html' },
    navigator: { platform: 'MacIntel', userAgent: 'test' }, navigation: undefined, history: { state: null },
    requestAnimationFrame: (fn: () => void) => frames.push(fn),
    // Only what is due at once: the page's longer waits are no part of this.
    setTimeout: (fn: () => void, ms = 0) => (ms === 0 ? timers.push(fn) : 0),
    clearTimeout: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    CSS: { supports: () => false }, innerHeight: 600, innerWidth: 800, scrollY: 0, scrollTo: () => {},
    getComputedStyle: () => ({}), MutationObserver: Watcher, ResizeObserver: Watcher, EventTarget: Target,
    Element: HTMLElement, HTMLElement, HTMLInputElement, HTMLTextAreaElement: class extends Other {}, HTMLSelectElement: class extends Other {},
    SVGElement: class {}, KeyboardEvent: FakeEvent, PointerEvent: FakeEvent, MouseEvent: FakeEvent, InputEvent: FakeEvent, console, URL, TextEncoder,
  };
  sandbox.window = sandbox;
  PAGE.runInContext(vm.createContext(sandbox));
  return {
    name: fields.name!, notes: fields.notes!,
    active: (): string => doc.activeElement.id || doc.activeElement.localName,
    /** The browser tells the page its window has the focus. */
    windowFocus(): void {
      windowFocused = true;
      win.fire(new FakeEvent('focus', { target: sandbox }));
      run(timers);
    },
    /** The page's load ends. */
    async load(): Promise<void> {
      doc.readyState = 'complete';
      doc.fire(new FakeEvent('DOMContentLoaded'));
      win.fire(new FakeEvent('load'));
      await new Promise((done) => setImmediate(done));
    },
    /** The browser draws a frame. */
    frame: (): void => run(frames),
    /** The person presses on `el`. */
    press: (el: Any): void => heard(new FakeEvent('pointerdown', { target: el, isTrusted: true })),
  };
}

/** What a reload keeps of the field the person was in. */
const DRAFT = { id: 'name', value: 'Ada Lovelace', sel: [4, 12] };
const typed = (id: string, key: string) => ({ type: 'keydown', id, key, code: `Key${key.toUpperCase()}` });

describe('the focus a reload for a file change puts back', () => {
  it('goes to the field at the first frame when the window has the focus by then', async () => {
    const page = reloaded(DRAFT);
    page.windowFocus();
    await page.load();
    assert.equal(page.active(), 'body');
    page.frame();
    assert.equal(page.active(), 'name');
  });

  it('waits for the window when its focus comes after the first frame', async () => {
    const page = reloaded(DRAFT);
    await page.load();
    page.frame();
    assert.equal(page.active(), 'body', 'a page without the focus takes it from nowhere');
    page.windowFocus();
    assert.equal(page.active(), 'name');
  });

  it('follows what the person typed meanwhile, into the field they typed it in', async () => {
    const page = reloaded(DRAFT, [{ type: 'pointerdown', id: 'notes', x: 1, y: 1 }, typed('notes', 'h'), typed('notes', 'i')]);
    await page.load();
    page.frame();
    assert.equal(page.notes.value, 'hi');
    page.windowFocus();
    assert.equal(page.active(), 'notes');
  });

  it('is not given up for a press on the page before the reload, played into this one', async () => {
    const page = reloaded(DRAFT, [{ type: 'pointerdown', id: 'name', x: 1, y: 1 }]);
    await page.load();
    page.frame();
    page.windowFocus();
    assert.equal(page.active(), 'name');
  });

  it('is given up once the person presses on the new page or something on it has the focus', async () => {
    const pressed = reloaded(DRAFT);
    await pressed.load();
    pressed.frame();
    pressed.press(pressed.notes);
    pressed.windowFocus();
    assert.equal(pressed.active(), 'body');

    const taken = reloaded(DRAFT);
    await taken.load();
    taken.frame();
    taken.notes.focus();
    taken.windowFocus();
    assert.equal(taken.active(), 'notes');
  });

  it('stays away from a draft kept while its tab was in the background', async () => {
    const page = reloaded({ ...DRAFT, inactive: true });
    await page.load();
    page.frame();
    page.windowFocus();
    assert.equal(page.active(), 'body');
  });
});
