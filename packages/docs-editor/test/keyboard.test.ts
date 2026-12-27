import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { visibleRoom, watchVisibleRoom } from '../src/app/keyboard.ts';

interface Fake {
  innerHeight: number;
  scrollY?: number;
  viewport?: { pageTop?: number; height: number; scale?: number };
  /** Where the frame it is in starts in the window around it. */
  frameTop?: number;
}

/** Windows framed in one another, the outermost first; returns the innermost. */
function windows(...fakes: Fake[]): { view: Window; viewports: EventTarget[] } {
  const viewports: EventTarget[] = [];
  let outer: Window | null = null;
  for (const { innerHeight, scrollY = 0, viewport, frameTop } of fakes) {
    const visualViewport = Object.assign(new EventTarget(), { pageTop: scrollY, height: innerHeight, scale: 1, ...viewport });
    viewports.push(visualViewport);
    const frameElement = outer && { getBoundingClientRect: () => ({ top: frameTop ?? 0 }) };
    const view = Object.assign(new EventTarget(), { innerHeight, scrollY, visualViewport, frameElement, parent: outer as unknown });
    view.parent ??= view;
    outer = view as unknown as Window;
  }
  return { view: outer!, viewports };
}

describe('what shows of a window over an on-screen keyboard', () => {
  it('is the whole window without one', () => {
    assert.deepEqual(visibleRoom(windows({ innerHeight: 800 }).view), { top: 0, bottom: 800 });
  });

  it('ends at the keyboard in a frame, whose own viewport is still full height', () => {
    const { view } = windows({ innerHeight: 800, viewport: { height: 460 } }, { innerHeight: 760, frameTop: 40 });
    assert.deepEqual(visibleRoom(view), { top: 0, bottom: 420 });
  });

  it('moves down with a page the browser has moved up for the field being typed in', () => {
    const moved = windows({ innerHeight: 800, viewport: { pageTop: 300, height: 460 } }, { innerHeight: 760, frameTop: 40 });
    assert.deepEqual(visibleRoom(moved.view), { top: 260, bottom: 720 });
    // Safari scrolls the page for it: numbers read on an iPhone on its side.
    const scrolled = windows({ innerHeight: 137, scrollY: 193, viewport: { pageTop: 193, height: 42 } }, { innerHeight: 290, frameTop: -153 });
    assert.deepEqual(visibleRoom(scrolled.view), { top: 153, bottom: 195 });
  });

  it('is not changed by a pinch zoom', () => {
    assert.deepEqual(visibleRoom(windows({ innerHeight: 800, viewport: { pageTop: 100, height: 400, scale: 2 } }).view), { top: 0, bottom: 800 });
  });

  it('stops at a window of another origin', () => {
    const { view } = windows({ innerHeight: 800, viewport: { height: 460 } }, { innerHeight: 760 });
    Object.defineProperty(view, 'frameElement', { get: () => { throw new Error('cross-origin'); } });
    assert.deepEqual(visibleRoom(view), { top: 0, bottom: 760 });
  });

  it('tells of a change in any window around, until it is stopped', () => {
    const { view, viewports } = windows({ innerHeight: 800 }, { innerHeight: 760 });
    const controller = new AbortController();
    let calls = 0;
    watchVisibleRoom(() => calls++, controller.signal, view);
    viewports[0]!.dispatchEvent(new Event('resize'));
    viewports[0]!.dispatchEvent(new Event('scroll'));
    view.dispatchEvent(new Event('resize'));
    assert.equal(calls, 3);
    controller.abort();
    viewports[0]!.dispatchEvent(new Event('resize'));
    assert.equal(calls, 3);
  });
});
