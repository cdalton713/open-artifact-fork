/** Tests of how wide comment cards are, what a new comment's "Send to" box starts as, and the room the page leaves. */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createComments, type CommentsAdapter } from '../src/index.ts';
import { heldLeft, holdCard, keepCardWidth, moveEdge, openingWidth, roomBeside, useCardWidth, widestCard, type CardEdge, type Span } from '../src/collab/card-width.ts';
import { sendChoice } from '../src/collab/send-choice.ts';
import { isPhone, uncoveredScrollbar } from '../src/collab/page-fit.ts';

const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const items = new Map<string, string>();
const store = (value: Partial<Storage>): void => void Object.defineProperty(globalThis, 'localStorage', { value, configurable: true });

beforeEach(() => {
  items.clear();
  store({ getItem: (key) => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value), removeItem: (key) => void items.delete(key) });
});
afterEach(() => {
  if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
  else delete (globalThis as { localStorage?: Storage }).localStorage;
});

describe('the width of a comment card', () => {
  const card: Span = { left: 400, width: 330 };
  const wide: Span = { left: 400, width: 500 };
  const small: Span = { left: 8, width: 284 };

  it('follows the edge that moves, the other staying where it is', () => {
    const cases: [Span, CardEdge, number, number, Span | null][] = [
      [card, 'right', 100, 1000, { left: 400, width: 430 }],
      [card, 'left', -100, 1000, { left: 300, width: 430 }],
      // Less than a pixel is no move.
      [card, 'right', 0.4, 1000, null],
      // No narrower than its own width…
      [wide, 'right', -500, 1000, { left: 400, width: 330 }],
      [wide, 'left', 500, 1000, { left: 570, width: 330 }],
      [card, 'left', 50, 1000, null],
      // …and no further than 8px from the side it moves to.
      [card, 'right', 900, 1000, { left: 400, width: 592 }],
      [card, 'left', -900, 1000, { left: 8, width: 722 }],
      // A surface with no room for its own width leaves nothing to move.
      [small, 'right', -50, 300, null],
      [small, 'right', 50, 300, null],
    ];
    for (const [start, edge, by, surface, moved] of cases) assert.deepEqual(moveEdge(start, edge, by, 330, surface), moved, `${edge} ${by} from ${start.left}+${start.width} in ${surface}`);
  });

  it('opens as chosen, never under its own, as far as the surface goes', () => {
    assert.equal(openingWidth(330, 0, 1000), 330);
    assert.equal(openingWidth(330, 500, 1000), 500);
    assert.equal(openingWidth(300, 310, 1000), 310);
    assert.equal(openingWidth(330, 310, 1000), 330);
    assert.equal(openingWidth(330, 500, 300), 284);
    assert.equal(widestCard(1000), 984);
    assert.equal(widestCard(10), 0);
  });

  it('beside a pin takes the side with more room, and leaves the pin in view', () => {
    const opens = (chosen: number, pin: number, surface = 1000): number => openingWidth(330, chosen, surface, roomBeside({ left: pin, width: 36 }, 6, surface));
    assert.equal(opens(0, 100), 330);
    assert.equal(opens(500, 100), 500);
    assert.equal(opens(900, 100), 850);
    assert.equal(opens(900, 800), 786);
    assert.equal(opens(900, 200, 500), 330);
  });

  it('keeps a resized card where it was left as its pin moves or grows', () => {
    const pin: Span = { left: 300, width: 36 };
    const after = holdCard(342, pin);
    assert.equal(heldLeft(after, pin), 342);
    assert.equal(heldLeft(after, { left: 100, width: 36 }), 142);
    assert.equal(heldLeft(after, { left: 300, width: 60 }), 366);
    const before = holdCard(120, pin);
    assert.equal(heldLeft(before, { left: 500, width: 36 }), 320);
    assert.equal(heldLeft(before, { left: 300, width: 60 }), 120);
  });

  it('is kept in the browser for the next visit', () => {
    useCardWidth.setState({ chosen: 420.5 });
    keepCardWidth();
    assert.deepEqual([...items], [['open-artifacts:comment-card-width', '420.5']]);
    useCardWidth.setState({ chosen: 0 });
    keepCardWidth();
    assert.equal(items.size, 0);
    store({ setItem: () => assert.fail('no room') });
    useCardWidth.setState({ chosen: 500 });
    assert.doesNotThrow(keepCardWidth);
    useCardWidth.setState({ chosen: 0 });
  });
});

describe('the "Send to" box of a new comment', () => {
  const adapter = (own?: string): CommentsAdapter<string> => ({
    parse: (text) => text,
    serialize: (anchor) => anchor,
    label: (anchor) => anchor,
    canComment: () => true,
    canSendToAgent: () => true,
    wholeArtifact: () => 'all',
    parksDrafts: true,
    ...(own === undefined ? {} : { sendChoiceOf: () => own }),
  });

  it('starts unticked, then as the person last left it', () => {
    const { getState: state } = createComments(adapter()).store;
    state().setDraft('A');
    assert.equal(state().sendNew, false);
    state().setSendNew(true, true);
    state().setDraft(null);
    state().setDraft('B');
    assert.equal(state().sendNew, true);
    // On the whole artifact too, and in another editor of this browser.
    state().setDraft('all');
    assert.equal(state().sendNew, true);
    const elsewhere = createComments(adapter()).store.getState;
    elsewhere().setDraft('C');
    assert.equal(elsewhere().sendNew, true);
    elsewhere().setSendNew(false, true);
    state().setDraft(null);
    state().setDraft('A');
    assert.equal(state().sendNew, false);
  });

  it('changes one comment alone where the person did not use the box itself', () => {
    const { getState: state } = createComments(adapter()).store;
    state().setDraft('A');
    state().setSendNew(true, true);
    state().setDraftText('Look');
    state().setSendNew(false);
    // Moved to another spot with its words: still the same comment.
    state().setDraft('B');
    assert.equal(state().sendNew, false);
    state().setDraft(null);
    state().setDraft('C');
    assert.equal(state().sendNew, true);
  });

  it('belongs to one artifact where its page asks for that', () => {
    sendChoice().keep(false);
    const { getState: first } = createComments(adapter('one')).store;
    first().setDraft('A');
    first().setSendNew(true, true);
    assert.equal(sendChoice('one').last(), true);
    assert.equal(sendChoice('two').last(), false);
    assert.equal(sendChoice().last(), false);
    sendChoice().keep(true);
    assert.equal(sendChoice('two').last(), false);
  });

  it('starts unticked where the browser keeps nothing', () => {
    store({
      getItem: () => {
        throw new Error('blocked');
      },
    });
    assert.equal(sendChoice().last(), false);
    assert.doesNotThrow(() => sendChoice().keep(true));
  });
});

describe('the room a page leaves the comments', () => {
  it('counts a scrollbar the window does not keep clear', () => {
    const room = { besideThePage: uncoveredScrollbar(15, 1000, 985), overThePage: uncoveredScrollbar(15, 1000, 1000), takesNone: uncoveredScrollbar(0, 1000, 1000) };
    assert.deepEqual(room, { besideThePage: 0, overThePage: 15, takesNone: 0 });
  });

  it('knows a phone from a tablet and a computer', () => {
    const agents: Record<string, string> = {
      phone: 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
      iPhone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
      tablet: 'Mozilla/5.0 (Linux; Android 16; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
      computer: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
    };
    assert.deepEqual(Object.keys(agents).filter((device) => isPhone(agents[device]!)), ['phone', 'iPhone']);
  });
});
