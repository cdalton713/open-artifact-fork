/**
 * What the page module (client/page.ts) does with the focus a reload for a file change puts back, run in a vm against a
 * small fake window and document. The shell gives a new page's frame the focus as it takes the last one's place, and
 * the browser tells the page a moment later: before the page's first frame or after it. Either way the field the person
 * was in has the focus again, unless the page or the person put it elsewhere meanwhile. And the rest of what goes from one
 * version to the next: the keys typed meanwhile, the caret, and what a page replaced early leaves to the one after it.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { clientScriptFromSource } from '../src/frame/local.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const PAGE = new vm.Script(clientScriptFromSource(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'page.ts')), { filename: 'page.ts' });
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
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopImmediatePropagation(): void {}
  getModifierState = (): boolean => false;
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

/** A page with the text fields `name` and `notes`, loaded by a reload whose state is `focus` and `inputs` (and `boxes`). */
function reloaded(focus: Any, inputs: Any[] = [], boxes: Any[] = [], init?: Any) {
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
    ['open-artifacts:reload', JSON.stringify({ gen: 1, at: Date.now(), path: '', seq: 0, focus, ...(boxes.length ? { boxes } : {}) })],
    ['open-artifacts:reload-input', JSON.stringify(inputs.map((input, i) => ({ seq: i + 1, ...input })))],
  ]);
  const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) };
  const frames: (() => void)[] = [];
  const timers: (() => void)[] = [];
  /** The page's longer waits, which only a test that is about one runs. */
  const waits: (() => void)[] = [];
  const said: Any[] = [];
  const run = (queue: (() => void)[]): void => queue.splice(0).forEach((fn) => fn());
  class Watcher {
    observe(): void {}
    disconnect(): void {}
    takeRecords = (): Any[] => [];
  }
  const parent = { postMessage: (message: Any): void => void said.push(message) };
  const sandbox: Any = {
    __OPEN_ARTIFACTS_FRAME: { shellOrigin: SHELL }, __openArtifactsShellInit: init, parent, frameElement: null, name: '',
    document: doc, sessionStorage: storage, localStorage: storage,
    addEventListener: win.addEventListener, removeEventListener: win.removeEventListener,
    location: { pathname: '/_f/v2/index.html', hash: '', origin: 'http://page.localhost:1', protocol: 'http:', host: 'page.localhost:1', search: '', href: 'http://page.localhost:1/_f/v2/index.html' },
    navigator: { platform: 'MacIntel', userAgent: 'test', vendor: 'Google Inc.' }, navigation: undefined, history: { state: null },
    requestAnimationFrame: (fn: () => void) => frames.push(fn),
    setTimeout: (fn: () => void, ms = 0) => (ms === 0 ? timers : waits).push(fn),
    clearTimeout: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    CSS: { supports: () => false }, innerHeight: 600, innerWidth: 800, scrollY: 0, scrollTo: () => {},
    getComputedStyle: () => ({}), MutationObserver: Watcher, ResizeObserver: Watcher, EventTarget: Target,
    Element: HTMLElement, HTMLElement, HTMLInputElement, HTMLTextAreaElement: class extends Other {}, HTMLSelectElement: class extends Other {},
    SVGElement: class {}, ShadowRoot: class {}, KeyboardEvent: FakeEvent, PointerEvent: FakeEvent, MouseEvent: FakeEvent, InputEvent: FakeEvent, console, URL, TextEncoder,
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
    /** The person types `key`, which the browser puts in the field that has the focus after the page heard of it. */
    type(key: string): void {
      heard(new FakeEvent('keydown', { target: doc.activeElement, isTrusted: true, key, code: `Key${key.toUpperCase()}` }));
      const field = doc.activeElement;
      if (key.length === 1 && field instanceof HTMLInputElement) field.setRangeText(key, field.selectionStart, field.selectionEnd);
    },
    /** The person's input method starts or ends a composition. */
    compose: (type: 'compositionstart' | 'compositionend'): void => {
      heard(new FakeEvent(type, { target: doc.activeElement, isTrusted: true }));
      run(timers);
    },
    /** The last page, still in front, records one more input in this tab's storage. */
    recordMore(input: Any): void {
      const all = [...JSON.parse(kept.get('open-artifacts:reload-input') ?? '[]'), input];
      kept.set('open-artifacts:reload-input', JSON.stringify(all));
      win.fire(new FakeEvent('storage', { key: 'open-artifacts:reload-input' }));
    },
    /** A message of the shell's. */
    async shell(data: Any): Promise<void> {
      win.fire(new FakeEvent('message', { source: parent, origin: SHELL, data }));
      await new Promise((done) => setImmediate(done));
    },
    waitOver: (): void => run(waits),
    /** What the page told the shell. */
    said: (key: string): boolean => said.some((message) => message[key]),
    /** What the tab keeps for the next version. */
    kept: (): Any => JSON.parse(kept.get('open-artifacts:reload') ?? 'null'),
    /** The person presses a key where the focus is; answers the keys `name` heard. */
    key(key: string): string[] {
      const keys: string[] = [];
      const note = (event: Any): void => void (event.target === fields.name && keys.push(event.key));
      win.addEventListener('keydown', note);
      heard(new FakeEvent('keydown', { target: doc.activeElement, key, code: `Key${key.toUpperCase()}`, isTrusted: true }));
      win.removeEventListener('keydown', note);
      return keys;
    },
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

  // The person types on while the page reloads. A key pressed before the first frame counted as an act of theirs on the
  // new page: the field stayed without its focus, and what they had typed was lost with it.
  it('goes to the field for a key pressed before the first frame, after what was typed until then', async () => {
    const page = reloaded({ id: 'name' }, [typed('name', 'a'), typed('name', 'd')]);
    page.windowFocus();
    await page.load();
    assert.deepEqual(page.key('a'), ['a', 'd', 'a'], 'the field hears the key itself last');
    assert.deepEqual([page.active(), page.name.value], ['name', 'ad'], 'the browser types the last one');
    page.frame();
    assert.equal(page.name.value, 'ad', 'nothing is typed twice');
  });

  it('stays away from a draft kept while its tab was in the background', async () => {
    const page = reloaded({ ...DRAFT, inactive: true });
    await page.load();
    page.frame();
    page.windowFocus();
    assert.equal(page.active(), 'body');
  });
});

describe('a person who types on while the page is replaced', () => {
  it('types into the field they were in, though it does not have the focus yet', async () => {
    const page = reloaded({ id: 'name', value: 'Ada ', draftBase: 0, sel: [4, 4] }, [typed('name', 'L')]);
    // The draft is what the page gives it here; what matters is where the next key goes.
    page.name.value = 'Ada ';
    page.windowFocus();
    page.type('o');
    assert.equal(page.active(), 'name');
    assert.equal(page.name.value, 'Ada Lo', 'after what they typed on the last page');
  });

  it('does not type into it after a press elsewhere, or with Escape', async () => {
    const elsewhere = reloaded(DRAFT, [{ type: 'pointerdown', id: 'notes', x: 1, y: 1 }]);
    elsewhere.windowFocus();
    elsewhere.type('x');
    const escape = reloaded(DRAFT);
    escape.windowFocus();
    escape.type('Escape');
    assert.deepEqual([elsewhere.active(), escape.active()], ['body', 'body']);
  });

  it('has what they typed on the last page after the new one loaded played into it too, once', async () => {
    const page = reloaded(DRAFT, [typed('notes', 'h')]);
    await page.load();
    page.frame();
    assert.equal(page.notes.value, 'h');
    page.recordMore({ seq: 2, ...typed('notes', 'i') });
    assert.equal(page.notes.value, 'hi');
  });
});

describe('the caret in a field whose text is another one in the new version', () => {
  const caret = async (text: string, sel: [number, number], placed = 0): Promise<number[]> => {
    const page = reloaded({ id: 'name', value: 'Ada Lovelace', sel });
    page.name.value = text;
    page.name.setSelectionRange(placed, placed);
    page.windowFocus();
    await page.load();
    page.frame();
    return [page.name.selectionStart, page.name.selectionEnd];
  };
  it('is before the same ending, else after the same beginning, else at the end', async () => {
    assert.deepEqual(await caret('Countess Ada Lovelace', [4, 4]), [13, 13]);
    assert.deepEqual(await caret('Ada Byron', [4, 4]), [4, 4]);
    assert.deepEqual(await caret('Grace Hopper', [4, 4]), [12, 12]);
  });
  it('stays where the page put it', async () => assert.deepEqual(await caret('Countess Ada Lovelace', [4, 4], 2), [2, 2]));
});

describe('what a reload left for the page', () => {
  it('stays for the next version until this one is in front', async () => {
    const page = reloaded(DRAFT, [typed('notes', 'h')]);
    await page.load();
    page.frame();
    assert.equal(page.kept().focus.id, 'name');
    await page.shell({ __frame_in_front: true });
    assert.equal(page.kept(), null);
  });

  it('goes once put back when the shell said before this script started that the page is in front', async () => {
    const kept = async (inFront: boolean): Promise<Any> => {
      const page = reloaded(DRAFT, [], [], { hostKeys: [], hostVisible: true, hostShown: true, inFront });
      await page.load();
      page.frame();
      await new Promise((done) => setImmediate(done));
      return page.kept();
    };
    assert.equal(await kept(true), null);
    assert.equal((await kept(false)).focus.id, 'name');
  });

  it('is handed on once where the page had not come to it: a scrolled box that is not there yet', async () => {
    const first = reloaded(undefined, [], [['list', 420, 0]]);
    await first.load();
    await first.shell({ __frame_hot_capture: true, gen: 2 });
    assert.deepEqual(first.kept().boxes, [['list', 420, 0, true]]);
    const second = reloaded(undefined, [], first.kept().boxes);
    await second.load();
    await second.shell({ __frame_hot_capture: true, gen: 3 });
    assert.equal(second.kept().boxes, undefined);
  });

  it('is not handed on by a page the person has used', async () => {
    const page = reloaded(undefined, [], [['list', 420, 0]]);
    await page.load();
    page.press(page.notes);
    await page.shell({ __frame_hot_capture: true, gen: 2 });
    assert.equal(page.kept().boxes, undefined);
  });
});

describe('a file change while the person composes text with an input method', () => {
  it('waits for the text to be settled, and says so', async () => {
    const page = reloaded(undefined);
    await page.load();
    page.windowFocus();
    page.name.focus();
    page.compose('compositionstart');
    await page.shell({ __frame_hot_capture: true, gen: 2 });
    assert.deepEqual([page.said('__frame_hot_held'), page.said('__frame_hot_state')], [true, false]);
    page.name.value = '名前';
    page.compose('compositionend');
    assert.equal(page.said('__frame_hot_state'), true);
    assert.equal(page.kept().focus.value, '名前');
  });

  it('waits no longer than a second and a half', async () => {
    const page = reloaded(undefined);
    await page.load();
    page.compose('compositionstart');
    await page.shell({ __frame_hot_capture: true, gen: 2 });
    page.waitOver();
    assert.equal(page.said('__frame_hot_state'), true);
  });
});
