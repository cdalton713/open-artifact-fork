/**
 * The inner shell (client/shell.ts) in a vm with a stand-in DOM, a fake frame-host (`routes`), the page's window and,
 * when asked, an outer Shell (a loopback one, or a site's): what it sends each of them, and what it fetched.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import vm from 'node:vm';
import { clientScriptFromSource } from '../src/frame/local.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Any = any;

const SHELL_SRC = clientScriptFromSource(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'shell.ts'));
export const HERE = 'http://127.0.0.1:4100';
export const CONTENT = 'http://art-x.frame.localhost:4100';
export const OUTER = 'http://127.0.0.1:4200';

/** A stand-in for any DOM object: every property is another stand-in (or what was set), every call returns one. */
function stub(name = 'stub'): Any {
  const bag: Record<string | symbol, unknown> = {};
  const target = function () {} as Any;
  return new Proxy(target, {
    get(_, key) {
      if (key in bag) return bag[key];
      if (key === Symbol.toPrimitive) return () => '';
      if (key === 'then') return undefined;
      if (key === 'toString') return () => name;
      return (bag[key] = stub(`${name}.${String(key)}`));
    },
    set(_, key, value) {
      bag[key] = value;
      return true;
    },
    deleteProperty(_, key) {
      delete bag[key];
      return true;
    },
    has: () => true,
    apply: () => stub(`${name}()`),
  });
}

/** An element the shell makes, with its listeners. */
function element(tag: string): Any {
  const on = new Map<string, (() => void)[]>();
  const el = stub(tag);
  el.tagName = tag.toUpperCase();
  el.addEventListener = (type: string, fn: () => void) => void (on.get(type) ?? on.set(type, []).get(type)!).push(fn);
  el.fire = (type: string) => on.get(type)?.forEach((fn) => fn());
  el.setAttribute = () => undefined;
  el.removed = false;
  el.remove = () => void (el.removed = true);
  return el;
}

export interface Fetched {
  url: string;
  init?: RequestInit;
}

export interface Shell {
  /** What the shell sent the page, and the outer Shell. */
  toPage: Any[];
  toOuter: Any[];
  fetched: Fetched[];
  /** The addresses of the event streams the shell opened. */
  sockets: string[];
  /** The streams themselves, oldest first: a test opens (`onopen`) and cuts (`onclose`) them. */
  streams: Any[];
  /** The page frames the shell made, oldest first. */
  frames(): Any[];
  anchors(): Any[];
  /** The page says something to the shell. */
  page(data: Record<string, unknown>): void;
  /** The outer Shell says something. */
  outer(data: Record<string, unknown>): void;
  /** How many times the shell loaded itself again. */
  reloads(): number;
  /** The page frame's box in the shell's viewport, as `getBoundingClientRect` gives it (left, top, width, height). */
  frameBox: { left: number; top: number; width: number; height: number };
  /** The page frame loads a document (its `load` event). */
  loadFrame(): void;
  /** The keyboard is in the page frame, or out of it. */
  focusFrame(focused: boolean): void;
  /** The browser gives the shell's own window the focus, or takes it. */
  focusWindow(focused: boolean): void;
  /** The shell's window resizes. */
  resize(): void;
  /** The ResizeObservers the shell made: what each watches, and its callback. */
  observers: { targets: unknown[]; callback: () => void }[];
  /** The link the shell shows, if any. */
  link(): Any | null;
  /** The answers to page call `id`, as plain data. */
  repliesTo(id: string): Any[];
}

/** Answers of the fake frame-host, by path; a function gets the request. */
export type Route = (url: URL, init?: RequestInit) => Response | Promise<Response>;

export const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export async function turns(n = 8): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}

export interface InnerShellOptions {
  /**
   * Framed by an outer Shell (`open_artifacts_shell` names it): `true`, a loopback one; an origin, a site's (which the
   * shell speaks to only when the session lists it in `outerOrigins`).
   */
  outer?: boolean | string;
  /** More parameters of the shell's own address. */
  query?: Record<string, string>;
  /** Fields of the session frame-host answers, over the default one (which grants `sample`). */
  session?: Record<string, unknown>;
  /** What the shell's `navigator` has besides its language. */
  navigator?: Record<string, unknown>;
  /** Hears what the shell sends the outer Shell as it is sent, and may answer. */
  onOuter?: (message: Any, answer: (data: Record<string, unknown>) => void) => void;
  /** Optional fake timers for deterministic polling tests. */
  timers?: { setTimeout: (fn: () => void, ms?: number) => unknown; clearTimeout: (t: unknown) => void };
}

/** The inner shell in a vm, its page loaded. */
export async function innerShell(routes: Record<string, Route>, opts: InnerShellOptions = {}): Promise<Shell> {
  const toPage: Any[] = [];
  const toOuter: Any[] = [];
  const fetched: Fetched[] = [];
  const sockets: string[] = [];
  const streams: Any[] = [];
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const outerOrigin = typeof opts.outer === 'string' ? opts.outer : OUTER;
  const pageWin = { postMessage: (m: unknown, origin: string) => void (origin === CONTENT && toPage.push(JSON.parse(JSON.stringify(m)))) };
  const outerWin = {
    postMessage: (m: unknown, origin: string) => {
      if (origin !== outerOrigin) return;
      const sent = JSON.parse(JSON.stringify(m));
      toOuter.push(sent);
      opts.onOuter?.(sent, (data) => queueMicrotask(() => emit(data, outerWin, outerOrigin)));
    },
  };
  const made: Any[] = [];
  const byId = new Map<string, Any>();
  const frameBox = { left: 0, top: 0, width: 1280, height: 800 };
  const observers: { targets: unknown[]; callback: () => void }[] = [];
  const query = new URLSearchParams(opts.query);
  if (opts.outer) query.set('open_artifacts_shell', outerOrigin);
  const search = query.toString();
  let reloads = 0;
  const location = Object.assign(new URL(`${HERE}/f/art_x/${search ? `?${search}` : ''}`), { reload: () => void reloads++ });
  const document = stub('document');
  Object.assign(document, {
    readyState: 'complete',
    visibilityState: 'visible',
    title: '',
    activeElement: null,
    fullscreenElement: null,
    documentElement: Object.assign(stub('html'), { dataset: {} }),
    body: Object.assign(stub('body'), { append: () => undefined }),
    addEventListener: () => undefined,
    // A removed element is not in the document any more.
    getElementById: (id: string) => (byId.get(id)?.removed === false ? byId.get(id) : id === 'sampleAsk' ? null : byId.set(id, element(id)).get(id)),
    createElement: (tag: string) => {
      const el = element(tag);
      if (tag === 'iframe') {
        el.contentWindow = pageWin;
        el.getBoundingClientRect = () => ({ ...frameBox, x: frameBox.left, y: frameBox.top, right: frameBox.left + frameBox.width, bottom: frameBox.top + frameBox.height });
      }
      made.push(el);
      return el;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  // The link goes in the body: found by its id from then on.
  document.body.append = (el: Any) => {
    if (el?.id) byId.set(el.id, el);
  };
  const fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    fetched.push({ url: url.pathname + url.search, init });
    const route = routes[url.pathname.replace(/^\/f\/art_x\/api\/frame\//, '')];
    if (!route) return json({ error: { code: 'not_found', message: url.pathname } }, 404);
    return route(url, init);
  };
  class FakeSocket {
    onmessage: unknown = null;
    onopen: unknown = null;
    onclose: unknown = null;
    onerror: unknown = null;
    constructor(url: string) {
      sockets.push(url);
      streams.push(this);
    }
    close(): void {}
    send(): void {}
  }
  const win: Record<string, unknown> = {
    performance,
    location,
    document,
    history: { replaceState: () => undefined, state: null },
    navigator: { language: 'en', ...opts.navigator },
    crypto: globalThis.crypto,
    fetch,
    WebSocket: FakeSocket,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
    addEventListener: (type: string, fn: (event: unknown) => void) => void (listeners.get(type) ?? listeners.set(type, []).get(type)!).push(fn),
    removeEventListener: () => undefined,
    // Unref'd: the shell's long timers (its ready deadline, a question's ten minutes) do not hold the test run.
    setTimeout: opts.timers?.setTimeout ?? ((...args: Parameters<typeof setTimeout>) => setTimeout(...args).unref()),
    clearTimeout: opts.timers?.clearTimeout ?? ((t: ReturnType<typeof setTimeout>) => clearTimeout(t)),
    setInterval: () => 0,
    clearInterval: () => undefined,
    requestAnimationFrame: () => 0,
    ResizeObserver: class {
      readonly targets: unknown[] = [];
      readonly callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
        observers.push(this);
      }
      observe(target: unknown): void {
        this.targets.push(target);
      }
      disconnect(): void {
        this.targets.length = 0;
      }
    },
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    Response,
    console: { log: () => undefined, info: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined },
    queueMicrotask,
    structuredClone,
    getComputedStyle: () => stub('style'),
    innerWidth: 1280,
    innerHeight: 800,
  };
  win.window = win;
  win.self = win;
  win.top = win;
  win.parent = opts.outer ? outerWin : win;
  function emit(data: unknown, source: unknown, origin: string): void {
    listeners.get('message')?.forEach((fn) => fn({ data, source, origin }));
  }
  const session = {
    id: 'art_x',
    title: 'Notes',
    key: null,
    ver: 'v1',
    contract: '0.2.92',
    contentOrigin: CONTENT,
    shellOrigin: HERE,
    brokerGen: 3,
    grants: ['sample'],
    stubs: {},
    configs: { sample: {} },
    capabilities: { sample: true },
    flags: {},
    readyTimeoutS: 60,
    me: { id: 'u', name: 'Me', avatarUrl: null, color: '#000' },
    comments: { available: false, count: 0 },
    agent: { available: false, name: null },
    ...opts.session,
  };
  routes.session ??= () => json(session);
  vm.runInContext(SHELL_SRC, vm.createContext(win));
  await turns();
  const frame = made.find((el) => el.tagName === 'IFRAME');
  assert.ok(frame, 'the shell mounted the page');
  frame.fire('load');
  return {
    toPage,
    toOuter,
    fetched,
    sockets,
    streams,
    frames: () => made.filter((el) => el.tagName === 'IFRAME'),
    anchors: () => made.filter((el) => el.tagName === 'A'),
    page: (data) => emit(data, pageWin, CONTENT),
    outer: (data) => emit(data, outerWin, outerOrigin),
    reloads: () => reloads,
    frameBox,
    loadFrame: () => frame.fire('load'),
    focusFrame: (focused) => Object.assign(document, { activeElement: focused ? frame : null, hasFocus: () => focused }),
    focusWindow: (focused) => {
      document.hasFocus = () => focused;
      const type = focused ? 'focus' : 'blur';
      listeners.get(type)?.forEach((fn) => fn({ type }));
    },
    resize: () => listeners.get('resize')?.forEach((fn) => fn({ type: 'resize' })),
    observers,
    link: () => {
      const el = byId.get('sampleAsk');
      return el && !el.removed ? el : null;
    },
    repliesTo: (id) => toPage.filter((m) => m && m.id === id),
  };
}
