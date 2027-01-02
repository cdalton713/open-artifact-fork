import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FOLLOW_UP_CLICK_MS,
  FOLLOW_UP_CLICK_SLOP_PX,
  OPENING_CLICK_MS,
  createLastClick,
  createOpeningClickFilter,
  guardFollowUpClicks,
  isFollowUpPress,
  swallowFollowUpClicks,
  type ClickGuardWindow,
  type FollowUpEvent,
  type FollowUpEventType,
} from '../src/clicks.ts';

/** A mouse or pointer event stand-in that records whether it was swallowed. */
function press(type: FollowUpEventType | 'blur', detail = 0, clientX = 50, clientY = 50) {
  const event = {
    type,
    detail,
    clientX,
    clientY,
    swallowed: false,
    preventDefault() {},
    stopImmediatePropagation() {
      event.swallowed = true;
    },
  };
  return event;
}

/** What the browser sends for one click, `count` being how many clicks it takes it for. */
function clickEvents(count: number, clientX = 50, clientY = 50) {
  const sent = [press('pointerdown', 0, clientX, clientY), press('mousedown', count, clientX, clientY), press('pointerup', 0, clientX, clientY), press('mouseup', count, clientX, clientY), press('click', count, clientX, clientY)];
  return count === 2 ? [...sent, press('dblclick', 2, clientX, clientY)] : sent;
}

/** A window stand-in whose clock is moved by hand. */
function fakeWindow() {
  const listeners = new Set<{ type: string; listener: (event: FollowUpEvent) => void }>();
  const timers = new Map<number, { due: number; run: () => void }>();
  let nextTimer = 1;
  let clock = 1000;
  const win: ClickGuardWindow = {
    addEventListener(type, listener) {
      listeners.add({ type, listener });
    },
    removeEventListener(type, listener) {
      for (const entry of listeners) if (entry.type === type && entry.listener === listener) listeners.delete(entry);
    },
    setTimeout(run, ms) {
      timers.set(nextTimer, { due: clock + ms, run });
      return nextTimer++;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  return {
    win,
    now: () => clock,
    /** Dispatches the events in turn; which were swallowed. */
    send(...events: ReturnType<typeof press>[]): boolean[] {
      for (const event of events) for (const entry of [...listeners]) if (entry.type === event.type) entry.listener(event);
      return events.map((event) => event.swallowed);
    },
    pass(ms: number): void {
      clock += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.due > clock) continue;
        timers.delete(id);
        timer.run();
      }
    },
    listening: () => listeners.size > 0,
  };
}

describe('follow-up clicks', () => {
  it('counts presses near the closing press and soon after it', () => {
    const origin = { x: 100, y: 100, at: 1000 };
    assert.equal(isFollowUpPress(origin, { clientX: 103, clientY: 98 }, 1200), true);
    assert.equal(isFollowUpPress(origin, { clientX: 100, clientY: 100 }, 1000 + FOLLOW_UP_CLICK_MS), true);
    assert.equal(isFollowUpPress(origin, { clientX: 100, clientY: 100 }, 1001 + FOLLOW_UP_CLICK_MS), false);
    assert.equal(isFollowUpPress(origin, { clientX: 100 + FOLLOW_UP_CLICK_SLOP_PX + 1, clientY: 100 }, 1100), false);
  });

  it('swallows the second click of a double click, and the third after it', () => {
    const page = fakeWindow();
    guardFollowUpClicks(page.win, { x: 50, y: 50, at: 1000 }, page.now);
    page.pass(400);
    assert.deepEqual(page.send(...clickEvents(2)), [true, true, true, true, true, true]);
    page.pass(400);
    assert.deepEqual(page.send(...clickEvents(3)), [true, true, true, true, true]);
    page.pass(FOLLOW_UP_CLICK_MS);
    assert.equal(page.listening(), false);
  });

  it('lets a click of its own through, at the same spot too, and is over with it', () => {
    const page = fakeWindow();
    guardFollowUpClicks(page.win, { x: 50, y: 50, at: 1000 }, page.now);
    assert.deepEqual(page.send(press('mousedown', 1), press('click', 1)), [false, false]);
    assert.equal(page.listening(), false);
    guardFollowUpClicks(page.win, { x: 50, y: 50, at: 1000 }, page.now);
    assert.deepEqual(page.send(...clickEvents(1, 300, 300)), [false, false, false, false, false]);
    assert.deepEqual(page.send(...clickEvents(2)), [false, false, false, false, false, false]);
  });

  it('leaves alone the rest of the press that closed something as it went down', () => {
    const page = fakeWindow();
    guardFollowUpClicks(page.win, { x: 50, y: 50, at: 1000 }, page.now);
    assert.deepEqual(page.send(press('pointerup'), press('mouseup', 1), press('click', 1)), [false, false, false]);
    assert.equal(page.listening(), true);
  });

  it('keeps swallowing a press that began in time until its click', () => {
    const page = fakeWindow();
    guardFollowUpClicks(page.win, { x: 50, y: 50, at: 1000 }, page.now);
    page.pass(490);
    assert.deepEqual(page.send(press('pointerdown'), press('mousedown', 2)), [true, true]);
    page.pass(700);
    assert.deepEqual(page.send(press('pointerup'), press('mouseup', 2), press('click', 2)), [true, true, true]);
    page.pass(FOLLOW_UP_CLICK_MS);
    assert.equal(page.listening(), false);
  });

  it('is over once the window loses focus or the time is up, and starts again for a later closing press', () => {
    const page = fakeWindow();
    guardFollowUpClicks(page.win, { x: 0, y: 0, at: 1000 }, page.now);
    page.send(press('blur'));
    assert.equal(page.listening(), false);
    const endFirst = guardFollowUpClicks(page.win, { x: 0, y: 0, at: 1000 }, page.now);
    page.pass(300);
    guardFollowUpClicks(page.win, { x: 50, y: 50, at: 1300 }, page.now);
    endFirst();
    page.pass(300);
    assert.equal(page.listening(), true);
    page.pass(200);
    assert.equal(page.listening(), false);
  });

  it('starts nothing for a click made with the keyboard', () => {
    const page = fakeWindow();
    swallowFollowUpClicks({ detail: 0, clientX: 0, clientY: 0, view: page.win });
    assert.equal(page.listening(), false);
    swallowFollowUpClicks({ detail: 1, clientX: 0, clientY: 0, view: page.win });
    assert.equal(page.listening(), true);
  });

  it('guards what a popup uncovers only when a click just now closed it', () => {
    const page = fakeWindow();
    const last = createLastClick(page.now);
    last.closed();
    assert.equal(page.listening(), false);
    last.note({ detail: 1, clientX: 50, clientY: 50, view: page.win });
    page.pass(FOLLOW_UP_CLICK_MS + 1);
    last.closed();
    assert.equal(page.listening(), false);
    last.note({ detail: 1, clientX: 50, clientY: 50, view: page.win });
    last.note({ detail: 0, clientX: 0, clientY: 0, view: page.win });
    last.closed();
    assert.equal(page.listening(), false);
    // A menu that opened as its button was pressed, then closed with Escape: the button can be pressed again at once.
    last.note({ detail: 1, clientX: 50, clientY: 50, view: page.win });
    last.forget();
    last.closed();
    assert.equal(page.listening(), false);
    last.note({ detail: 1, clientX: 50, clientY: 50, view: page.win });
    page.pass(20);
    last.closed();
    assert.deepEqual(page.send(...clickEvents(2)), [true, true, true, true, true, true]);
    // Quick clicks after that are the person's own, on what the popup uncovered.
    page.pass(100);
    assert.deepEqual(page.send(...clickEvents(3)), [false, false, false, false, false]);
    assert.equal(page.listening(), false);
  });
});

describe('the click that opened a dialog', () => {
  const second = { type: 'mousedown', detail: 2 };

  it('holds back its second press in the dialog and on the backdrop until a click of its own', () => {
    const filter = createOpeningClickFilter(1000);
    assert.equal(filter.holds(second, 'popup', 1300), true);
    assert.equal(filter.holds({ type: 'click', detail: 2 }, 'popup', 1310), true);
    assert.equal(filter.holds({ type: 'dblclick', detail: 2 }, 'backdrop', 1310), true);
    assert.equal(filter.holds(second, 'outside', 1310), false);
    assert.equal(filter.holds({ type: 'mousedown', detail: 1 }, 'popup', 1400), false);
    assert.equal(filter.holds(second, 'popup', 1500), false);
    assert.equal(filter.holds(second, 'backdrop', 1500), false);
  });

  it('holds a run begun within a second to its end, and none begun later in the dialog', () => {
    const run = createOpeningClickFilter(1000);
    assert.equal(run.holds(second, 'popup', 1000 + OPENING_CLICK_MS), true);
    assert.equal(run.holds({ type: 'mousedown', detail: 3 }, 'popup', 2400), true);
    const late = createOpeningClickFilter(1000);
    assert.equal(late.holds(second, 'popup', 1001 + OPENING_CLICK_MS), false);
    assert.equal(late.holds(second, 'backdrop', 1001 + OPENING_CLICK_MS), true);
  });

  it('is over with a single click in the dialog, not with the end of the one that opened it', () => {
    const filter = createOpeningClickFilter(1000);
    assert.equal(filter.holds({ type: 'click', detail: 1 }, 'backdrop', 1010), false);
    assert.equal(filter.holds({ type: 'click', detail: 0 }, 'popup', 1020), false);
    assert.equal(filter.holds(second, 'popup', 1200), true);
    filter.holds({ type: 'click', detail: 1 }, 'popup', 1300);
    assert.equal(filter.holds(second, 'popup', 1400), false);
    const back = createOpeningClickFilter(1000);
    back.end();
    assert.equal(back.holds(second, 'popup', 1100), false);
  });
});
