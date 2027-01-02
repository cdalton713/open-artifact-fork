/** A fake MCP Apps host around a card's script, for tests: no browser, just enough of a page for the script to run. */
import assert from 'node:assert/strict';
import vm from 'node:vm';

export interface Posted {
  message: { id?: number; method?: string; params?: any; result?: unknown };
  origin: string;
}

export type FakeElement = Record<string, any> & { attrs: Map<string, string>; classes: Set<string>; loads: string[] };

function scriptOf(html: string): string {
  const start = html.indexOf('<script>');
  const end = html.lastIndexOf('</script>');
  assert.ok(start >= 0 && end > start);
  return html.slice(start + '<script>'.length, end);
}

function fakeElement(id: string, contentWindow?: unknown): FakeElement {
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  const toggle = (name: string, force?: boolean) => {
    const on = force ?? !classes.has(name);
    if (on) classes.add(name); else classes.delete(name);
    return on;
  };
  const node: FakeElement = {
    id, attrs, classes, loads: [], contentWindow,
    hidden: false, textContent: '', value: '', disabled: false, onclick: null, clientWidth: 1100,
    style: { setProperty: (name: string, value: string) => attrs.set(`style ${name}`, value) },
    classList: { toggle, add: (name: string) => void toggle(name, true), remove: (name: string) => void toggle(name, false), contains: (name: string) => classes.has(name) },
    select() {}, focus() {}, remove() {}, append() {}, replaceChildren() {}, addEventListener() {},
    getAttribute: (name: string) => attrs.get(name) ?? null,
    hasAttribute: (name: string) => attrs.has(name),
    setAttribute(name: string, value: string) {
      if (name === 'src') node.loads.push(value);
      attrs.set(name, value);
    },
    removeAttribute: (name: string) => void attrs.delete(name),
    getBoundingClientRect: () => ({ height: 40 }),
    cloneNode: () => node,
    parentNode: { replaceChild() {} },
    querySelector: () => null,
    options: [], selectedOptions: [], children: [],
  };
  for (const name of ['src', 'title']) {
    Object.defineProperty(node, name, { get: () => attrs.get(name) ?? '', set: (value: string) => (name === 'src' ? node.setAttribute('src', value) : attrs.set(name, value)) });
  }
  return node;
}

/** Runs a card's script in a page with a fake parent frame. */
export function bootCard(html: string, extra: Record<string, unknown> = {}) {
  const posted: Posted[] = [];
  const toFrame: Posted[] = [];
  const listeners = new Map<string, ((event: any) => void)[]>();
  const listen = (type: string, fn: (event: any) => void) => void listeners.set(type, [...(listeners.get(type) ?? []), fn]);
  const frame = { name: 'frame', postMessage: (message: Posted['message'], origin: string) => void toFrame.push({ message, origin }) };
  const elements = new Map<string, FakeElement>();
  const get = (id: string): FakeElement => {
    if (!elements.has(id)) elements.set(id, fakeElement(id, id === 'page' ? frame : undefined));
    return elements.get(id)!;
  };
  const parent = { postMessage: (message: Posted['message'], origin: string) => void posted.push({ message, origin }) };
  // Timers wait until `fire` runs those of a given delay that were not cleared.
  let timers: { id: number; fn: () => void; ms: number }[] = [];
  let timerId = 0;
  const body = fakeElement('body');
  const root = fakeElement('html');
  const context = vm.createContext({
    JSON, Promise, URL, Intl, console,
    setTimeout: (fn: () => void, ms: number) => { timers.push({ id: ++timerId, fn, ms }); return timerId; },
    clearTimeout: (id: number) => { timers = timers.filter((timer) => timer.id !== id); },
    ResizeObserver: class { observe() {} },
    parent, navigator: { language: 'en-US' }, location: { href: 'https://view.example/view.html' },
    document: {
      documentElement: root, body, hidden: false,
      getElementById: get,
      createElement: (tag: string) => (tag === 'iframe' ? get('page') : fakeElement(tag)),
      addEventListener: listen,
    },
    addEventListener: listen,
    ...extra,
  });
  Object.assign(context, { window: context });
  // The site's card has no frame until it has a page.
  vm.runInContext(scriptOf(html), context);
  const fireEvent = (type: string, event: unknown) => { for (const listener of listeners.get(type) ?? []) listener(event); };
  const emit = (source: unknown, origin: string, data: unknown) => fireEvent('message', { source, origin, data });
  const sent = (method: string) => posted.map((p) => p.message).filter((m) => m.method === method);
  return {
    posted, toFrame, emit, parent, frame, elements, body, root, get, sent, fireEvent,
    /** Lets promises settle. */
    settle: () => new Promise((resolve) => setImmediate(resolve)),
    fire(ms: number) {
      const due = timers.filter((timer) => timer.ms === ms);
      timers = timers.filter((timer) => timer.ms !== ms);
      for (const timer of due) timer.fn();
    },
    pending: (ms: number) => timers.filter((timer) => timer.ms === ms).length,
    /** A host message. */
    host: (method: string, params: unknown) => emit(parent, 'null', { jsonrpc: '2.0', method, params }),
    /** The host's answer to the latest request of `method`. */
    async answer(method: string, reply: { result?: unknown; error?: unknown }) {
      const request = sent(method).at(-1);
      assert.ok(request, `no ${method} was asked`);
      emit(parent, 'null', { jsonrpc: '2.0', id: request.id, ...reply });
      await new Promise((resolve) => setImmediate(resolve));
    },
    /** Answers `ui/initialize`. */
    async connect(hostCapabilities: unknown = {}, hostContext: unknown = {}, hostInfo?: unknown) {
      await this.answer('ui/initialize', { result: { protocolVersion: '2026-01-26', hostCapabilities, hostContext, ...(hostInfo ? { hostInfo } : {}) } });
    },
    click: (id: string) => get(id).onclick?.(),
  };
}

/** A value made in the card's context, as a plain one of this realm. */
export const plain = (value: unknown): any => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
