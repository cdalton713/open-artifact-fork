/**
 * The script with a page's behaviors, when it does not arrive with the page (the server restarted in between): the
 * runtime asks for it again after one second, then two, four and eight, and leaves no script element behind.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import vm from 'node:vm';
import { clientScriptFromSource } from '../src/frame/local.ts';

const RUNTIME_SRC = clientScriptFromSource(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'runtime.ts'));
const BEHAVIORS = '/_runtime/open-artifacts-page.js';

/** A script element as the runtime meets it. */
class ScriptElement extends EventTarget {
  removed = false;
  private address: string;
  constructor(address = '') {
    super();
    this.address = address;
  }
  set src(value: string) {
    this.address = value;
  }
  get src(): string {
    return new URL(this.address, 'http://art_x.frame.localhost').href;
  }
  getAttribute(name: string): string | null {
    return name === 'src' ? this.address : null;
  }
  remove(): void {
    this.removed = true;
  }
}

/** The runtime in a vm. `added`: the script elements it put into the document; `fails`: one of the page's own did not load. */
function page(): { added: ScriptElement[]; fails(src: string): void } {
  const added: ScriptElement[] = [];
  const listeners = new Map<string, Set<(event: unknown) => void>>();
  const el = () => ({ style: {}, setAttribute: () => undefined, remove: () => undefined, addEventListener: () => undefined, append: () => undefined, appendChild: () => undefined });
  const head = { ...el(), append: (script: ScriptElement) => void added.push(script) };
  const win: Record<string, unknown> = {
    __OPEN_ARTIFACTS_FRAME: { shellOrigin: 'http://127.0.0.1:1', id: 'art_x', grants: [], stubs: [], contract: '0.2.92' },
    location: { pathname: '/_f/abc/' },
    document: {
      readyState: 'complete',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      createElement: (name: string) => (name === 'script' ? new ScriptElement() : el()),
      head,
      documentElement: el(),
      body: el(),
      querySelectorAll: () => [],
    },
    addEventListener: (name: string, fn: (event: unknown) => void) => void (listeners.get(name) ?? listeners.set(name, new Set()).get(name))?.add(fn),
    removeEventListener: (name: string, fn: (event: unknown) => void) => void listeners.get(name)?.delete(fn),
    navigator: {},
    crypto: globalThis.crypto,
    HTMLScriptElement: ScriptElement,
    Event,
    DOMException,
    TextEncoder,
    TextDecoder,
    URL,
    queueMicrotask,
    AbortController,
    MessageChannel,
    structuredClone,
    performance: { now: () => Date.now() },
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
    console: { log: () => undefined, info: () => undefined, debug: () => undefined, warn: () => undefined, error: () => undefined },
    requestAnimationFrame: () => undefined,
    parent: { postMessage: () => undefined },
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(RUNTIME_SRC, win);
  return {
    added,
    fails: (src) => {
      for (const listener of [...(listeners.get('error') ?? [])]) listener({ type: 'error', target: new ScriptElement(src) });
    },
  };
}

describe("the script with a page's behaviors", () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
  afterEach(() => mock.timers.reset());

  it('is asked for again when it did not arrive: after 1, 2, 4 and 8 seconds, then no more', () => {
    const { added, fails } = page();
    fails(BEHAVIORS);
    for (const [i, wait] of [1000, 2000, 4000, 8000].entries()) {
      mock.timers.tick(wait - 1);
      assert.equal(added.length, i, `asked before ${wait} ms`);
      mock.timers.tick(1);
      assert.equal(added.length, i + 1, `not asked after ${wait} ms`);
      assert.equal(added[i]?.getAttribute('src'), BEHAVIORS);
      added[i]?.dispatchEvent(new Event('error'));
      assert.equal(added[i]?.removed, true, 'the element stayed');
    }
    mock.timers.tick(60_000);
    assert.equal(added.length, 4);
  });

  it('once it is there, is not asked for again, and its element is gone', () => {
    const { added, fails } = page();
    fails(BEHAVIORS);
    mock.timers.tick(1000);
    added[0]?.dispatchEvent(new Event('load'));
    assert.equal(added[0]?.removed, true);
    // A copy the page made of it, say.
    fails(BEHAVIORS);
    mock.timers.tick(60_000);
    assert.equal(added.length, 1);
  });

  it("a script of the page's own that did not load is the page's to handle", () => {
    const { added, fails } = page();
    fails('chart.js');
    mock.timers.tick(60_000);
    assert.equal(added.length, 0);
  });
});
