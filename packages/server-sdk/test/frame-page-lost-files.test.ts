/**
 * The pictures and style sheets of a page whose server could not be reached (client/page/lost-files.ts), and Safari's
 * observers as a page leaves (client/page/safari-observers.ts): the window's events, with the elements stood in for.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

class FileElement {
  isConnected = true;
  naturalWidth = 0;
  readonly currentSrc = '';
  readonly relList = { contains: (word: string): boolean => (this.attributes.get('rel') ?? '').split(' ').includes(word) };
  /** Every address it was given, in order. */
  readonly given: string[] = [];
  readonly attributes: Map<string, string>;
  constructor(attributes: Record<string, string>) {
    this.attributes = new Map(Object.entries(attributes));
  }
  get src(): string {
    return this.attributes.get('src') ?? '';
  }
  get href(): string {
    return this.attributes.get('href') ?? '';
  }
  getAttribute = (name: string): string | null => this.attributes.get(name) ?? null;
  removeAttribute = (name: string): void => void this.attributes.delete(name);
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    this.given.push(value);
  }
}
class Picture extends FileElement {}
class Link extends FileElement {}
class Timing {
  readonly responseStatus: number;
  constructor(responseStatus: number) {
    this.responseStatus = responseStatus;
  }
}

const ORIGIN = 'http://page.localhost:1';
const win = new EventTarget() as Any;
const doc = Object.assign(new EventTarget(), { hidden: false }) as Any;
const timings = new Map<string, Timing>();
/** The window's listeners of the last case go with it. */
let listening = new AbortController();
Object.assign(globalThis, {
  window: globalThis, document: doc, location: { origin: ORIGIN, pathname: '/_f/v1/' },
  HTMLImageElement: Picture, HTMLLinkElement: Link, PerformanceResourceTiming: Timing,
  addEventListener: (type: string, fn: Any, options: Any) => win.addEventListener(type, fn, { ...(typeof options === 'object' ? options : {}), signal: listening.signal }),
  performance: { getEntriesByName: (address: string) => (timings.has(address) ? [timings.get(address)] : []) },
});
const { loadLostFilesAgain } = await import('../src/frame/client/page/lost-files.ts');
const { stopObserversOnLeave } = await import('../src/frame/client/page/safari-observers.ts');

/** `file` could not be loaded. */
const fail = (file: FileElement): void => void win.dispatchEvent(Object.defineProperty(new Event('error'), 'target', { value: file }));
const picture = (name = 'photo.png'): Picture => new Picture({ src: `${ORIGIN}/_f/v1/${name}` });

describe('files lost while the server could not be reached', () => {
  let answers: number[];
  let asked: number;
  const ask = async (): Promise<number> => (asked++, answers.length > 1 ? answers.shift()! : answers[0]!);
  /** `ms` pass, and what they set off is through. */
  const pass = async (ms: number): Promise<void> => {
    mock.timers.tick(ms);
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };
  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout'] });
    mock.method(Math, 'random', () => 0);
    asked = 0;
    answers = [200];
    loadLostFilesAgain(ask);
  });
  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
    listening.abort();
    listening = new AbortController();
    timings.clear();
    doc.hidden = false;
  });

  it('are loaded again once it answers, asked after one second, then two, four and eight', async () => {
    answers = [0, 503, 0, 0, 0, 200];
    const lost = [picture(), new Link({ rel: 'stylesheet', href: `${ORIGIN}/_f/v1/a.css` })];
    lost.forEach(fail);
    const seconds: number[] = [];
    for (let second = 1; second <= 40; second++) {
      const before = asked;
      await pass(1000);
      if (asked > before) seconds.push(second);
    }
    assert.deepEqual(seconds, [1, 3, 7, 15, 23, 31]);
    assert.deepEqual(lost.map((file) => file.given), [[`${ORIGIN}/_f/v1/photo.png`], [`${ORIGIN}/_f/v1/a.css`]]);
  });

  it('are not a script, a file of another site, or one the server said it does not have', async () => {
    const elsewhere = new Picture({ src: 'https://example.com/a.png' });
    const icon = new Link({ rel: 'icon', href: `${ORIGIN}/_f/v1/icon.png` });
    const missing = picture('missing.png');
    timings.set(missing.src, new Timing(404));
    for (const file of [elsewhere, icon, missing, new FileElement({ src: `${ORIGIN}/_f/v1/a.js` })]) fail(file);
    await pass(60_000);
    assert.equal(asked, 0);
  });

  it('are left alone once they show, were taken out, or have another address', async () => {
    const [shown, gone, changed] = [picture('a.png'), picture('b.png'), picture('c.png')];
    [shown, gone, changed].forEach(fail);
    shown.naturalWidth = 20;
    gone.isConnected = false;
    changed.attributes.set('src', `${ORIGIN}/_f/v1/d.png`);
    await pass(1000);
    assert.equal(asked, 1);
    assert.deepEqual([shown, gone, changed].flatMap((file) => file.given), []);
  });

  it('are given up when the server says the page is gone, or refuses a fourth time', async () => {
    for (const [status, times] of [[410, 1], [403, 4]] as const) {
      asked = 0;
      answers = [status];
      const lost = picture();
      fail(lost);
      await pass(1000);
      for (let i = 0; i < 20; i++) await pass(8000);
      assert.equal(asked, times, String(status));
      assert.deepEqual(lost.given, []);
    }
  });

  it('wait for a person who is away, and are asked about as they come back or the network does', async () => {
    fail(picture());
    doc.hidden = true;
    await pass(60_000);
    assert.equal(asked, 0);
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    await pass(1000);
    assert.equal(asked, 1);

    answers = [0];
    const lost = picture();
    fail(lost);
    for (let i = 0; i < 6; i++) await pass(8000);
    answers = [200];
    win.dispatchEvent(new Event('online'));
    await pass(1000);
    assert.equal(lost.given.length, 1, 'one second after the network is back, not eight');
  });
});

describe("Safari's observers as a page leaves", () => {
  class Observer {
    readonly log: string[] = [];
    observe(target: string): void {
      this.log.push(target);
    }
    disconnect(): void {
      this.log.push('stopped');
    }
  }
  const leave = (persisted: boolean): void => {
    win.dispatchEvent(Object.assign(new Event('pagehide'), { persisted }));
    win.dispatchEvent(new Event('unload'));
  };
  const start = (safari: boolean): Observer => {
    class Fresh extends Observer {
      override observe(target: string): void {
        super.observe(target);
      }
    }
    Object.assign(globalThis, { MutationObserver: Fresh });
    if (safari) Object.assign(globalThis, { GestureEvent: class {} });
    else Reflect.deleteProperty(globalThis, 'GestureEvent');
    stopObserversOnLeave();
    return new Fresh();
  };
  afterEach(() => {
    listening.abort();
    listening = new AbortController();
  });

  it('stop, and start no more', () => {
    const observer = start(true);
    observer.observe('body');
    observer.observe('head');
    leave(false);
    observer.observe('body');
    assert.deepEqual(observer.log, ['body', 'head', 'stopped']);
  });
  it('go on in a page kept for the Back button, until that goes too', () => {
    const observer = start(true);
    observer.observe('body');
    leave(true);
    observer.observe('head');
    assert.deepEqual(observer.log, ['body', 'head']);
    leave(false);
    assert.equal(observer.log.at(-1), 'stopped');
  });
  it('are left alone in every other browser', () => {
    const observer = start(false);
    observer.observe('body');
    leave(false);
    assert.deepEqual(observer.log, ['body']);
  });
});
