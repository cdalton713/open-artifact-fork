import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { countUp } from '../src/services/count-player.ts';

/** One text node in an element, and a clock that moves only when told to. */
class Page extends EventTarget {
  readonly text = { data: '$1,200 raised' };
  now = 0;
  frames: FrameRequestCallback[] = [];
  readonly element: HTMLElement;

  constructor() {
    super();
    this.element = Object.assign(Object.create(null), { ownerDocument: { defaultView: this } });
  }

  tick(ms: number): void {
    this.now += ms;
    for (const frame of this.frames.splice(0)) frame(this.now);
  }
}

describe('counting up', () => {
  let page: Page;
  const kept = new Map<string, PropertyDescriptor | undefined>();
  const put = (name: string, value: unknown): void => {
    kept.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };

  beforeEach(() => {
    page = new Page();
    const nodes = [page.text];
    put('document', { createTreeWalker: () => ({ nextNode: () => nodes.shift() ?? null }) });
    put('NodeFilter', { SHOW_TEXT: 4 });
    put('performance', { now: () => page.now });
    put('requestAnimationFrame', (frame: FrameRequestCallback) => page.frames.push(frame));
    put('cancelAnimationFrame', () => { page.frames = []; });
  });
  afterEach(() => {
    for (const [name, before] of kept) {
      if (before) Object.defineProperty(globalThis, name, before);
      else Reflect.deleteProperty(globalThis, name);
    }
    kept.clear();
  });

  it('ends on the number as it was written', () => {
    countUp(page.element, { from: 0, duration: 1000, delay: 0 });
    assert.equal(page.text.data, '$0 raised');
    page.tick(500);
    assert.equal(page.text.data, '$1,050 raised');
    page.tick(500);
    assert.equal(page.text.data, '$1,200 raised');
    assert.equal(page.frames.length, 0);
  });

  it('prints the final number, and stays there', () => {
    countUp(page.element, { from: 0, duration: 1000, delay: 0 });
    page.tick(100);
    page.dispatchEvent(new Event('beforeprint'));
    assert.equal(page.text.data, '$1,200 raised');
    assert.equal(page.frames.length, 0);
    page.tick(100);
    assert.equal(page.text.data, '$1,200 raised');
  });

  it('leaves text alone that someone changed meanwhile', () => {
    countUp(page.element, { from: 0, duration: 1000, delay: 0 });
    page.text.data = '$900 raised';
    page.dispatchEvent(new Event('beforeprint'));
    assert.equal(page.text.data, '$900 raised');
  });

  it('puts the number back when stopped', () => {
    const stop = countUp(page.element, { from: 0, duration: 1000, delay: 0 });
    page.tick(100);
    stop();
    assert.equal(page.text.data, '$1,200 raised');
  });
});
