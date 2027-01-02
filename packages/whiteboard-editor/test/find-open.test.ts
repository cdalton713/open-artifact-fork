/** What the find keys do where they are pressed, and opening the find bar over a menu or panel. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answerFindKey, createFindOpener, type FindBarPage, type FindKeyMoment } from '../src/find/find-open.ts';

const press = (key: FindKeyMoment['key'], over: Partial<FindKeyMoment> = {}) =>
  answerFindKey({ key, composing: false, embedded: false, editable: true, groups: false, open: false, taken: false, ...over });

describe('find keys', () => {
  it('open the bar, and step once it is open', () => {
    assert.equal(press('find'), 'find');
    assert.equal(press('find', { open: true }), 'find');
    assert.equal(press('replace'), 'replace');
    assert.equal(press(1), 'find');
    assert.equal(press(-1), 'find');
    assert.equal(press(1, { open: true }), 'step');
    assert.equal(press(-1, { open: true }), 'step');
  });

  it('do nothing over a dialog, and keep the browser from finding there', () => {
    for (const key of ['find', 'replace', 1, -1] as const) for (const open of [false, true]) assert.equal(press(key, { taken: true, open }), 'hold');
  });

  it('are held while an input method composes, the replace key left alone', () => {
    assert.equal(press('find', { composing: true }), 'hold');
    assert.equal(press(1, { composing: true, open: true }), 'hold');
    assert.equal(press('replace', { composing: true }), 'leave');
  });

  it('leave \u2318G to grouping while it would group', () => {
    assert.equal(press(1, { groups: true }), 'leave');
    assert.equal(press(1, { groups: true, open: true }), 'leave');
    assert.equal(press(1, { groups: true, taken: true }), 'leave');
    assert.equal(press('find', { groups: true }), 'find');
  });

  it('leave the replace key to the browser on a board that cannot be edited', () => {
    assert.equal(press('replace', { editable: false }), 'leave');
    assert.equal(press('replace', { editable: false, taken: true }), 'leave');
    assert.equal(press('find', { editable: false }), 'find');
  });

  it('are the page\u2019s that shows the board inside itself', () => {
    for (const key of ['find', 'replace', 1, -1] as const) for (const composing of [false, true]) assert.equal(press(key, { embedded: true, composing, open: true, taken: true }), 'leave');
  });
});

/** A page whose menu goes after `closesAfter` asks, with its frames run by hand. */
function pageWith({ closesAfter = 1, covered = true, taken = false, inert = false, takesFocus = true } = {}) {
  const queue: Array<() => void> = [];
  const state = { covered, taken, inert, takesFocus, asks: 0, shows: 0 };
  const page: FindBarPage = {
    taken: () => state.taken,
    covered: () => state.covered,
    uncover: () => {
      state.asks += 1;
      if (state.asks >= closesAfter) state.covered = false;
    },
    inert: () => state.inert,
    show: () => {
      state.shows += 1;
      return state.takesFocus;
    },
  };
  const opener = createFindOpener({ soon: (run) => queue.push(run), frame: (run) => queue.push(run) });
  const look = (): boolean => {
    const run = queue.shift();
    run?.();
    return run !== undefined;
  };
  const looks = (): number => {
    let count = 0;
    while (look()) count += 1;
    return count;
  };
  return { state, page, opener, look, looks };
}

describe('opening the find bar', () => {
  it('opens at once with nothing over the page, and says when the field did not take the focus', () => {
    const plain = pageWith({ covered: false });
    assert.equal(plain.opener.open(plain.page), true);
    assert.deepEqual([plain.state.shows, plain.state.asks, plain.looks()], [1, 0, 0]);
    const deaf = pageWith({ covered: false, takesFocus: false });
    assert.equal(deaf.opener.open(deaf.page), false);
    assert.equal(deaf.looks(), 0);
  });

  it('stays shut under a dialog and on a board that is not shown yet', () => {
    for (const page of [pageWith({ taken: true }), pageWith({ covered: false, inert: true })]) {
      assert.equal(page.opener.open(page.page), true);
      assert.deepEqual([page.state.shows, page.state.asks, page.looks()], [0, 0, 0]);
    }
  });

  it('closes a menu first and opens right after', () => {
    const { state, page, opener, looks } = pageWith();
    assert.equal(opener.open(page), true);
    assert.deepEqual([state.asks, state.shows], [1, 0]);
    assert.equal(looks(), 1);
    assert.deepEqual([state.asks, state.shows], [1, 1]);
  });

  it('asks again at the 7th, 13th and 19th look', () => {
    const asked: number[] = [];
    const { state, page, opener, look } = pageWith({ closesAfter: 99 });
    opener.open(page);
    for (let count = 0; ; count++) {
      const before = state.asks;
      if (!look()) {
        assert.equal(count, 40, 'given up after 40 looks');
        break;
      }
      if (state.asks > before) asked.push(count);
    }
    assert.deepEqual(asked, [6, 12, 18]);
    assert.equal(state.shows, 0);
    const nested = pageWith({ closesAfter: 2 });
    nested.opener.open(nested.page);
    assert.equal(nested.looks(), 8, 'the menu under the one closed goes at the 7th look');
    assert.equal(nested.state.shows, 1);
  });

  it('tries again until the field has the focus', () => {
    const { state, page, opener, look, looks } = pageWith({ takesFocus: false });
    opener.open(page);
    look();
    look();
    assert.equal(state.shows, 2);
    state.takesFocus = true;
    assert.equal(looks(), 1);
    assert.equal(state.shows, 3);
  });

  it('gives up for a dialog opened meanwhile, a newer opening, or the bar going away', () => {
    const dialog = pageWith();
    dialog.opener.open(dialog.page);
    dialog.state.taken = true;
    assert.equal(dialog.looks(), 1);
    assert.equal(dialog.state.shows, 0);
    const twice = pageWith({ closesAfter: 99 });
    twice.opener.open(twice.page);
    twice.opener.open(twice.page);
    twice.state.covered = false;
    twice.looks();
    assert.equal(twice.state.shows, 1);
    const gone = pageWith();
    gone.opener.open(gone.page);
    gone.opener.cancel();
    gone.looks();
    assert.equal(gone.state.shows, 0);
  });
});
