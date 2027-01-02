/**
 * `embed` in the frame runtime, run in a vm against a small fake window and DOM. The namespace is there only with the
 * grant, and starts nothing until it is used. The embedded side: its input from init and from the inner shell, its
 * listeners, the height it reports (and when it stops), and what it emits. The embedding side: the call checked, the
 * `resolve` it asks, the frame and footer it draws in a closed shadow root, the statuses the answers give, the host
 * messages it trades with the framed Shell (from that window and origin only), the 30-second wait for its hello, which
 * ones run when there are many, `update` and `remove`. On a site, where the inner shell answers a key: the placeholder it draws instead,
 * what it tells the inner shell (show, place, drop), and what the Shell's events through it do.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import vm from 'node:vm';
import { MAX_EMBED_EMIT_BYTES, MAX_EMBED_HEIGHT, MAX_EMBED_INPUT_BYTES } from '@openartifactsai/protocol';
import { clientScriptFromSource } from '../src/frame/local.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
type Listener = (event: Any) => void;

const RUNTIME = clientScriptFromSource(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'runtime.ts'));
const SHELL = 'http://127.0.0.1:1';
const OUTER = 'http://127.0.0.1:4801';
const FRAME_URL = `${OUTER}/a/art_b?toolbar=0&ask=0&open_artifacts_embed=1&open_artifacts_card=read#totals`;
const DECK = { id: 'art_b', type: 'data', title: 'Sales', url: FRAME_URL, open: `${OUTER}/a/art_b#totals` };

const plain = (value: unknown): Any => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/** What the runtime writes to a frame's window. */
interface FrameWindow { postMessage(message: unknown, target: string): void; sent: { message: Any; target: string }[] }

class FakeShadow {
  children: FakeElement[] = [];
  readonly mode: string;
  readonly host: FakeElement;
  activeElement: FakeElement | null = null;
  fullscreenElement: FakeElement | null = null;
  constructor(mode: string, host: FakeElement) {
    this.mode = mode;
    this.host = host;
  }
  moveBefore(node: FakeElement): void {
    node.remove();
    this.append(node);
  }
  append(...nodes: FakeElement[]): void {
    for (const node of nodes) this.adopt(node);
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const node of nodes) this.adopt(node);
    this.children = [...nodes];
  }
  private adopt(node: FakeElement): void {
    node.parentElement = null;
    node.parentNode = this;
  }
}

/** Just enough of an element for what the runtime does with one. */
class FakeElement {
  readonly nodeType = 1;
  readonly tagName: string;
  className = '';
  textContent = '';
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  listeners = new Map<string, Listener[]>();
  shadow: FakeShadow | null = null;
  shadows = 0;
  canHoldShadow = true;
  background = 'rgba(0, 0, 0, 0)';
  /** Its border box in the viewport, and what `getComputedStyle` and the scrolling properties give. */
  left = 0;
  top = 0;
  width = 0;
  height = 0;
  clientLeft = 0;
  clientTop = 0;
  clientWidth = 0;
  clientHeight = 0;
  scrollTop = 0;
  scrollLeft = 0;
  scrollWidth = 0;
  scrollHeight = 0;
  overflowX = 'visible';
  overflowY = 'visible';
  position = 'static';
  visible = true;
  parentNode: FakeElement | FakeShadow | null = null;
  /** What `scrollBy` was asked. */
  scrolled: Any[] = [];
  contentWindow: FrameWindow | null = null;
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    if (tag === 'iframe') {
      const sent: FrameWindow['sent'] = [];
      this.contentWindow = { sent, postMessage: (message, target) => void sent.push({ message: plain(message), target }) };
    }
  }
  setAttribute(name: string, value: unknown): void {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  appendChild(node: FakeElement): void {
    this.append(node);
  }
  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      node.parentNode = this;
      this.children.push(node);
    }
  }
  addEventListener(name: string, fn: Listener): void {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]);
  }
  dispatch(name: string): void {
    for (const fn of this.listeners.get(name) ?? []) fn({ type: name });
  }
  attachShadow(init: { mode: string }): FakeShadow {
    if (!this.canHoldShadow || this.shadow) throw new Error('NotSupportedError: this element cannot hold a shadow root.');
    this.shadows++;
    this.shadow = new FakeShadow(init.mode, this);
    return this.shadow;
  }
  getBoundingClientRect(): Any {
    const { left, top, width, height } = this;
    return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height };
  }
  checkVisibility(): boolean {
    return this.visible;
  }
  scrollBy(options: unknown): void {
    this.scrolled.push(plain(options));
  }
  inert = false;
  isConnected = true;
  offsetWidth = 0;
  offsetHeight = 0;
  /** A focus it does not give back. */
  holdsFocus = false;
  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  getRootNode(): FakeElement | FakeShadow {
    let node: FakeElement | FakeShadow = this;
    while (node instanceof FakeElement && node.parentNode) node = node.parentNode;
    return node;
  }
  closest(selector: string): FakeElement | null {
    if (selector !== '[inert]') throw new Error(`closest(${selector}) is not faked`);
    for (let el: FakeElement | null = this; el; el = el.parentElement) if (el.inert) return el;
    return null;
  }
  blur(): void {
    const root = this.getRootNode();
    if (root instanceof FakeShadow && !this.holdsFocus) root.activeElement = null;
  }
  dispatchEvent(event: { type: string }): void {
    for (const fn of this.listeners.get(event.type) ?? []) fn(event);
  }
  remove(): void {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter((n) => n !== this);
    this.parentNode = null;
    this.parentElement = null;
  }
  /** Places its border box. */
  at(left: number, top: number, width: number, height: number): this {
    Object.assign(this, { left, top, width, height });
    return this;
  }
  /** Clips its overflow, with its padding box (no border here) where its border box is. */
  clips(overflow = 'hidden'): this {
    Object.assign(this, { overflowX: overflow, overflowY: overflow, clientWidth: this.width, clientHeight: this.height });
    return this;
  }
}

/** Every element under a root, depth first. */
function nodes(root: { children: FakeElement[] } | null): FakeElement[] {
  const out: FakeElement[] = [];
  for (const child of root?.children ?? []) out.push(child, ...nodes(child));
  return out;
}
const byClass = (root: { children: FakeElement[] } | null, name: string): FakeElement | undefined => nodes(root).find((n) => n.className === name);
const frameOf = (el: FakeElement): FakeElement | undefined => nodes(el.shadow).find((n) => n.tagName === 'IFRAME');
/** What the shadow root holds, by tag (and class). */
const shape = (el: FakeElement): string[] => (el.shadow?.children ?? []).map((n) => n.tagName.toLowerCase() + (n.className ? `.${n.className}` : ''));

class FakeResizeObserver {
  static made: FakeResizeObserver[] = [];
  targets: unknown[] = [];
  readonly callback: () => void;
  constructor(callback: () => void) {
    this.callback = callback;
    FakeResizeObserver.made.push(this);
  }
  observe(target: unknown): void {
    this.targets.push(target);
  }
  disconnect(): void {
    this.targets = [];
  }
}

interface Page {
  win: Record<string, Any>;
  /** What the page posted to its inner shell, as plain data, with the options it was posted with. */
  sent: { message: Any; options: Any }[];
  errors: unknown[][];
  html: FakeElement;
  body: FakeElement;
  listeners: Map<string, Set<Listener>>;
  /** A message to the page's window. */
  receive(data: unknown, from?: { source?: unknown; origin?: string }): void;
  /** A message from the inner shell. */
  shell(data: Record<string, unknown>): void;
  /** Runs the animation frames asked for so far. */
  frames(): void;
  /** Fires an event at the page's window or its document. */
  fire(name: string, event?: Record<string, unknown>): void;
  /** The page's mutation observers hear a change. */
  mutate(): void;
  /** The elements the page watches against the view are now near it, or not. */
  see(near: boolean, ...els: FakeElement[]): void;
  /** The tab's storage. */
  storage: Map<string, string>;
  /** How many animation frames are asked for now. */
  pendingFrames(): number;
  /** The `embed.resolve` calls posted, as plain data. */
  resolves(): Any[];
  /** Answers the last `embed.resolve` call. */
  answer(reply: { result?: unknown; error?: unknown }): void;
  embed: Any;
}

const pages: Page[] = [];

function page(opts: { grants?: string[]; capabilities?: Record<string, unknown>; init?: Record<string, unknown> | false; dark?: boolean; observeIntersections?: boolean; storage?: Map<string, string> } = {}): Page {
  const storage = opts.storage ?? new Map<string, string>();
  const mutations: (() => void)[] = [];
  let viewWatch: { callback(entries: { target: unknown; isIntersecting: boolean }[]): void } | null = null;
  const sent: Page['sent'] = [];
  const errors: unknown[][] = [];
  const listeners = new Map<string, Set<Listener>>();
  const animation: (() => void)[] = [];
  const parent = { postMessage: (message: unknown, options: unknown) => void sent.push({ message: plain(message), options: plain(options) }) };
  const html = new FakeElement('html');
  const body = new FakeElement('body');
  html.append(body);
  // The viewport, less its scroll bars.
  html.clientWidth = 1000;
  html.clientHeight = 700;
  const noop = (): void => undefined;
  const grants = opts.grants ?? ['artifact', 'embed'];
  const win: Record<string, Any> = {
    __OPEN_ARTIFACTS_FRAME: { shellOrigin: SHELL, id: 'art_a', grants, stubs: [], contract: '0.2.92' },
    parent,
    location: { pathname: '/_f/abc/' },
    document: {
      readyState: 'complete', compatMode: 'CSS1Compat', documentElement: html, body, scrollingElement: html, head: new FakeElement('head'),
      createElement: (tag: string) => new FakeElement(tag), addEventListener: (name: string, fn: Listener) => win.addEventListener(name, fn), removeEventListener: noop, querySelectorAll: () => [],
    },
    innerWidth: 1015,
    innerHeight: 715,
    addEventListener: (name: string, fn: Listener) => void (listeners.get(name) ?? listeners.set(name, new Set()).get(name)!).add(fn),
    removeEventListener: (name: string, fn: Listener) => void listeners.get(name)?.delete(fn),
    Element: FakeElement,
    ShadowRoot: FakeShadow,
    Event,
    MutationObserver: class {
      constructor(callback: () => void) {
        mutations.push(callback);
      }
      observe(): void {}
      disconnect(): void {}
    },
    sessionStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value) },
    ResizeObserver: FakeResizeObserver,
    getComputedStyle: (el: FakeElement) => ({
      backgroundColor: el.background, overflowX: el.overflowX, overflowY: el.overflowY,
      overflow: el.overflowX === el.overflowY ? el.overflowX : `${el.overflowX} ${el.overflowY}`, position: el.position, getPropertyValue: () => '',
    }),
    matchMedia: (query: string) => ({ matches: query === '(prefers-color-scheme: dark)' && opts.dark === true }),
    requestAnimationFrame: (fn: () => void) => animation.push(fn),
    navigator: {},
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    queueMicrotask,
    AbortController,
    URL,
    Blob,
    MessageChannel,
    structuredClone,
    // Looked up at each call, so mocked timers reach the page too; unref'd, so an embed left loading does not keep the
    // test process waiting out its 30 seconds.
    setTimeout: (...args: Parameters<typeof setTimeout>) => {
      const timer = setTimeout(...args);
      (timer as { unref?: () => void }).unref?.();
      return timer;
    },
    clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
    setInterval: (...args: Parameters<typeof setInterval>) => {
      const timer = setInterval(...args);
      (timer as { unref?: () => void }).unref?.();
      return timer;
    },
    clearInterval: (t: ReturnType<typeof setInterval>) => clearInterval(t),
    console: { log: noop, info: noop, debug: noop, warn: noop, error: (...args: unknown[]) => void errors.push(args) },
  };
  if (opts.observeIntersections) {
    win.IntersectionObserver = class {
      static last: Any;
      readonly callback: (entries: { target?: unknown; isIntersecting: boolean }[]) => void;
      target: unknown = null;
      constructor(callback: (entries: { target?: unknown; isIntersecting: boolean }[]) => void, options?: { rootMargin?: string }) {
        this.callback = callback;
        // The one that watches how near the elements are has a margin.
        if (options?.rootMargin) viewWatch = this;
        else win.IntersectionObserver.last = this;
      }
      observe(target: unknown): void {
        this.target = target;
      }
      unobserve(): void {}
      disconnect(): void {}
    };
  }
  win.window = win;
  win.self = win;
  // The clock mocked timers move too.
  Object.defineProperty(win, 'Date', { get: () => Date });
  vm.runInContext(RUNTIME, vm.createContext(win));
  const receive = (data: unknown, from: { source?: unknown; origin?: string } = {}): void => {
    for (const fn of [...(listeners.get('message') ?? [])]) fn({ data, source: from.source ?? null, origin: from.origin ?? '' });
  };
  const resolves = (): Any[] => sent.map((s) => s.message).filter((m) => m && m.__frame_cap === true && m.cap === 'embed' && m.method === 'resolve');
  const p: Page = {
    win,
    sent,
    errors,
    html,
    body,
    listeners,
    receive,
    shell: (data) => receive(data, { source: parent, origin: SHELL }),
    frames: () => {
      for (const fn of animation.splice(0)) fn();
    },
    fire: (name, event = {}) => {
      for (const fn of [...(listeners.get(name) ?? [])]) fn(event);
    },
    mutate: () => {
      for (const fn of mutations) fn();
    },
    see: (near, ...els) => viewWatch?.callback(els.map((target) => ({ target, isIntersecting: near }))),
    storage,
    pendingFrames: () => animation.length,
    resolves,
    answer: (reply) => {
      const last = resolves().at(-1);
      assert.ok(last, 'a resolve call was posted');
      p.shell({ __frame_cap_r: true, id: last.id, ...reply });
    },
    embed: win.openArtifacts.embed,
  };
  pages.push(p);
  // `init: false`: the inner shell has not answered yet.
  if (opts.init !== false) p.shell({ __frame_init: { capabilities: opts.capabilities ?? Object.fromEntries(grants.map((g) => [g, {}])), brokerGen: 1, client: 'c1', ...opts.init } });
  return p;
}

/** A few turns of the event loop: promises settle, calls leave. */
async function turns(n = 6): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}

/** An element in the page's body. */
function element(p: Page, background?: string): FakeElement {
  const el = new FakeElement('div');
  if (background) el.background = background;
  p.body.append(el);
  return el;
}

/** Renders, waits for the resolve call, answers it, and returns the view. */
async function rendered(p: Page, el: unknown, call: unknown, reply: { result?: unknown; error?: unknown } = { result: DECK }): Promise<Any> {
  const view = p.embed.render(el, call);
  await turns();
  p.answer(reply);
  return view;
}

/** A message from an embed's frame (its window and origin unless told otherwise). */
function fromFrame(p: Page, el: FakeElement, data: unknown, from: { source?: unknown; origin?: string } = {}): void {
  const frame = frameOf(el);
  assert.ok(frame, 'the element shows a frame');
  p.receive(data, { source: from.source ?? frame.contentWindow, origin: from.origin ?? OUTER });
}

/** What a frame's window got, by kind. */
const toFrame = (el: FakeElement, kind: string): Any[] => (frameOf(el)?.contentWindow?.sent ?? []).filter((s) => s.message.openArtifacts === kind);

async function outcome(run: () => unknown): Promise<{ ok: true; value: Any } | { ok: false; code: string }> {
  try {
    return { ok: true, value: plain(await run()) };
  } catch (error) {
    return { ok: false, code: (error as { code: string }).code };
  }
}

afterEach(() => {
  FakeResizeObserver.made = [];
  for (const p of pages.splice(0)) for (const fn of p.listeners.get('pagehide') ?? []) fn({ persisted: false });
});

describe('use("embed")', () => {
  it('is null without the grant', async () => {
    const p = page({ grants: ['artifact'] });
    assert.equal(await p.win.openArtifacts.use('embed'), null);
    assert.equal(p.win.openArtifacts.embed, undefined);
  });

  it('is the granted namespace, and starts nothing until a page uses it or is embedded', async () => {
    const p = page();
    const before = p.listeners.get('message')?.size;
    const embed = await p.win.openArtifacts.use('embed');
    assert.equal(embed, p.embed);
    assert.ok(Object.isFrozen(embed));
    assert.deepEqual(Object.keys(embed).sort(), ['embedded', 'emit', 'fit', 'host', 'input', 'onInput', 'render']);
    assert.equal(embed.embedded, false);
    assert.equal(embed.input(), null);
    embed.fit(true);
    assert.equal(embed.emit({ total: 42 }), false, 'nothing embeds this page');
    assert.equal(p.listeners.get('message')?.size, before, 'no listener of its own yet');
    assert.equal(FakeResizeObserver.made.length, 0, 'no height is watched');
    assert.equal(p.sent.filter((s) => s.message.__frame_embed_size || s.message.__frame_embed_emit).length, 0);
  });
});

describe('embed, in an embedded page', () => {
  const embeddedPage = (input: unknown = null): Page => page({ init: { embed: { embedded: true, input } } });

  it('hears its input from init, then each change from the inner shell, and from nowhere else', async () => {
    const p = embeddedPage({ region: 'EU' });
    const heard: unknown[] = [];
    const late: unknown[] = [];
    assert.equal(p.embed.embedded, true);
    assert.deepEqual(plain(p.embed.input()), { region: 'EU' });
    // A copy each time: the page cannot change what it was given.
    p.embed.input().region = 'changed';
    assert.deepEqual(plain(p.embed.input()), { region: 'EU' });

    p.embed.onInput((input: unknown) => heard.push(plain(input)));
    p.embed.onInput(() => {
      throw new Error('a listener that throws');
    });
    const stop = p.embed.onInput((input: unknown) => late.push(plain(input)));
    await turns(1);
    assert.deepEqual(heard, [{ region: 'EU' }], 'a listener hears the input the page has, once');
    assert.equal(p.errors.length, 1);
    assert.match(String(p.errors[0]![0]), /onInput listener threw/);

    p.shell({ __frame_embed_input: true, input: { region: 'EU' } });
    assert.equal(heard.length, 1, 'the same input again is no change');
    stop();
    p.shell({ __frame_embed_input: true, input: { region: 'US' } });
    p.receive({ __frame_embed_input: true, input: { region: 'XX' } }, { source: {}, origin: SHELL });
    p.receive({ __frame_embed_input: true, input: { region: 'XX' } }, { source: p.win.parent, origin: OUTER });
    assert.deepEqual(heard, [{ region: 'EU' }, { region: 'US' }]);
    assert.deepEqual(late, [{ region: 'EU' }], 'a listener stopped hears nothing more');
    assert.deepEqual(plain(p.embed.input()), { region: 'US' });
    assert.throws(() => p.embed.onInput('not a function'), (e: Any) => e.code === 'invalid_argument');
  });

  it('a listener added before init hears the first input from init; a page not embedded takes none', async () => {
    const p = page({ init: false });
    const heard: unknown[] = [];
    // Before init only the direct property is there (use() waits for init).
    p.embed.onInput((input: unknown) => heard.push(plain(input)));
    assert.equal(p.embed.embedded, false);
    p.shell({ __frame_init: { capabilities: { artifact: {}, embed: {} }, brokerGen: 1, client: 'c1', embed: { embedded: true, input: { first: 1 } } } });
    await turns(1);
    assert.deepEqual(heard, [{ first: 1 }], 'once');
    assert.equal(p.embed.embedded, true);

    const alone = page({ init: { embed: { embedded: false, input: { ignored: true } } } });
    assert.equal(alone.embed.embedded, false, 'embedded: false is not embedded');
    assert.equal(alone.embed.input(), null);
    alone.shell({ __frame_embed_input: true, input: { region: 'EU' } });
    assert.equal(alone.embed.input(), null, 'a page that is not embedded takes no input');
    assert.equal(FakeResizeObserver.made.length, 0, 'neither watches its height: one has an input, the other is not embedded');
  });

  it('measures a card without giving it access to embed messages or input', () => {
    const p = page({ init: { measureCard: true } });
    assert.equal(p.embed.embedded, false);
    assert.equal(p.embed.emit({ test: true }), false);
    assert.equal(p.embed.input(), null);
    p.html.height = 190;
    p.frames();
    const sizes = p.sent.filter(s => s.message.__frame_embed_size).map(s => s.message.height);
    assert.deepEqual(sizes, [190]);
  });

  it('does not grow without end with a page that is always higher than its window', () => {
    /** The heights asked for by a page of `window + around` px, in a frame that takes each one. */
    const asked = (around: number): unknown[] => {
      const p = page({ init: { measureCard: true } });
      p.win.innerHeight = 480;
      p.win.getComputedStyle = () => ({ height: `${p.win.innerHeight}px`, minHeight: '0px' });
      const sizes = (): unknown[] => p.sent.filter((s) => s.message.__frame_embed_size).map((s) => s.message.height);
      for (let i = 0; i < 12; i++) {
        p.win.innerHeight = sizes().at(-1) ?? 480;
        p.html.height = p.win.innerHeight + around;
        for (const fn of [...(p.listeners.get('resize') ?? [])]) fn({ type: 'resize' });
        FakeResizeObserver.made.at(-1)!.callback();
        p.frames();
      }
      return sizes();
    };
    assert.deepEqual(asked(0), [480]);
    assert.deepEqual(asked(48), [528], 'margins around a part as high as the window');
    assert.deepEqual(asked(160), [640, 800, null], 'more than margins: the page has no height of its own');
  });

  it('reports its height without input, and with input only after fit(true); fit(false) hands the height back', () => {
    const p = embeddedPage(null);
    const sizes = (): unknown[] => p.sent.filter((s) => s.message.__frame_embed_size === true).map((s) => s.message.height);
    const observer = FakeResizeObserver.made[0]!;
    assert.ok(observer, 'the root is watched');
    assert.deepEqual(observer.targets, [p.html]);
    p.html.height = 612.3;
    p.frames();
    assert.deepEqual(sizes(), [613]);
    // Two changes in one frame: one report, of the height then.
    p.html.height = 700;
    observer.callback();
    p.html.height = 720.2;
    observer.callback();
    p.frames();
    assert.deepEqual(sizes(), [613, 721]);
    p.html.height = 720.6;
    observer.callback();
    p.frames();
    assert.deepEqual(sizes(), [613, 721], 'less than a pixel is no change');
    p.html.height = MAX_EMBED_HEIGHT * 2;
    observer.callback();
    p.frames();
    assert.deepEqual(sizes(), [613, 721, MAX_EMBED_HEIGHT], 'held to the most the protocol carries');

    // An input: the embed keeps its own height unless the page fits.
    p.shell({ __frame_embed_input: true, input: { region: 'EU' } });
    assert.deepEqual(sizes(), [613, 721, MAX_EMBED_HEIGHT, null]);
    assert.deepEqual(observer.targets, [], 'no longer watched');
    p.html.height = 300;
    observer.callback();
    p.frames();
    assert.equal(sizes().length, 4);
    p.embed.fit(true);
    p.frames();
    assert.deepEqual(sizes().slice(4), [300]);
    p.embed.fit(false);
    p.embed.fit(false);
    assert.deepEqual(sizes().slice(4), [300, null], 'null once');
    assert.throws(() => p.embed.fit('yes'), (e: Any) => e.code === 'invalid_argument');
  });

  it('names the page that shows it, when its Shell says which', () => {
    assert.deepEqual(plain(page({ init: { embed: { embedded: true, input: null, host: 'art_a' } } }).embed.host()), { id: 'art_a' });
    assert.equal(embeddedPage().embed.host(), null);
    assert.equal(page().embed.host(), null);
  });

  it('reports the height the page gives fit(), and none after fit(false), without input too', () => {
    const p = embeddedPage(null);
    const sizes = (): unknown[] => p.sent.filter((s) => s.message.__frame_embed_size === true).map((s) => s.message.height);
    p.html.height = 900;
    p.frames();
    p.embed.fit(120);
    p.frames();
    assert.deepEqual(sizes(), [900, 120]);
    p.html.height = 950;
    FakeResizeObserver.made[0]!.callback();
    p.frames();
    assert.deepEqual(sizes(), [900, 120], 'its own height no longer counts');
    p.embed.fit(false);
    assert.deepEqual(sizes(), [900, 120, null]);
    p.embed.fit(true);
    p.frames();
    assert.deepEqual(sizes(), [900, 120, null, 950]);
    for (const bad of [0, -5, NaN, Infinity]) assert.throws(() => p.embed.fit(bad), (e: Any) => e.code === 'invalid_argument');
  });

  it('a page whose height follows its window says so, and is not measured on without end', () => {
    const p = embeddedPage(null);
    const sent = (): unknown[] => p.sent.filter((s) => s.message.__frame_embed_size === true).map(({ message: { height, fills } }) => fills ?? height);
    // As tall as its window and a margin of 16 px, in an embed that takes the height it says.
    for (let i = 0; i < 6; i++) {
      p.html.height = p.win.innerHeight + 16;
      FakeResizeObserver.made[0]!.callback();
      p.frames();
      const last = sent().at(-1);
      if (typeof last === 'number') p.win.innerHeight = last;
    }
    assert.deepEqual(sent(), [731, 747, true]);

    // A page that only happens to grow while its window does not is measured as before.
    const q = embeddedPage(null);
    for (const height of [400, 500, 600, 700]) {
      q.html.height = height;
      FakeResizeObserver.made[1]!.callback();
      q.frames();
    }
    assert.deepEqual(q.sent.filter((s) => s.message.__frame_embed_size === true).map((s) => s.message.height), [400, 500, 600, 700]);
  });

  it('emit sends JSON of at most 64 KB, and only from an embedded page', () => {
    const p = embeddedPage();
    const emitted = (): unknown[] => p.sent.filter((s) => s.message.__frame_embed_emit === true).map((s) => s.message.data);
    assert.equal(p.embed.emit({ total: 42, when: new Date(0) }), true);
    assert.deepEqual(emitted(), [{ total: 42, when: '1970-01-01T00:00:00.000Z' }], 'as JSON makes it');
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    for (const bad of [undefined, () => 1, 1n, cycle, 'x'.repeat(MAX_EMBED_EMIT_BYTES - 1)]) {
      assert.throws(() => p.embed.emit(bad), (e: Any) => e.code === 'invalid_argument' && typeof e.message === 'string');
    }
    // Its JSON text is two quotes longer than the string.
    assert.equal(p.embed.emit('x'.repeat(MAX_EMBED_EMIT_BYTES - 2)), true);
    assert.equal(emitted().length, 2);

    const alone = page();
    assert.equal(alone.embed.emit({ total: 1 }), false);
    assert.throws(() => alone.embed.emit(undefined), (e: Any) => e.code === 'invalid_argument');
    assert.equal(alone.sent.filter((s) => s.message.__frame_embed_emit).length, 0);
  });
});

describe('embed.render', () => {
  it('keeps the frame out of sight under a line and Open while the part asked for is missing', async () => {
    const p = page();
    const el = element(p);
    const pending = p.embed.render(el, { slug: 'art_b#totals' });
    await turns();
    p.answer({ result: DECK });
    const view = await pending;
    fromFrame(p, el, { openArtifacts: 'shell_hello', protocol: 1 });
    const frame = frameOf(el)!;
    const states: unknown[] = [];
    view.onStatus((state: unknown) => states.push(plain(state)));

    fromFrame(p, el, { openArtifacts: 'embed_part', found: false });
    assert.deepEqual(plain(states), [{ status: 'live' }, { status: 'blocked', reason: 'part_missing' }]);
    assert.equal(frameOf(el), frame, 'the frame stays');
    assert.equal(byClass(el.shadow, 'box')!.getAttribute('data-away'), 'true');
    assert.match(byClass(el.shadow, 'notice missing')!.textContent, /This part can\u2019t be found\./);
    const open = byClass(el.shadow, 'notice missing')!.children.at(-1)!;
    assert.equal(open.textContent, 'Open');
    open.dispatch('click');
    assert.equal(p.sent.filter((s) => s.message.__frame_nav === true).length, 1);

    fromFrame(p, el, { openArtifacts: 'embed_part', found: true });
    assert.equal(view.status, 'live');
    assert.equal(byClass(el.shadow, 'box')!.getAttribute('data-away'), 'false');
    assert.equal(byClass(el.shadow, 'notice missing'), undefined);
  });

  it("asks for the artifact, frames it in a closed shadow root, and goes live on its Shell's hello", async () => {
    const p = page();
    const before = p.listeners.get('message')?.size ?? 0;
    const el = element(p);
    const pending = p.embed.render(el, { slug: ' art_b#totals ', editable: false, input: { region: 'EU' } });
    await turns();
    const [ask] = p.resolves();
    assert.deepEqual(ask.args, [{ link: 'art_b#totals', editable: false }]);
    assert.match(ask.id, /^m[0-9a-z]+\.\d+$/);
    assert.equal(el.shadow?.mode, 'closed');
    assert.deepEqual(shape(el), [], 'nothing shows while the link is looked up');
    p.answer({ result: DECK });
    const view = await pending;
    assert.equal(view.status, 'loading');
    assert.equal(view.reason, undefined);
    assert.ok(Object.isFrozen(view));

    assert.deepEqual(shape(el), ['style', 'div.box']);
    const frame = frameOf(el)!;
    assert.deepEqual(Object.fromEntries(frame.attributes), {
      part: 'artifact-frame', title: 'Sales', loading: 'lazy', referrerpolicy: 'no-referrer', src: FRAME_URL,
    }, 'no allow, no sandbox');
    assert.equal(frame.style.height, '480px');
    assert.equal(byClass(el.shadow, 'box')!.getAttribute('data-scheme'), 'light');
    assert.equal(byClass(el.shadow, 'kind')!.textContent, 'Dashboard');
    assert.equal(byClass(el.shadow, 'title')!.textContent, 'Sales');
    const open = byClass(el.shadow, 'open')!;
    assert.equal(open.tagName, 'BUTTON');
    assert.equal(open.textContent, 'Open');
    assert.equal(open.getAttribute('type'), 'button');
    assert.match(el.shadow!.children[0]!.textContent, /focus-visible[^}]*outline/);

    const states: unknown[] = [];
    view.onStatus((state: unknown) => states.push(plain(state)));
    // Not its window, or not its origin: nothing.
    fromFrame(p, el, { openArtifacts: 'shell_hello' }, { source: {} });
    fromFrame(p, el, { openArtifacts: 'shell_hello' }, { origin: 'http://127.0.0.1:9999' });
    fromFrame(p, el, { openArtifacts: 'shell_hello' }, { source: p.win.parent, origin: SHELL });
    assert.equal(view.status, 'loading');
    assert.equal(toFrame(el, 'host_hello').length, 0);

    fromFrame(p, el, { openArtifacts: 'shell_hello', version: '1', protocol: 1, artifact: 'art_b', id: 'art_b', title: 'Sales', type: 'data' });
    assert.equal(view.status, 'live');
    assert.deepEqual(states, [{ status: 'loading' }, { status: 'live' }]);
    assert.deepEqual(toFrame(el, 'host_hello'), [{ target: OUTER, message: { openArtifacts: 'host_hello', openArtifact: 'host_hello', protocol: 1, caps: {}, theme: { scheme: 'light' } } }]);
    assert.deepEqual(toFrame(el, 'embed_input'), [{ target: OUTER, message: { openArtifacts: 'embed_input', openArtifact: 'embed_input', input: { region: 'EU' } } }]);
    // The Shell loaded again (the older key only): it hears both again.
    fromFrame(p, el, { openArtifact: 'shell_hello' });
    assert.equal(toFrame(el, 'host_hello').length, 2);
    assert.equal(toFrame(el, 'embed_input').length, 2);
    assert.deepEqual(states, [{ status: 'loading' }, { status: 'live' }], 'still live: no change');

    for (const [height, shown] of [[900, '900px'], [5, '40px'], [50_000, '20000px'], ['tall', '20000px'], [null, '480px']] as const) {
      fromFrame(p, el, { openArtifacts: 'embed_size', height });
      assert.equal(frame.style.height, shown, String(height));
    }

    const messages: unknown[] = [];
    view.onMessage(() => {
      throw new Error('a listener that throws');
    });
    const stop = view.onMessage((data: unknown) => messages.push(plain(data)));
    fromFrame(p, el, { openArtifacts: 'embed_emit', data: { total: 42 } });
    fromFrame(p, el, { openArtifacts: 'embed_emit', data: { total: 1 } }, { origin: 'http://evil.example' });
    assert.deepEqual(messages, [{ total: 42 }]);
    assert.equal(p.errors.length, 1);
    assert.match(String(p.errors[0]![0]), /onMessage listener threw/);
    stop();

    open.dispatch('click');
    const nav = p.sent.find((s) => s.message.__frame_nav === true)!;
    assert.deepEqual(nav.message, { __frame_nav: true, url: DECK.open, rawHref: DECK.open, newTab: true });
    assert.deepEqual(nav.options, { targetOrigin: SHELL, includeUserActivation: true });

    // update: a theme and an input go to the Shell shown; another artifact is looked up again.
    await view.update({ slug: 'art_b#totals', editable: false, input: { region: 'EU' }, theme: 'dark' });
    assert.deepEqual(toFrame(el, 'host_hello').at(-1).message.theme, { scheme: 'dark' });
    assert.equal(byClass(el.shadow, 'box')!.getAttribute('data-scheme'), 'dark');
    assert.equal(toFrame(el, 'embed_input').length, 2, 'the same input is not sent again');
    await view.update({ slug: 'art_b#totals', editable: false, input: { region: 'US' }, theme: 'dark' });
    assert.deepEqual(toFrame(el, 'embed_input').at(-1).message.input, { region: 'US' });
    assert.equal(p.resolves().length, 1, 'the same artifact is not looked up again');
    const next = view.update({ slug: 'art_c', theme: 'dark' });
    await turns();
    assert.deepEqual(p.resolves().at(-1).args, [{ link: 'art_c', editable: true }]);
    assert.equal(frameOf(el), frame, 'the artifact shown stays until the next one is found');
    p.answer({ result: { id: 'art_c', type: 'slides', title: '', url: `${OUTER}/a/art_c?toolbar=0&ask=0&open_artifacts_embed=1`, open: `${OUTER}/a/art_c` } });
    await next;
    assert.notEqual(frameOf(el), frame);
    assert.equal(view.status, 'loading');
    assert.deepEqual(states.at(-1), { status: 'loading' });
    assert.equal(frameOf(el)!.getAttribute('title'), 'Deck', 'no title: the kind');
    // The old frame's window is no longer heard.
    p.receive({ openArtifacts: 'shell_hello' }, { source: frame.contentWindow, origin: OUTER });
    assert.equal(view.status, 'loading');

    view.remove();
    assert.deepEqual(shape(el), ['slot'], "the element's children show again");
    assert.equal(view.status, 'fallback');
    assert.equal(view.reason, 'removed');
    assert.equal(states.length, 3, 'listeners are gone');
    assert.equal(p.listeners.get('message')?.size ?? 0, before, 'no frame left to hear');
    await view.update({ slug: 'art_b' });
    assert.equal(p.resolves().length, 2, 'a removed embed does nothing');
  });

  it('takes the call in the tool-call form a page made elsewhere may use', async () => {
    const p = page();
    const el = element(p);
    const view = await rendered(p, el, { server: 'ignored', tool: 'render_artifact', input: { slug: 'art_b', input: { n: 1 } }, theme: 'dark' });
    assert.deepEqual(p.resolves()[0].args, [{ link: 'art_b', editable: true }]);
    fromFrame(p, el, { openArtifacts: 'shell_hello' });
    assert.equal(view.status, 'live');
    assert.deepEqual(toFrame(el, 'embed_input')[0].message.input, { n: 1 });
    assert.deepEqual(toFrame(el, 'host_hello')[0].message.theme, { scheme: 'dark' });

    const other = await p.embed.render(element(p), { tool: 'search_web', input: { slug: 'art_b' } });
    assert.equal(other.status, 'blocked');
    assert.equal(other.reason, 'unsupported');
    assert.equal(p.resolves().length, 1, 'not asked');
  });

  it("a connector's tool shows its app where the page has connectors, and runs again for another input", async (t) => {
    const p = page({ grants: ['artifact', 'embed', 'mcp'], capabilities: { embed: {}, mcp: { servers: [{ server: 'board', tools: ['show_board'] }] } } });
    const started: { args: unknown[]; view: Any; closed: number; schemes: number }[] = [];
    const el = element(p);
    const rendering = p.embed.render(el, { server: 'board', tool: 'show_board', input: { of: 'team' }, theme: 'dark' });
    await turns();
    // The page side of `mcp`, as its script registers it.
    p.win.__openArtifactsMcp(() => ({
      pagehide: () => undefined,
      app: (...args: unknown[]) => {
        const run = { args: plain(args.slice(0, 3)) as unknown[], view: args[3], closed: 0, schemes: 0 };
        started.push(run);
        return { close: () => void run.closed++, schemeChanged: () => void run.schemes++ };
      },
    }));
    const view = await rendering;
    assert.equal(p.resolves().length, 0, 'no artifact is looked up');
    assert.deepEqual(started.map((run) => run.args), [['board', 'show_board', { of: 'team' }]]);
    assert.equal(view.status, 'loading');
    const app = started[0]!.view;
    assert.equal(app.scheme(), 'dark');
    app.draw('<p>Board</p>');
    const frame = frameOf(el)!;
    assert.deepEqual(['sandbox', 'srcdoc', 'title', 'src'].map((name) => frame.getAttribute(name)), ['allow-scripts allow-forms', '<p>Board</p>', 'board', null]);
    app.live();
    app.height(260);
    assert.deepEqual([view.status, frame.style.height], ['live', '260px']);
    app.open('https://example.com/a');
    assert.equal(p.sent.at(-1)!.message.url, 'https://example.com/a');

    await view.update({ server: 'board', tool: 'show_board', input: { of: 'team' }, theme: 'light' });
    assert.deepEqual([started.length, started[0]!.schemes, started[0]!.closed], [1, 1, 0]);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const first = view.update({ server: 'board', tool: 'show_board', input: { of: 'all' } });
    const last = view.update({ server: 'board', tool: 'show_board', input: { of: 'us' } });
    t.mock.timers.tick(299);
    await turns();
    assert.equal(started.length, 1);
    t.mock.timers.tick(1);
    await Promise.all([first, last]);
    assert.deepEqual(started.map((run) => run.args[2]), [{ of: 'team' }, { of: 'us' }]);
    assert.equal(started[0]!.closed, 1);

    started[1]!.view.failed({ code: 'not_granted' });
    assert.deepEqual([view.status, view.reason], ['blocked', 'needs_allow']);
    assert.equal(byClass(el.shadow, 'notice')!.textContent, 'This page may not use the connector whose app shows here.');
  });

  it("a connector's tool shows the element's children where its app cannot run, or a line when it has none", async () => {
    const p = page();
    const empty = element(p);
    empty.setAttribute('title', 'Team board');
    const view = await p.embed.render(empty, { server: 'board', tool: 'show_board' });
    assert.deepEqual([view.status, view.reason], ['fallback', 'unsupported']);
    assert.equal(byClass(empty.shadow, 'notice')!.textContent, 'Team board can\u2019t be shown here.');
    const full = element(p);
    full.append(new FakeElement('p'));
    await p.embed.render(full, { server: 'board', tool: 'show_board' });
    assert.deepEqual(shape(full), ['slot']);
    const wrong = await p.embed.render(element(p), { server: 'board', tool: 'show_board', input: ['team'] });
    assert.deepEqual([wrong.status, wrong.reason], ['blocked', 'bad_call']);
  });

  it("a call it cannot take is blocked without asking, and the element's children show under a line", async () => {
    const p = page();
    for (const el of [null, {}, 'div']) {
      const view = await p.embed.render(el, { slug: 'art_b' });
      assert.deepEqual([view.status, view.reason], ['blocked', 'element']);
    }
    const sealed = element(p);
    sealed.canHoldShadow = false;
    const view = await p.embed.render(sealed, { slug: 'art_b' });
    assert.deepEqual([view.status, view.reason], ['blocked', 'element']);
    assert.deepEqual(shape(sealed), []);

    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const bad = [
      null, [], 'art_b', {}, { slug: 5 }, { slug: '   ' }, { slug: 'x'.repeat(4097) }, { slug: 'art_b', editable: 'no' },
      { slug: 'art_b', input: 1n }, { slug: 'art_b', input: cycle }, { slug: 'art_b', input: 'x'.repeat(MAX_EMBED_INPUT_BYTES - 1) },
      { tool: 'render_artifact' }, { tool: 'render_artifact', input: { slug: 1 } },
    ];
    for (const call of bad) {
      const el = element(p);
      const v = await p.embed.render(el, call);
      assert.deepEqual([v.status, v.reason], ['blocked', 'bad_call'], JSON.stringify(call, (_k, x) => (typeof x === 'bigint' ? `${x}n` : x === cycle ? '[cycle]' : x))?.slice(0, 80));
      assert.deepEqual(shape(el), ['style', 'div.notice', 'slot']);
    }
    assert.equal(p.resolves().length, 0, 'nothing was asked');
    // The largest input the protocol carries is taken.
    await rendered(p, element(p), { slug: 'art_b', input: 'x'.repeat(MAX_EMBED_INPUT_BYTES - 2) });
    assert.equal(p.resolves().length, 1);
  });

  it("the inner shell's answer decides: blocked with its reason, or fallback where embeds do not run", async () => {
    const p = page();
    const cases: [unknown, string, string, string[]][] = [
      [{ error: { code: 'not_found', message: 'x' } }, 'blocked', 'not_found', ['style', 'div.notice', 'slot']],
      [{ error: { code: 'self', message: 'x' } }, 'blocked', 'self', ['style', 'div.notice', 'slot']],
      [{ error: { code: 'nested', message: 'x' } }, 'blocked', 'nested', ['style', 'div.notice', 'slot']],
      [{ error: { code: 'invalid_argument', message: 'x' } }, 'blocked', 'bad_call', ['style', 'div.notice', 'slot']],
      [{ error: { code: 'upstream_error', message: 'x' } }, 'blocked', 'upstream_error', ['style', 'div.notice', 'slot']],
      [{ error: { code: 'unsupported', message: 'x' } }, 'fallback', 'unsupported', ['slot']],
      [{ error: { code: 'snapshot', message: 'x' } }, 'fallback', 'snapshot', ['slot']],
      [{ result: { ...DECK, url: 'javascript:alert(1)' } }, 'blocked', 'upstream_error', ['style', 'div.notice', 'slot']],
      [{ result: null }, 'blocked', 'upstream_error', ['style', 'div.notice', 'slot']],
    ];
    const shownFor: FakeElement[] = [];
    for (const [reply, status, reason, shown] of cases) {
      const el = element(p);
      shownFor.push(el);
      const view = await rendered(p, el, { slug: 'art_b' }, reply as never);
      assert.deepEqual([view.status, view.reason], [status, reason], JSON.stringify(reply));
      assert.deepEqual(shape(el), shown, JSON.stringify(reply));
    }
    assert.equal(byClass(shownFor[0]!.shadow, 'notice')!.textContent, 'The artifact to show here was not found.');
    assert.equal(byClass(shownFor[4]!.shadow, 'notice')!.textContent, 'The artifact cannot be shown here.');
    // A blocked embed is looked up again on update.
    const el = element(p);
    const view = await rendered(p, el, { slug: 'art_x' }, { error: { code: 'not_found', message: 'x' } });
    const asked = p.resolves().length;
    const again = view.update({ slug: 'art_b' });
    await turns();
    assert.equal(p.resolves().length, asked + 1);
    p.answer({ result: DECK });
    await again;
    assert.equal(view.status, 'loading');
    assert.ok(frameOf(el));
  });

  it('a Shell that says no hello within 30 seconds of coming into view is blocked', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const p = page();
      const el = element(p);
      const view = await rendered(p, el, { slug: 'art_b' });
      const states: unknown[] = [];
      view.onStatus((state: unknown) => states.push(plain(state)));
      const frame = frameOf(el)!;
      t.mock.timers.tick(29_999);
      assert.equal(view.status, 'loading');
      t.mock.timers.tick(1);
      assert.deepEqual([view.status, view.reason], ['blocked', 'timeout']);
      assert.deepEqual(states, [{ status: 'loading' }, { status: 'blocked', reason: 'timeout' }]);
      assert.deepEqual(shape(el), ['style', 'div.notice', 'slot', 'a.link']);
      p.receive({ openArtifacts: 'shell_hello' }, { source: frame.contentWindow, origin: OUTER });
      assert.equal(view.status, 'blocked', 'a late hello from a frame that is gone is not heard');

      // A frame out of view loads lazily: the wait starts when it comes into view.
      const q = page({ observeIntersections: true });
      const lazy = element(q);
      const later = await rendered(q, lazy, { slug: 'art_b' });
      t.mock.timers.tick(60_000);
      assert.equal(later.status, 'loading');
      q.win.IntersectionObserver.last.callback([{ isIntersecting: true }]);
      t.mock.timers.tick(29_999);
      fromFrame(q, lazy, { openArtifacts: 'shell_hello' });
      t.mock.timers.tick(10_000);
      assert.equal(later.status, 'live');
    } finally {
      mock.timers.reset();
    }
  });

  it('one per element: a second render on an element takes the place of the first, whose handle says so', async () => {
    const p = page();
    const el = element(p);
    const first = await rendered(p, el, { slug: 'art_b' });
    const states: unknown[] = [];
    first.onStatus((state: unknown) => states.push(plain(state)));
    fromFrame(p, el, { openArtifacts: 'shell_hello' });
    const firstFrame = frameOf(el)!;
    const second = await rendered(p, el, { slug: 'art_c' }, { result: { ...DECK, id: 'art_c', title: 'Plan' } });
    assert.deepEqual([first.status, first.reason], ['fallback', 'replaced']);
    assert.deepEqual(states, [{ status: 'loading' }, { status: 'live' }, { status: 'fallback', reason: 'replaced' }]);
    first.onStatus((state: unknown) => states.push(plain(state)));
    assert.deepEqual(states.at(-1), { status: 'fallback', reason: 'replaced' }, 'a listener added since hears it at once');
    assert.equal(second.status, 'loading');
    assert.equal(el.shadows, 1, 'the shadow root is kept');
    assert.notEqual(frameOf(el), firstFrame);
    assert.equal(byClass(el.shadow, 'title')!.textContent, 'Plan');
    first.remove();
    assert.ok(frameOf(el), 'removing the replaced view leaves the new one');
  });

  it('runs all near the view and the last 12 that left it; the others keep their place until they come near again', async () => {
    const p = page({ observeIntersections: true });
    const els = Array.from({ length: 14 }, () => element(p));
    const views: Any[] = [];
    for (const [i, el] of els.entries()) {
      if (i < 12) views.push(await rendered(p, el, { slug: `art_${i}` }));
      else views.push(await p.embed.render(el, () => ({ slug: `art_${i}` })));
    }
    assert.ok(views.slice(0, 12).every((v) => v.status === 'loading'));
    assert.deepEqual([views[12].status, views[12].reason], ['fallback', 'over_cap'], 'out of view, as far as is known');
    assert.equal(p.resolves().length, 12, 'not looked up yet');
    fromFrame(p, els[0]!, { openArtifacts: 'shell_hello' });
    fromFrame(p, els[0]!, { openArtifacts: 'embed_size', height: 900 });

    // The first two are in view: the thirteenth starts too, once it is near.
    p.see(true, els[0]!, els[1]!, els[12]!);
    await turns();
    assert.equal(p.resolves().at(-1).args[0].link, 'art_12');
    p.answer({ result: DECK });
    await turns();
    assert.equal(views[12].status, 'loading');
    assert.ok(views.slice(0, 12).every((v) => v.status !== 'fallback'));

    // Two leave the view and make fourteen out of it: the ones out longest wait, not those that just left.
    p.see(false, els[0]!, els[1]!);
    p.see(false, els[12]!);
    assert.deepEqual(views.map((v) => v.reason === 'over_cap'), els.map((_, i) => i === 2 || i === 13));
    assert.equal(frameOf(els[2]!), undefined);
    // The first goes last of all, and keeps the height its page had while it waits and when it is back.
    for (const [i, el] of els.slice(3, 12).entries()) {
      p.see(true, el);
      await turns();
      p.see(false, el);
      assert.equal(views[i + 3].status, 'loading');
    }
    p.see(true, els[2]!, els[13]!);
    await turns();
    p.see(false, els[2]!, els[13]!);
    await turns();
    assert.deepEqual([views[0].status, views[0].reason], ['fallback', 'over_cap']);
    assert.equal(byClass(els[0]!.shadow, 'spacer')!.style.height, '900px');
    p.see(true, els[0]!);
    await turns();
    p.answer({ result: DECK });
    await turns();
    assert.equal(views[0].status, 'loading');
    assert.equal(frameOf(els[0]!)!.style.height, '900px');
  });

  it('starts at the height the same link had in this tab before, and follows a page that takes any height', async () => {
    const storage = new Map<string, string>();
    const first = page({ storage });
    const el = element(first);
    let loads = 0;
    el.addEventListener('load', () => loads++);
    await rendered(first, el, { slug: 'art_b' });
    assert.equal(frameOf(el)!.style.height, '480px');
    fromFrame(first, el, { openArtifacts: 'embed_size', height: 612 });
    assert.equal(loads, 1, 'the element says it was laid out');
    const tall = element(first);
    await rendered(first, tall, { slug: 'art_c' });
    fromFrame(first, tall, { openArtifacts: 'embed_size', height: null, fills: true });
    assert.equal(frameOf(tall)!.style.height, 'max(320px, 80vh)');

    const again = page({ storage });
    const same = element(again);
    await rendered(again, same, { slug: 'art_b' });
    assert.equal(frameOf(same)!.style.height, '612px');
    const filling = element(again);
    await rendered(again, filling, { slug: 'art_c' });
    assert.equal(frameOf(filling)!.style.height, 'max(320px, 80vh)');
    const broken = page({ storage: new Map([['open-artifacts:embed-sizes', '[1']]) });
    const plainEl = element(broken);
    await rendered(broken, plainEl, { slug: 'art_b' });
    assert.equal(frameOf(plainEl)!.style.height, '480px');
  });

  it('a page whose own policy blocks the frame says so at once, also when the browser names only the scheme', async () => {
    const p = page();
    const report = (blockedURI: string, more: Record<string, unknown> = {}): void =>
      p.fire('securitypolicyviolation', { disposition: 'enforce', effectiveDirective: 'frame-src', blockedURI, ...more });
    for (const blocked of ['http', `${OUTER}/a/art_b`, OUTER]) {
      const el = element(p);
      const view = await rendered(p, el, { slug: 'art_b' });
      report('https');
      report('http://127.0.0.1:9/a/art_b');
      report(blocked, { disposition: 'report' });
      report(blocked, { effectiveDirective: 'img-src' });
      assert.equal(view.status, 'loading');
      report(blocked);
      assert.deepEqual([view.status, view.reason, view.cause], ['fallback', 'unsupported', 'csp'], blocked);
      assert.deepEqual(shape(el), ['style', 'slot', 'a.link']);
    }
    const running = element(p);
    const live = await rendered(p, running, { slug: 'art_b' });
    fromFrame(p, running, { openArtifacts: 'shell_hello' });
    report('http');
    assert.equal(live.status, 'live');
  });

  it("an empty element links to the artifact where it does not run, by the element's title", async () => {
    const p = page();
    const el = element(p);
    el.setAttribute('title', 'Q3 report');
    const link = `${OUTER}/a/art_b`;
    await rendered(p, el, { slug: link }, { error: { code: 'unsupported', message: 'x' } });
    const shown = byClass(el.shadow, 'link')!;
    assert.deepEqual([shown.textContent, shown.getAttribute('href'), shown.getAttribute('target'), shown.getAttribute('rel')], ['Open Q3 report', link, '_blank', 'noreferrer']);
    shown.dispatchEvent({ type: 'click', preventDefault: () => undefined } as Any);
    assert.deepEqual(p.sent.at(-1)!.message, { __frame_nav: true, url: link, rawHref: link, newTab: true });
    const words = element(p);
    words.textContent = 'The report';
    await rendered(p, words, { slug: link }, { error: { code: 'unsupported', message: 'x' } });
    assert.deepEqual(shape(words), ['slot']);
  });

  it("tries again when the network is back, and follows the page's look once it holds still", async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    try {
      const p = page();
      const el = element(p);
      const view = await rendered(p, el, { slug: 'art_b' }, { error: { code: 'upstream_error', message: 'x' } });
      const missing = await rendered(p, element(p), { slug: 'art_x' }, { error: { code: 'not_found', message: 'x' } });
      const asked = p.resolves().length;
      p.fire('online');
      await turns();
      assert.equal(p.resolves().length, asked + 1);
      p.answer({ result: DECK });
      await turns();
      assert.equal(view.status, 'loading');
      assert.equal(missing.status, 'blocked');

      fromFrame(p, el, { openArtifacts: 'shell_hello' });
      const fixed = element(p);
      await rendered(p, fixed, { slug: 'art_b', theme: 'light' });
      fromFrame(p, fixed, { openArtifacts: 'shell_hello' });
      p.body.background = 'rgb(10, 10, 10)';
      p.mutate();
      t.mock.timers.tick(399);
      assert.equal(toFrame(el, 'host_hello').length, 1);
      p.mutate();
      t.mock.timers.tick(400);
      assert.deepEqual(toFrame(el, 'host_hello').map((sent) => sent.message.theme), [{ scheme: 'light' }, { scheme: 'dark' }]);
      assert.equal(toFrame(fixed, 'host_hello').length, 1);
    } finally {
      mock.timers.reset();
    }
  });

  it('keeps a frame the person used running a moment after it goes, out of reach; one that keeps the focus goes at once', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
    try {
      const p = page();
      const aside = (): FakeElement[] => p.html.children.filter((node) => node.inert);
      const use = async (holds: boolean): Promise<{ el: FakeElement; view: Any; frame: FakeElement }> => {
        const el = element(p);
        const view = await rendered(p, el, { slug: 'art_b' });
        const frame = frameOf(el)!;
        Object.assign(frame, { offsetWidth: 300, offsetHeight: 200, holdsFocus: holds });
        el.shadow!.activeElement = frame;
        t.mock.timers.tick(250);
        return { el, view, frame };
      };
      const used = await use(false);
      used.view.remove();
      assert.equal(aside().length, 1);
      assert.equal(aside()[0]!.shadow!.children[0], used.frame);
      assert.equal(used.el.shadow!.activeElement, null, 'the focus was let go first');
      assert.match(aside()[0]!.style.cssText!, /width: 300px; height: 200px; opacity: 0; pointer-events: none/);
      t.mock.timers.tick(4_900);
      assert.equal(aside().length, 1);
      t.mock.timers.tick(100);
      assert.equal(aside().length, 0);

      // It takes the focus back where it waits: it goes.
      const greedy = await use(false);
      greedy.view.update({ slug: 'art_c' });
      await turns();
      p.answer({ result: { ...DECK, id: 'art_c' } });
      await turns();
      assert.equal(aside().length, 1);
      aside()[0]!.shadow!.activeElement = greedy.frame;
      t.mock.timers.tick(100);
      assert.equal(aside().length, 0);

      (await use(true)).view.remove();
      assert.equal(aside().length, 0);
      const unused = element(p);
      (await rendered(p, unused, { slug: 'art_b' })).remove();
      assert.equal(aside().length, 0);
    } finally {
      mock.timers.reset();
    }
  });

  it('a page that is itself embedded shows no embed', async () => {
    const p = page({ init: { embed: { embedded: true, input: null } } });
    const el = element(p);
    const view = await p.embed.render(el, { slug: 'art_b' });
    assert.deepEqual([view.status, view.reason], ['blocked', 'nested']);
    assert.equal(p.resolves().length, 0);
    assert.deepEqual(shape(el), ['style', 'div.notice', 'slot']);
  });

  it("without a theme, follows the background behind the element, else the viewer's scheme", async () => {
    const schemeFor = async (p: Page, background: string | undefined, parentBackground?: string): Promise<string | null> => {
      const holder = element(p, parentBackground);
      const el = new FakeElement('div');
      if (background) el.background = background;
      holder.append(el);
      await rendered(p, el, { slug: 'art_b' });
      return byClass(el.shadow, 'box')!.getAttribute('data-scheme');
    };
    const p = page();
    assert.equal(await schemeFor(p, undefined, 'rgb(17, 17, 17)'), 'dark');
    assert.equal(await schemeFor(p, 'rgb(250, 250, 250)', 'rgb(17, 17, 17)'), 'light', 'the nearest painted background');
    assert.equal(await schemeFor(p, 'rgba(255, 255, 255, 0.05)', 'rgb(17, 17, 17)'), 'dark', 'a faint layer shows what is under it');
    assert.equal(await schemeFor(p, 'color(srgb 0.1 0.1 0.12)'), 'dark');
    assert.equal(await schemeFor(p, 'oklch(0.96 0.01 90)'), 'light');
    assert.equal(await schemeFor(p, 'rgb(20 20 20 / 0)'), 'light', "transparent: the viewer's, light here");
    const dark = page({ dark: true });
    assert.equal(await schemeFor(dark, undefined), 'dark');
  });
});

describe('embed.render on a site', () => {
  const KEY = 'k3y_0123456789ab';
  const SITE_ANSWER = { result: { overlay: KEY } };
  /** What the page posted to its inner shell under one flag. */
  const posted = (p: Page, flag: string): Any[] => p.sent.map((s) => s.message).filter((m) => m && m[flag] === true);
  const placeholder = (el: FakeElement): FakeElement => byClass(el.shadow, 'box')!;
  const spacer = (el: FakeElement): FakeElement => byClass(el.shadow, 'spacer')!;
  /** The Shell's news of an embed, through the inner shell. */
  const event = (p: Page, data: Record<string, unknown>): void => p.shell({ __frame_embed_event: true, ...data });
  /** The last place sent, without its flag. */
  const lastPlace = (p: Page): Any => {
    const m = posted(p, '__frame_embed_place').at(-1);
    return m && { rect: m.rect, clip: m.clip, inert: m.inert };
  };

  it('opens a missing part through the inner shell, which holds the key', async () => {
    const p = page();
    const el = element(p);
    const view = await rendered(p, el, { slug: 'art_b#totals' }, SITE_ANSWER);
    event(p, { key: KEY, event: 'hello' });
    event(p, { key: KEY, event: 'part', found: false });
    assert.deepEqual([view.status, view.reason], ['blocked', 'part_missing']);
    byClass(el.shadow, 'notice missing')!.children.at(-1)!.dispatch('click');
    assert.deepEqual(posted(p, '__frame_embed_open').map((m) => m.key), [KEY]);
    event(p, { key: KEY, event: 'part', found: true });
    assert.equal(view.status, 'live');
  });

  it("draws an empty placeholder of the frame's size, and has the inner shell show the artifact over it", async () => {
    const p = page();
    const el = element(p);
    const view = await rendered(p, el, { slug: 'art_b#totals', editable: false, input: { region: 'EU' }, theme: 'dark' }, SITE_ANSWER);
    assert.deepEqual(p.resolves()[0].args, [{ link: 'art_b#totals', editable: false }]);
    assert.equal(view.status, 'loading');
    assert.equal(el.shadow?.mode, 'closed');
    assert.deepEqual(shape(el), ['style', 'div.box']);
    const box = placeholder(el);
    assert.equal(box.getAttribute('data-overlay'), '');
    assert.equal(box.getAttribute('data-scheme'), 'dark');
    assert.deepEqual(box.children.map((n) => n.className), ['spacer', 'foot-space'], 'a stand-in for the frame and one for the footer');
    assert.equal(spacer(el).style.height, '480px');
    assert.equal(frameOf(el), undefined, 'no frame');
    assert.equal(byClass(el.shadow, 'open'), undefined, 'no Open button: the Shell draws the footer');
    const css = el.shadow!.children[0]!.textContent;
    assert.match(css, /\.box\[data-overlay\] \{[^}]*transparent[^}]*min-width: 160px; min-height: 120px;/);
    assert.match(css, /\.spacer \{[^}]*flex: 1 1 auto; min-height: 0; width: 100%;/);
    assert.match(css, /\.foot-space \{[^}]*height: 44px;/);
    assert.deepEqual(posted(p, '__frame_embed_show'), [{ __frame_embed_show: true, key: KEY, scheme: 'dark', input: { region: 'EU' } }]);
    assert.equal(p.listeners.get('message')?.size, 1, 'no listener of its own: its events come from the inner shell');

    for (const result of [{ overlay: 'short' }, { overlay: 'k3y with spaces!' }, { overlay: 5 }]) {
      const bad = await rendered(p, element(p), { slug: 'art_b' }, { result });
      assert.deepEqual([bad.status, bad.reason], ['blocked', 'upstream_error'], JSON.stringify(result));
    }
    const full = await rendered(p, element(p), { slug: 'art_b' }, { error: { code: 'too_many', message: 'x' } });
    assert.deepEqual([full.status, full.reason], ['fallback', 'over_cap'], 'it waits for a place');
    assert.equal(posted(p, '__frame_embed_drop').length, 0, 'no key: nothing to drop');
  });

  it('reports each frame where the placeholder is and the part of it that shows, when either changed', async () => {
    const p = page();
    const scroller = element(p).at(0, 100, 600, 300).clips('auto');
    const el = new FakeElement('div');
    scroller.append(el);
    await rendered(p, el, { slug: 'art_b' }, SITE_ANSWER);
    const box = placeholder(el).at(20, 150, 400, 526);
    assert.equal(posted(p, '__frame_embed_place').length, 0, 'not before the next frame');
    p.frames();
    assert.deepEqual(posted(p, '__frame_embed_place'), [{
      __frame_embed_place: true, key: KEY, rect: { x: 20, y: 150, width: 400, height: 526 }, clip: { x: 20, y: 150, width: 400, height: 250 }, inert: false,
    }], 'the part within the scrolling box');
    p.frames();
    box.left = 20.1;
    p.frames();
    assert.equal(posted(p, '__frame_embed_place').length, 1, 'no change, or less than a quarter pixel');
    box.at(20.3, 50, 400.2, 526);
    p.frames();
    assert.deepEqual(lastPlace(p), { rect: { x: 20.25, y: 50, width: 400.25, height: 526 }, clip: { x: 20.25, y: 100, width: 400.25, height: 300 }, inert: false });
    box.at(700, 150, 400, 526);
    p.frames();
    assert.equal(lastPlace(p).clip, null, 'outside the scrolling box');
    box.at(20, 150, 400, 526);
    box.visible = false;
    p.frames();
    assert.deepEqual(lastPlace(p), { rect: { x: 20, y: 150, width: 400, height: 526 }, clip: null, inert: false }, 'not rendered');
    box.visible = true;

    // Comment mode: the embed takes no pointer.
    p.shell({ __open_artifacts_comments: true, op: 'mode', on: true });
    p.frames();
    assert.equal(lastPlace(p).inert, true);
    p.shell({ __open_artifacts_comments: true, op: 'mode', on: false });
    p.frames();
    assert.equal(lastPlace(p).inert, false);
    assert.ok(posted(p, '__frame_embed_place').every((m) => m.key === KEY));
  });

  it("clips to the viewport less its scroll bars, through shadow roots, but not by the body's overflow that went to the viewport, nor above a fixed box", async () => {
    const p = page();
    const at = async (holder: FakeElement): Promise<FakeElement> => {
      const el = new FakeElement('div');
      holder.append(el);
      await rendered(p, el, { slug: 'art_b' }, { result: { overlay: `key_${p.resolves().length}_padding` } });
      return placeholder(el);
    };
    const free = await at(p.body);
    free.at(800, 600, 400, 526);
    p.frames();
    assert.deepEqual(lastPlace(p).clip, { x: 800, y: 600, width: 200, height: 100 }, 'the viewport is 1000 × 700 without its scroll bars');

    // The body is shorter than the page and its overflow went to the viewport: it clips nothing.
    p.body.at(0, 0, 1000, 300).clips('hidden');
    free.at(10, 400, 400, 200);
    p.frames();
    assert.deepEqual(lastPlace(p).clip, { x: 10, y: 400, width: 400, height: 200 });
    // With the root's own overflow set, the body's is its own.
    p.html.overflowX = p.html.overflowY = 'hidden';
    free.at(10, 200, 400, 200);
    p.frames();
    assert.deepEqual(lastPlace(p).clip, { x: 10, y: 200, width: 400, height: 100 });
    p.html.overflowX = p.html.overflowY = 'visible';
    p.body.overflowX = p.body.overflowY = 'visible';

    // A clipping host of a shadow root the element is in.
    const host = element(p).at(0, 0, 300, 700).clips();
    const inner = new FakeElement('div');
    host.attachShadow({ mode: 'open' }).append(inner);
    const shadowed = await at(inner);
    shadowed.at(100, 10, 400, 526);
    p.frames();
    assert.deepEqual(lastPlace(p).clip, { x: 100, y: 10, width: 200, height: 526 });

    // Only one axis clips.
    const strip = element(p).at(0, 0, 200, 50);
    strip.overflowX = 'clip';
    strip.clientWidth = 200;
    const striped = await at(strip);
    striped.at(100, 10, 400, 526);
    p.frames();
    assert.deepEqual(lastPlace(p).clip, { x: 100, y: 10, width: 100, height: 526 });

    // A fixed box is not clipped by what is around it.
    const clipper = element(p).at(0, 0, 100, 100).clips();
    const fixed = new FakeElement('div');
    fixed.position = 'fixed';
    clipper.append(fixed);
    const pinned = await at(fixed);
    pinned.at(500, 10, 400, 526);
    p.frames();
    assert.deepEqual(lastPlace(p).clip, { x: 500, y: 10, width: 400, height: 526 });
  });

  it("hears the Shell's events for its key only: live, the height, messages, a scroll, a refusal", async () => {
    const p = page();
    const scroller = element(p).at(0, 0, 600, 300).clips('auto');
    scroller.scrollHeight = 1000;
    const el = new FakeElement('div');
    scroller.append(el);
    const view = await rendered(p, el, { slug: 'art_b' }, SITE_ANSWER);
    const states: unknown[] = [];
    view.onStatus((state: unknown) => states.push(plain(state)));

    event(p, { key: 'other_key_000', event: 'hello' });
    p.receive({ __frame_embed_event: true, key: KEY, event: 'hello' }, { source: {}, origin: SHELL });
    p.receive({ __frame_embed_event: true, key: KEY, event: 'hello' }, { source: p.win.parent, origin: OUTER });
    assert.equal(view.status, 'loading', 'not its key, or not from the inner shell');
    event(p, { key: KEY, event: 'hello' });
    event(p, { key: KEY, event: 'hello' });
    assert.equal(view.status, 'live');
    assert.deepEqual(states, [{ status: 'loading' }, { status: 'live' }]);

    for (const [height, shown] of [[900, '900px'], [5, '40px'], [50_000, '20000px'], ['tall', '20000px'], [null, '480px']] as const) {
      event(p, { key: KEY, event: 'size', height });
      assert.equal(spacer(el).style.height, shown, String(height));
    }

    const messages: unknown[] = [];
    view.onMessage((data: unknown) => messages.push(plain(data)));
    event(p, { key: KEY, event: 'emit', data: { total: 42 } });
    event(p, { key: 'other_key_000', event: 'emit', data: { total: 1 } });
    assert.deepEqual(messages, [{ total: 42 }]);

    // Down: the scrolling box around the element can; up: it is at its top, so the document scrolls.
    event(p, { key: KEY, event: 'scroll', dx: 0, dy: 120 });
    event(p, { key: KEY, event: 'scroll', dx: 0, dy: -40 });
    event(p, { key: KEY, event: 'scroll', dx: 0, dy: Number.NaN });
    assert.deepEqual(scroller.scrolled, [{ left: 0, top: 120, behavior: 'instant' }]);
    assert.deepEqual(p.html.scrolled, [{ left: 0, top: -40, behavior: 'instant' }]);

    event(p, { key: KEY, event: 'refused', reason: 'self' });
    assert.deepEqual([view.status, view.reason], ['blocked', 'self']);
    assert.deepEqual(shape(el), ['style', 'div.notice', 'slot']);
    assert.equal(byClass(el.shadow, 'notice')!.textContent, 'A page cannot show itself here.');
    assert.deepEqual(posted(p, '__frame_embed_drop'), [{ __frame_embed_drop: true, key: KEY }]);
    event(p, { key: KEY, event: 'hello' });
    assert.equal(view.status, 'blocked', 'a key let go is not heard');
  });

  it('waits 30 seconds for the hello from when the placeholder comes into view', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const p = page({ observeIntersections: true });
      const el = element(p);
      const view = await rendered(p, el, { slug: 'art_b' }, SITE_ANSWER);
      assert.equal(p.win.IntersectionObserver.last.target, placeholder(el));
      t.mock.timers.tick(60_000);
      assert.equal(view.status, 'loading', 'out of view: the Shell has not loaded it');
      p.win.IntersectionObserver.last.callback([{ isIntersecting: true }]);
      t.mock.timers.tick(29_999);
      assert.equal(view.status, 'loading');
      t.mock.timers.tick(1);
      assert.deepEqual([view.status, view.reason], ['blocked', 'timeout']);
      assert.deepEqual(posted(p, '__frame_embed_drop'), [{ __frame_embed_drop: true, key: KEY }]);
    } finally {
      mock.timers.reset();
    }
  });

  it('update shows another theme or input again; another artifact or editable lets the key go and looks it up again', async () => {
    const p = page();
    const el = element(p);
    const view = await rendered(p, el, { slug: 'art_b', input: { n: 1 }, theme: 'light' }, SITE_ANSWER);
    event(p, { key: KEY, event: 'hello' });
    const shows = (): Any[] => posted(p, '__frame_embed_show');
    await view.update({ slug: 'art_b', input: { n: 1 }, theme: 'light' });
    assert.equal(shows().length, 1, 'the same theme and input: nothing to show again');
    await view.update({ slug: 'art_b', input: { n: 2 }, theme: 'light' });
    await view.update({ slug: 'art_b', input: { n: 2 }, theme: 'dark' });
    assert.deepEqual(shows().slice(1), [
      { __frame_embed_show: true, key: KEY, scheme: 'light', input: { n: 2 } },
      { __frame_embed_show: true, key: KEY, scheme: 'dark', input: { n: 2 } },
    ]);
    assert.equal(placeholder(el).getAttribute('data-scheme'), 'dark');
    assert.equal(p.resolves().length, 1, 'the same artifact is not looked up again');
    assert.equal(view.status, 'live');

    const next = view.update({ slug: 'art_b', editable: false, input: { n: 2 }, theme: 'dark' });
    await turns();
    assert.deepEqual(posted(p, '__frame_embed_drop'), [{ __frame_embed_drop: true, key: KEY }]);
    assert.deepEqual(p.resolves().at(-1).args, [{ link: 'art_b', editable: false }]);
    assert.deepEqual(shape(el), ['style', 'div.box'], 'the placeholder keeps the place meanwhile');
    event(p, { key: KEY, event: 'size', height: 900 });
    assert.equal(spacer(el).style.height, '480px', 'the key let go is not heard');
    const KEY2 = 'second-key-00000';
    p.answer({ result: { overlay: KEY2 } });
    await next;
    assert.equal(view.status, 'loading');
    assert.deepEqual(shows().at(-1), { __frame_embed_show: true, key: KEY2, scheme: 'dark', input: { n: 2 } });

    // A lookup answered after a newer call: its key goes back at once.
    const stale = view.update({ slug: 'art_c' });
    await turns();
    const newer = view.update({ slug: 'art_d' });
    await turns();
    const [older, latest] = p.resolves().slice(-2);
    p.shell({ __frame_cap_r: true, id: older.id, result: { overlay: 'stale-key-00000' } });
    await stale;
    p.shell({ __frame_cap_r: true, id: latest.id, result: { overlay: 'third-key-000000' } });
    await newer;
    assert.deepEqual(posted(p, '__frame_embed_drop').map((m) => m.key), [KEY, KEY2, 'stale-key-00000']);
    assert.equal(shows().at(-1).key, 'third-key-000000');

    p.frames();
    assert.equal(p.pendingFrames(), 1, 'placed each frame while the Shell draws an embed');
    view.remove();
    assert.deepEqual(posted(p, '__frame_embed_drop').at(-1), { __frame_embed_drop: true, key: 'third-key-000000' });
    assert.deepEqual(shape(el), ['slot']);
    assert.deepEqual([view.status, view.reason], ['fallback', 'removed']);
    const placed = posted(p, '__frame_embed_place').length;
    p.frames();
    assert.equal(p.pendingFrames(), 0, 'no embed left: no more frames');
    assert.equal(posted(p, '__frame_embed_place').length, placed);
  });
});
