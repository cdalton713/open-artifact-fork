import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createFrameFocus, wentIn, type FrameMayFocus, type FrameVisit } from '../src/frame-focus-guard.ts';

const away: FrameVisit = { overFor: null, outsideFor: Infinity, outsideBy: null, typing: false, used: false };

describe('a person went into a frame', () => {
  it('when the pointer came over it in the last 1500 ms', () => {
    assert.ok(wentIn({ ...away, overFor: 1500, typing: true, outsideFor: 200, outsideBy: 'key', used: true }));
    assert.ok(!wentIn({ ...away, overFor: 1501 }));
    assert.ok(!wentIn(away));
  });

  it('when they pressed in it later: the browser takes the page as used, and nothing outside was', () => {
    assert.ok(wentIn({ ...away, overFor: 9000, used: true }));
    assert.ok(wentIn({ ...away, overFor: 9000, used: true, outsideFor: 800, outsideBy: 'pointer' }));
    assert.ok(wentIn({ ...away, used: true, outsideFor: 5001, outsideBy: 'key' }), 'a tap: no pointer rests on it');
    assert.ok(wentIn({ ...away, used: true, outsideFor: 800, outsideBy: 'touch' }));
  });

  it('when Tab or Enter took them there', () => {
    assert.ok(wentIn({ ...away, outsideFor: 5, outsideBy: 'entering key', used: true }));
    assert.ok(!wentIn({ ...away, outsideFor: 101, outsideBy: 'entering key', used: true }));
  });

  it('not when its page took the focus while they typed or turned the slide', () => {
    assert.ok(!wentIn({ ...away, outsideFor: 400, outsideBy: 'key', used: true }));
    assert.ok(!wentIn({ ...away, overFor: 9000, outsideFor: 400, outsideBy: 'key', used: true, typing: true }));
    assert.ok(!wentIn({ ...away, outsideFor: 400, outsideBy: 'pointer', used: true }));
    assert.ok(!wentIn({ ...away, outsideFor: 400, outsideBy: 'touch', used: true, typing: true }));
  });
});

/** A page with frames `card`, `embed` and `video`, and the focus where `state` says. */
function page() {
  const state: { now: number; focused: string | null | undefined; used: boolean } = { now: 0, focused: null, used: false };
  const back: string[] = [];
  const took: string[] = [];
  const may: Record<string, FrameMayFocus> = { card: 'visited', other: 'visited', embed: 'never', video: 'always' };
  const focus = createFrameFocus<string>(
    {
      now: () => state.now,
      focused: () => state.focused,
      typing: () => true,
      used: () => state.used,
      takeBack(frame) {
        back.push(frame);
        state.focused = null;
      },
    },
    { mayFocus: (frame) => may[frame]!, took: (frame) => took.push(frame) },
  );
  return { state, back, took, focus };
}

describe('the focus', () => {
  it('is taken back from a page that took it by itself', () => {
    const { state, back, took, focus } = page();
    state.focused = 'card';
    assert.equal(focus.look(), false);
    assert.deepEqual([back, took], [['card'], ['card']]);
  });

  it('stays with a card the person went into, until it is elsewhere', () => {
    const { state, back, focus } = page();
    focus.pointerOver('card');
    state.now = 1000;
    state.focused = 'card';
    assert.equal(focus.look(), true);
    focus.pointerOver(null);
    state.now = 60_000;
    assert.equal(focus.look(), true);
    state.focused = undefined;
    assert.equal(focus.look(), true, 'another window for a while');
    state.focused = 'card';
    assert.equal(focus.look(), true);
    state.focused = null;
    assert.equal(focus.look(), false);
    state.focused = 'card';
    focus.look();
    assert.deepEqual(back, ['card']);
  });

  it('is not one card\'s for having been another\'s', () => {
    const { state, back, focus } = page();
    focus.pointerOver('card');
    state.focused = 'card';
    focus.look();
    state.focused = 'other';
    focus.look();
    assert.deepEqual(back, ['other']);
  });

  it('never stays with an embed, and always with a frame of the editor\'s', () => {
    const { state, back, focus } = page();
    focus.pointerOver('embed');
    state.focused = 'embed';
    focus.look();
    assert.deepEqual(back, ['embed']);
    state.focused = 'video';
    assert.equal(focus.look(), true);
    assert.deepEqual(back, ['embed']);
  });
});
