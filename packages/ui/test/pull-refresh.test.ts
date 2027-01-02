import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { holdPull, PULL_HELD_ATTRIBUTE, PULL_RELEASE_MS } from '../src/pull-refresh.ts';

function phone({ userAgent = 'Mozilla/5.0 (Linux; Android 15)', touch = true, framed = false } = {}) {
  const held = new Set<string>();
  let frames: Array<() => void> = [];
  let timers: Array<{ at: number; run: () => void }> = [];
  let now = 0;
  const view = {
    navigator: { userAgent },
    parent: null as unknown,
    document: {
      documentElement: {
        toggleAttribute(name: string, force: boolean) {
          if (force) held.add(name);
          else held.delete(name);
          return force;
        },
      },
    },
    matchMedia: () => ({ matches: touch }),
    requestAnimationFrame: (run: () => void) => frames.push(run),
    setTimeout: (run: () => void, ms: number) => timers.push({ at: now + ms, run }),
  };
  view.parent = framed ? {} : view;
  return {
    view,
    isHeld: () => held.has(PULL_HELD_ATTRIBUTE),
    frame() {
      const due = frames;
      frames = [];
      for (const run of due) run();
    },
    wait(ms: number) {
      now += ms;
      const due = timers.filter(({ at }) => at <= now);
      timers = timers.filter(({ at }) => at > now);
      for (const { run } of due) run();
    },
  };
}

describe('holdPull', () => {
  it('holds the page from two frames after the first popup opens to half a second after the last closes', () => {
    const { view, isHeld, frame, wait } = phone();
    const menu = holdPull(view);
    frame();
    assert.equal(isHeld(), false);
    frame();
    assert.equal(isHeld(), true);
    const dialog = holdPull(view);
    menu?.();
    menu?.();
    wait(PULL_RELEASE_MS);
    assert.equal(isHeld(), true);
    dialog?.();
    wait(PULL_RELEASE_MS - 1);
    assert.equal(isHeld(), true);
    wait(1);
    assert.equal(isHeld(), false);
  });

  it('never holds it for a popup gone before it was drawn for long', () => {
    const { view, isHeld, frame, wait } = phone();
    holdPull(view)?.();
    wait(PULL_RELEASE_MS);
    frame();
    frame();
    assert.equal(isHeld(), false);
  });

  it('leaves alone other systems, a mouse, and a page in a frame', () => {
    for (const other of [phone({ userAgent: 'Mozilla/5.0 (Macintosh)' }), phone({ touch: false }), phone({ framed: true })]) {
      assert.equal(holdPull(other.view), undefined);
    }
  });
});
