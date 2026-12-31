/**
 * What the page's script does with the keyboard and the focus (client/page/*.ts), each part against stand-ins for the
 * window and the document: the focus given back after the person was in the Shell, Tab's way out of a page that keeps
 * it, the Escape the shell hears of, a key pressed before a reload is through, the comma of a phone's number pad, and
 * Safari's focus that does not let go.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

type Fields = Record<string, unknown>;
type Listener = (ev: FakeEvent) => void;

/** An event of the person's, unless `isTrusted` says otherwise; its time is the mocked clock's. */
class FakeEvent {
  readonly type: string;
  target: unknown = null;
  isTrusted = true;
  defaultPrevented = false;
  stopped = false;
  key = '';
  data: string | null = null;
  keyCode = 0;
  repeat = false;
  isComposing = false;
  ctrlKey = false;
  altKey = false;
  shiftKey = false;
  metaKey = false;
  relatedTarget: unknown = null;
  timeStamp = Date.now();
  constructor(type: string, init: Fields = {}) {
    this.type = type;
    Object.assign(this, init);
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopImmediatePropagation(): void {
    this.stopped = true;
  }
  stopPropagation(): void {}
  composedPath(): unknown[] {
    return [this.target];
  }
  getModifierState(): boolean {
    return false;
  }
}

/** Listeners in the order a window calls them: the capturing ones, then the others. */
class Heard {
  private listeners: { type: string; fn: Listener; capture: boolean; once: boolean }[] = [];
  addEventListener = (type: string, fn: Listener, options?: boolean | { capture?: boolean; once?: boolean }): void => {
    const { capture = false, once = false } = typeof options === 'object' ? options : { capture: options };
    this.listeners.push({ type, fn, capture, once });
  };
  removeEventListener = (type: string, fn: Listener): void => {
    this.listeners = this.listeners.filter((l) => l.type !== type || l.fn !== fn);
  };
  fire(ev: FakeEvent, capture?: boolean): FakeEvent {
    const phases = capture === undefined ? [true, false] : [capture];
    for (const phase of phases) {
      for (const l of this.listeners.filter((each) => each.type === ev.type && each.capture === phase)) {
        if (ev.stopped) return ev;
        if (l.once) this.listeners.splice(this.listeners.indexOf(l), 1);
        l.fn(ev);
      }
    }
    return ev;
  }
  clear(): void {
    this.listeners = [];
  }
}

const SHELL = 'http://art-a.localhost:1';
const win = new Heard();
const doc = new Heard();
/** What the page told the shell. */
let said: Fields[] = [];
/** How the window has the focus. */
let windowFocused = false;

class FakeElement extends Heard {
  localName = 'div';
  id = '';
  isConnected = true;
  constructor(localName: string, id = '') {
    super();
    this.localName = localName;
    this.id = id;
  }
  focus(): void {
    page.activeElement = this;
    doc.fire(new FakeEvent('focusin', { target: this }));
  }
  dispatchEvent(ev: FakeEvent): boolean {
    ev.target = this;
    win.fire(ev, true);
    this.fire(ev);
    win.fire(ev, false);
    return !ev.defaultPrevented;
  }
}

/** A number field, with what the browser makes of the text put in it: a point at the end does not show in `value`. */
class NumberField extends FakeElement {
  type = 'number';
  step = '';
  inputMode = 'decimal';
  private text = '';
  constructor() {
    super('input', 'number');
  }
  get value(): string {
    return this.text.endsWith('.') ? this.text.slice(0, -1) : this.text;
  }
  matches(selector: string): boolean {
    return selector === ':focus' && page.activeElement === this;
  }
  insert(text: string): void {
    this.text += text;
  }
}

const body = new FakeElement('body');
const page = {
  body, documentElement: new FakeElement('html'), activeElement: body as FakeElement | null, hidden: false, fullscreenElement: null as unknown, pointerLockElement: null as unknown,
  readyState: 'complete',
  addEventListener: doc.addEventListener, removeEventListener: doc.removeEventListener,
  hasFocus: () => windowFocused,
  exitPointerLock: (): void => void (page.pointerLockElement = null),
  execCommand: (_command: string, _ui: boolean, text: string): boolean => {
    if (page.activeElement instanceof NumberField) page.activeElement.insert(text);
    return true;
  },
};
const parent = { postMessage: (message: Fields): void => void said.push(message) };
const stand: Fields = {
  window: globalThis, parent, frameElement: null, name: '', document: page, __OPEN_ARTIFACTS_FRAME: { shellOrigin: SHELL },
  location: { pathname: '/_f/v1/index.html', hash: '' }, sessionStorage: undefined,
  addEventListener: win.addEventListener, removeEventListener: win.removeEventListener,
  Element: FakeElement, HTMLInputElement: NumberField, KeyboardEvent: FakeEvent, InputEvent: FakeEvent,
  getSelection: () => ({ modify: () => undefined }),
};
for (const [name, value] of Object.entries(stand)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const phone = (navigator: Fields): void => void Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel', userAgent: 'test', language: 'en-US', languages: ['en-US'], ...navigator }, configurable: true, writable: true });
phone({});

const { fromShell } = await import('../src/frame/client/page/frame.ts');
const { giveFocusBack } = await import('../src/frame/client/page/focus-back.ts');
const { openTabWayOut } = await import('../src/frame/client/page/tab-way-out.ts');
const { passEscapeOn } = await import('../src/frame/client/page/escape.ts');
const { typeInto } = await import('../src/frame/client/page/type-on.ts');
const { unhurried } = await import('../src/frame/client/page/scroller-stops.ts');
const { decimalCommaIn, writesDecimalComma } = await import('../src/frame/client/page/decimal-region.ts');
const { commaTypesPoint } = await import('../src/frame/client/page/decimal-point.ts');
const { letGoOfFocusInSafari } = await import('../src/frame/client/page/safari-focus.ts');

const wait = (ms: number): void => mock.timers.tick(ms);
/** What a `setTimeout(fn, 0)` waits for. */
const settle = (): void => wait(1);
const press = (key: string, init: Fields = {}): FakeEvent => {
  const at = page.activeElement ?? body;
  const ev = new FakeEvent('keydown', { key, ...init });
  at.dispatchEvent(ev);
  return ev;
};
const pointer = (type = 'pointerdown'): void => void win.fire(new FakeEvent(type, { target: body }));
/** The browser takes the focus out of the window: the element first, then the window. */
const leaveWindow = (): void => {
  const el = page.activeElement;
  page.activeElement = body;
  windowFocused = false;
  if (el && el !== body) doc.fire(new FakeEvent('focusout', { target: el }));
  win.fire(new FakeEvent('blur', { target: win }));
};
const enterWindow = (): void => {
  windowFocused = true;
  win.fire(new FakeEvent('focus', { target: win }));
};
const active = (): string => page.activeElement?.id || page.activeElement?.localName || '';

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  win.clear();
  doc.clear();
  fromShell.clear();
  said = [];
  windowFocused = true;
  Object.assign(page, { activeElement: body, fullscreenElement: null, pointerLockElement: null });
  phone({});
});
afterEach(() => mock.timers.reset());

describe('the focus the page had when the person went to the Shell', () => {
  const field = new FakeElement('input', 'name');
  const menu = new FakeElement('button', 'menu');
  let waiting: Element | null = null;
  const install = (): (() => void) => {
    waiting = null;
    return giveFocusBack({ wait: (el) => (waiting = el), takesTyping: (el) => el.localName === 'input' });
  };
  const shellReturns = (): void => fromShell.get('__frame_return_focus')?.({ __frame_return_focus: true });

  it('leaves a text field to the window’s next focus, whoever brings it', () => {
    install();
    field.focus();
    leaveWindow();
    assert.equal(waiting, field);
  });

  it('gives a button back only when the shell says the person came back from something of its own', () => {
    install();
    menu.focus();
    leaveWindow();
    enterWindow();
    settle();
    assert.equal(active(), 'body', 'the window alone does not');
    shellReturns();
    assert.equal(active(), 'menu');
    assert.equal(waiting, null);
  });

  it('gives it back when the shell asks before the window has the focus, and not long after', () => {
    install();
    menu.focus();
    leaveWindow();
    shellReturns();
    assert.equal(active(), 'body');
    enterWindow();
    settle();
    assert.equal(active(), 'menu');

    leaveWindow();
    shellReturns();
    wait(1001);
    enterWindow();
    settle();
    assert.equal(active(), 'body');
  });

  it('gives nothing back once the person used the page, or the shell keeps the keyboard', () => {
    const forget = install();
    const back = (between: () => void): string => {
      menu.focus();
      leaveWindow();
      between();
      enterWindow();
      shellReturns();
      settle();
      return active();
    };
    assert.equal(back(() => press('x')), 'body');
    assert.equal(back(() => pointer()), 'body');
    pointer('pointerup');
    assert.equal(back(forget), 'body');
    assert.equal(back(() => undefined), 'menu');
  });

  it('remembers nothing the page itself let go of, nor a frame in the page', () => {
    install();
    menu.focus();
    page.activeElement = body;
    doc.fire(new FakeEvent('focusout', { target: menu }));
    wait(251);
    leaveWindow();
    enterWindow();
    shellReturns();
    assert.equal(active(), 'body', 'a button left a while before the window');

    new FakeElement('iframe', 'inner').focus();
    leaveWindow();
    enterWindow();
    shellReturns();
    assert.equal(active(), 'body');
  });
});

describe('the way out of a page that keeps Tab', () => {
  /** The page handles Tab itself, as an editor that indents does. */
  const pageKeepsTab = (): void => win.addEventListener('keydown', (ev) => ev.key === 'Tab' && ev.preventDefault());
  const told = (): boolean => said.some((m) => m.__frame_embed_escape === true);
  const keys = (names: string): void => {
    for (const key of names.split(' ')) press(key.replace('+', ''), { shiftKey: key.startsWith('+') });
    settle();
  };

  for (const [names, out] of [
    ['Tab', false], ['Escape Tab', false], ['Escape a Escape Tab', false], ['Escape Escape a Tab', false],
    ['Escape Escape Tab', true], ['Escape Shift Escape +Tab', true],
  ] as const) {
    it(`${names} ${out ? 'leaves the page' : 'stays in it'}`, () => {
      openTabWayOut();
      pageKeepsTab();
      keys(names);
      assert.equal(told(), out);
    });
  }

  it('is not needed where Tab works', () => {
    openTabWayOut();
    keys('Escape Escape Tab');
    assert.equal(told(), false);
  });

  it('counts a page that moves the focus itself, for as long as it does', () => {
    const { mayTakeFocus } = openTabWayOut();
    press('Tab');
    assert.equal(mayTakeFocus(), true, 'the page moves the focus with Tab');
    keys('Escape Escape Tab');
    assert.equal(told(), true);

    said = [];
    leaveWindow();
    enterWindow();
    press('Tab');
    wait(600);
    mayTakeFocus();
    keys('Escape Escape Tab');
    assert.equal(told(), false, 'a focus() much later is not the key’s doing');
  });

  it('keeps the page’s scripts from the focus once the person left, until they come back', () => {
    const { leave, mayTakeFocus } = openTabWayOut();
    pageKeepsTab();
    for (const goOut of [() => keys('Escape Escape Tab'), leave]) {
      goOut();
      leaveWindow();
      assert.equal(mayTakeFocus(), false);
      enterWindow();
      assert.equal(mayTakeFocus(), true);
    }

    leaveWindow();
    assert.equal(mayTakeFocus(), true, 'a window left any other way');
  });
});

describe('an Escape the page made nothing of', () => {
  const told = (): number => said.filter((m) => m.__frame_escape === true).length;

  it('goes to the shell once every listener of the page has run', () => {
    passEscapeOn(() => false);
    press('Escape');
    assert.equal(told(), 0);
    settle();
    assert.equal(told(), 1);
    press('Enter');
    settle();
    assert.equal(told(), 1);
  });

  it('stays the page’s when it is used, held, composing, with a modifier, a script’s, or answered where it was pressed', () => {
    let answered = false;
    passEscapeOn(() => answered);
    const late: Listener = (ev) => ev.preventDefault();
    win.addEventListener('keydown', late);
    press('Escape');
    settle();
    win.removeEventListener('keydown', late);
    for (const init of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { metaKey: true }, { isTrusted: false }]) press('Escape', init);
    answered = true;
    press('Escape');
    settle();
    assert.equal(told(), 0);
  });

  it('gives back a pointer the page holds, and does nothing else', () => {
    passEscapeOn(() => false);
    page.pointerLockElement = body;
    let heard = 0;
    win.addEventListener('keydown', () => heard++);
    const ev = press('Escape');
    settle();
    assert.deepEqual([page.pointerLockElement, ev.defaultPrevented, heard, told()], [null, true, 0, 0]);
  });
});

describe('a key pressed before a reload gave the focus back', () => {
  const field = new FakeElement('input', 'name');
  /** Sends the window's key through `typeInto`, and says which keys the field heard. */
  const pressAt = (init: Fields, giveFocus: () => void): { took: boolean; field: string[]; prevented: boolean } => {
    const heard: string[] = [];
    const note: Listener = (ev) => void heard.push(ev.key);
    field.addEventListener('keydown', note);
    let took = false;
    const first = (ev: KeyboardEvent): void => {
      removeEventListener('keydown', first, true);
      took = typeInto(ev, giveFocus);
    };
    addEventListener('keydown', first, true);
    const ev = win.fire(new FakeEvent('keydown', { target: body, ...init }));
    field.removeEventListener('keydown', note);
    return { took, field: heard, prevented: ev.defaultPrevented };
  };

  it('is typed in the field that gets the focus for it, unless the page refuses it there', () => {
    assert.deepEqual(pressAt({ key: 'h' }, () => field.focus()), { took: true, field: ['h'], prevented: false });
    page.activeElement = body;
    const refuse: Listener = (ev) => ev.preventDefault();
    field.addEventListener('keydown', refuse);
    assert.equal(pressAt({ key: 'h' }, () => field.focus()).prevented, true);
    field.removeEventListener('keydown', refuse);
  });

  it('is left alone when something has the focus, nothing gets it, a script sent it, or it is Escape', () => {
    const none = { took: false, field: [], prevented: false };
    assert.deepEqual(pressAt({ key: 'h' }, () => undefined), none);
    assert.deepEqual(pressAt({ key: 'h', isTrusted: false }, () => field.focus()), none);
    assert.deepEqual(pressAt({ key: 'Escape' }, () => field.focus()), none);
    page.activeElement = new FakeElement('button');
    assert.deepEqual(pressAt({ key: 'h' }, () => field.focus()), none);
  });
});

describe('looking over the whole page', () => {
  it('waits 250 ms, once for many changes, and longer after a look that took long', () => {
    let looks = 0;
    let takes = 0;
    const later = unhurried(() => {
      looks++;
      // The clock moves while it looks.
      mock.timers.setTime(Date.now() + takes);
    });
    later();
    later();
    wait(249);
    assert.equal(looks, 0);
    wait(1);
    assert.equal(looks, 1);
    takes = 50;
    later();
    wait(250);
    assert.equal(looks, 2);
    later();
    wait(999);
    assert.equal(looks, 2, '20 times the 50 ms the last one took');
    wait(1);
    assert.equal(looks, 3);
  });
});

describe('how numbers are written where a phone is', () => {
  const comma = (zone: string, ...languages: string[]): boolean | null => decimalCommaIn(zone, languages)(Infinity);

  it('goes by the time zone’s region', () => {
    for (const zone of ['Europe/Berlin', 'Europe/Paris', 'America/Sao_Paulo', 'Asia/Jakarta', 'America/Asuncion']) assert.equal(comma(zone), true, zone);
    for (const zone of ['America/New_York', 'Europe/London', 'Asia/Tokyo', 'Asia/Shanghai', 'America/Mexico_City']) assert.equal(comma(zone), false, zone);
  });

  it('knows a zone by its new name and its old one, and none for a zone no region has', () => {
    for (const zone of ['Europe/Kyiv', 'Europe/Kiev', 'Asia/Ho_Chi_Minh', 'Asia/Saigon', 'America/Argentina/Buenos_Aires', 'America/Buenos_Aires']) assert.equal(comma(zone), true, zone);
    assert.equal(comma('UTC'), false);
    assert.equal(comma('Nowhere/Atlantis', 'de-DE'), false);
  });

  it('looks at the regions of the person’s own languages first, a few at a time', () => {
    const look = decimalCommaIn('Europe/Berlin', ['en-US', 'de-DE', 'not a tag']);
    assert.equal(look(1), null);
    assert.equal(look(1), true);
    assert.equal(decimalCommaIn('Europe/Berlin', [])(20), null);
  });

  it('reads how a language writes them', () => assert.deepEqual([writesDecimalComma('de-DE'), writesDecimalComma('en-US')], [true, false]));
});

describe('the comma of a phone’s number pad', () => {
  const { TZ } = process.env;
  afterEach(() => {
    if (TZ === undefined) delete process.env.TZ;
    else process.env.TZ = TZ;
  });
  const GERMAN = { language: 'de-DE', languages: ['en-US', 'de-DE'] };

  describe('on an iPhone', () => {
    /** 1 , 5 on the pad, where the browser makes nothing of the comma. */
    const type = (over: Partial<NumberField> = {}, { up = 0, key = {}, data = '' }: { up?: number; key?: Fields; data?: string } = {}): string => {
      win.clear();
      process.env.TZ = 'Europe/Berlin';
      phone({ platform: 'iPhone', ...GERMAN });
      commaTypesPoint();
      const field = Object.assign(new NumberField(), over);
      field.focus();
      field.insert('1');
      press(',', key);
      field.dispatchEvent(new FakeEvent('beforeinput', { data }));
      wait(up);
      field.dispatchEvent(new FakeEvent('keyup', { key: ',' }));
      field.insert('5');
      return field.value;
    };

    it('types the point', () => assert.equal(type(), '1.5'));
    it('types nothing in a field of whole numbers', () => {
      assert.equal(type({ inputMode: 'numeric' }), '15');
      assert.equal(type({ step: '1' }), '15');
    });
    it('types nothing for a comma the browser took, one held down, or one of a real keyboard', () => {
      assert.equal(type({}, { data: ',' }), '15');
      assert.equal(type({}, { key: { repeat: true } }), '15');
      assert.equal(type({}, { up: 2 }), '15');
    });
  });

  describe('in an Android app', () => {
    const type = ({ zone = 'Europe/Berlin', event = 'textInput', page: listens, over = {} }: { zone?: string; event?: string; page?: Listener; over?: Partial<NumberField> } = {}): string => {
      win.clear();
      process.env.TZ = zone;
      phone({ platform: 'Linux armv8l', userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel; wv) Chrome/140', ...GERMAN });
      if (listens) win.addEventListener('beforeinput', listens, true);
      commaTypesPoint();
      const field = Object.assign(new NumberField(), over);
      field.focus();
      field.insert('1');
      field.dispatchEvent(new FakeEvent(event, { data: ',' }));
      field.insert('5');
      return field.value;
    };

    it('types the point for a comma the browser drops, or the page refuses', () => {
      assert.equal(type(), '1.5');
      assert.equal(type({ event: 'beforeinput', page: (ev) => ev.data === ',' && ev.preventDefault() }), '1.5');
    });
    it('leaves a comma that may still be typed, and a page that refuses the point too', () => {
      assert.equal(type({ event: 'beforeinput' }), '15');
      assert.equal(type({ page: (ev) => ev.preventDefault() }), '15');
    });
    it('types nothing in a field of whole numbers, or where numbers have a point', () => {
      assert.equal(type({ over: { step: '1' } }), '15');
      assert.equal(type({ zone: 'America/New_York' }), '15');
    });
  });
});

describe('Safari, whose frame keeps the keyboard after its window lost the focus', () => {
  const SAFARI = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15', vendor: 'Apple Computer, Inc.' };
  /** What went into the document and out of it. */
  let moved: string[] = [];
  /** The focus events the page's own listeners heard. */
  let heard: string[] = [];

  /** An element the page script makes: an arrow key in the first radio button gives the second one the focus, as Safari does. */
  const make = (localName: string): FakeElement => {
    const radios: FakeElement[] = [];
    return Object.assign(new FakeElement(localName), {
      attachShadow: () => ({ append: (radio: FakeElement) => radios.push(radio), elementsFromPoint: () => radios }),
      getBoundingClientRect: () => ({ left: 0, right: 10, top: 0, bottom: 10 }),
      click(this: FakeElement): void {
        this.fire(new FakeEvent('click', { target: this }));
      },
      remove(this: FakeElement): void {
        if (this.isConnected) moved.push(`removed ${localName}`);
        this.isConnected = false;
      },
      dispatchEvent: (ev: FakeEvent): boolean => {
        if (ev.type === 'keydown') win.fire(new FakeEvent('focusin', { target: host }));
        return true;
      },
    });
  };
  let host: FakeElement | null = null;
  const start = (navigator: Fields = SAFARI): void => {
    moved = [];
    heard = [];
    phone(navigator);
    Object.assign(globalThis, { CSS: { supports: () => false } });
    Object.assign(body, { matches: () => false });
    Object.assign(page.documentElement, {
      prepend: (el: FakeElement): void => {
        host = el;
        moved.push(`added ${el.localName}`);
      },
    });
    Object.assign(page, { createElement: make, querySelectorAll: () => [], defaultView: { CSSStyleSheet: class { replaceSync(): void {} } } });
    letGoOfFocusInSafari();
    for (const type of ['focusin', 'focusout']) win.addEventListener(type, () => heard.push(type));
  };
  const blur = (): void => {
    windowFocused = false;
    win.fire(new FakeEvent('blur', { target: win }));
  };

  it('puts the focus through an element of its own, which the page hears nothing of', () => {
    start();
    blur();
    assert.deepEqual(moved, []);
    settle();
    assert.deepEqual([moved, heard], [['added span', 'removed span'], []]);
  });

  it('does so at once when the person left with Tab', () => {
    start();
    press('Tab');
    blur();
    assert.deepEqual(moved, ['added span', 'removed span']);
  });

  it('does nothing when another app came to the front, a field has the focus, or the window has it again', () => {
    start();
    press('Tab', { metaKey: true });
    blur();
    settle();
    assert.deepEqual(moved, [], 'Command and Tab is the system’s');

    start();
    page.activeElement = new FakeElement('input');
    blur();
    settle();
    assert.deepEqual(moved, []);

    page.activeElement = body;
    blur();
    windowFocused = true;
    settle();
    assert.deepEqual(moved, []);
  });

  it('does nothing in an older Safari or another browser', () => {
    for (const navigator of [{ ...SAFARI, userAgent: SAFARI.userAgent.replace('27.0', '26.4') }, { ...SAFARI, vendor: 'Google Inc.' }]) {
      win.clear();
      start(navigator);
      blur();
      settle();
      assert.deepEqual(moved, []);
    }
  });
});
