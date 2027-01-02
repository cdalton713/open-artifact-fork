import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_STEPS, STEP_ANSWER_MS, createDeckWalk, rangeAnswer, showInput, showTurnsOf, stepRangeOf, watchDeckWalk,
  type DeckSteps, type ShowTurns, type StepRange,
} from '../src/show-steps.ts';

function setup() {
  let now = 0;
  const timers = new Set<{ at: number; run: () => void }>();
  const sent: ShowTurns[] = [];
  const seen: DeckSteps[] = [];
  const walk = createDeckWalk({
    send: (show) => sent.push(show),
    changed: (steps) => seen.push(steps),
    later: (run, ms) => {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => timers.delete(timer);
    },
  });
  const pass = (ms: number): void => {
    now += ms;
    for (const timer of [...timers]) {
      if (timer.at > now) continue;
      timers.delete(timer);
      timer.run();
    }
  };
  /** A deck of `count` steps on the other end, at step `at`. */
  const deck = (count: number, at = 0) => {
    let heard = 0;
    let taken = 0;
    let step = at;
    return {
      hears(): void {
        for (const show of sent.slice(heard)) {
          step = Math.min(count - 1, Math.max(0, step + show.turns - taken));
          taken = show.turns;
          walk.answered(rangeAnswer(taken, step, count - 1 - step).range);
        }
        heard = sent.length;
      },
      get step() { return step; },
    };
  };
  return { walk, sent, seen, pass, deck, last: () => seen.at(-1) ?? NO_STEPS };
}

describe('what the two pages say', () => {
  test('each reads what the other wrote', () => {
    assert.deepEqual(showTurnsOf(showInput({ turns: -2, fromEnd: true })), { turns: -2, fromEnd: true });
    assert.deepEqual(stepRangeOf(rangeAnswer(3, 2, 4)), { taken: 3, least: 1, most: 7 });
  });

  test('anything else is no word about a show', () => {
    for (const input of [null, 3, 'show', {}, { show: null }, { show: { turns: '1' } }, { show: { turns: 1.5, fromEnd: false } }, { show: { turns: NaN } }]) {
      assert.equal(showTurnsOf(input), undefined, JSON.stringify(input));
    }
    const odd = [null, {}, { range: 1 }, { range: { taken: 1, least: 0 } }, { range: { taken: 0.5, least: 0, most: 2 } }, { range: { taken: 1, least: 2, most: 3 } }, { range: { taken: 4, least: 0, most: 3 } }, { range: { taken: 0, least: 0, most: Infinity } }];
    for (const data of odd) assert.equal(stepRangeOf(data), undefined, JSON.stringify(data));
  });
});

describe('walking a deck', () => {
  test('nothing is said before the deck listens, and then where the show is', () => {
    const { walk, sent } = setup();
    walk.enter(false);
    assert.deepEqual(sent, []);
    walk.opened();
    assert.deepEqual(sent, [{ turns: 0, fromEnd: false }]);
  });

  test('a deck that never answers has no steps', () => {
    const { walk, seen, pass, last } = setup();
    walk.opened();
    walk.enter(true);
    pass(5000);
    assert.deepEqual(seen, []);
    assert.deepEqual(last(), NO_STEPS);
  });

  test('step by step to the end and back', () => {
    const { walk, deck, last } = setup();
    const inner = deck(3);
    walk.opened();
    walk.enter(false);
    inner.hears();
    assert.deepEqual(last(), { behind: 0, left: 2 });
    walk.turn(1);
    assert.deepEqual(last(), { behind: 1, left: 1 }, 'before the answer comes');
    walk.turn(1);
    inner.hears();
    assert.deepEqual(last(), { behind: 2, left: 0 });
    walk.turn(-1);
    inner.hears();
    assert.deepEqual([inner.step, last()], [1, { behind: 1, left: 1 }]);
  });

  test('entered backwards it starts at its last step, with all of them behind', () => {
    const { walk, sent, deck, last } = setup();
    walk.opened();
    walk.enter(true);
    assert.deepEqual(sent, [{ turns: 0, fromEnd: true }]);
    deck(4, 3).hears();
    assert.deepEqual(last(), { behind: 3, left: 0 });
  });

  test('a deck that stops answering is forgotten, and counts again once it answers', () => {
    const { walk, pass, last } = setup();
    walk.opened();
    walk.enter(false);
    walk.answered({ taken: 0, least: 0, most: 5 });
    walk.turn(1);
    pass(STEP_ANSWER_MS - 1);
    assert.deepEqual(last(), { behind: 1, left: 4 });
    pass(1);
    assert.deepEqual(last(), NO_STEPS);
    walk.answered({ taken: 1, least: 0, most: 5 });
    pass(5000);
    assert.deepEqual(last(), { behind: 1, left: 4 });
  });

  test('turning in the deck itself moves what is left', () => {
    const { walk, last } = setup();
    walk.opened();
    walk.enter(false);
    walk.answered({ taken: 0, least: 0, most: 5 });
    walk.answered({ taken: 0, least: -2, most: 3 });
    assert.deepEqual(last(), { behind: 2, left: 3 });
  });

  test('what a deck says while it opens ahead, or once it left, is not of the slide on screen', () => {
    const { walk, seen } = setup();
    walk.opened();
    walk.answered({ taken: 0, least: 0, most: 3 });
    assert.deepEqual(seen, []);
    walk.enter(false);
    walk.stop();
    walk.leave();
    walk.answered({ taken: 1, least: 0, most: 3 });
    assert.deepEqual(seen, [{ behind: 0, left: 3 }, NO_STEPS]);
  });

  test('off screen it has no steps, and the next visit starts from its first or last', () => {
    for (const [fromEnd, step] of [[false, 0], [true, 3]] as const) {
      const { walk, deck, last } = setup();
      const inner = deck(4);
      walk.opened();
      walk.enter(false);
      inner.hears();
      walk.turn(1);
      inner.hears();
      walk.leave();
      assert.deepEqual(last(), NO_STEPS);
      walk.turn(1);
      walk.enter(fromEnd);
      inner.hears();
      assert.equal(inner.step, step);
      assert.deepEqual(last(), { behind: step, left: 3 - step });
    }
  });

  test('a page that loads again is told where the show is, and has no steps until it answers', () => {
    const { walk, sent, last } = setup();
    walk.opened();
    walk.enter(false);
    walk.answered({ taken: 0, least: 0, most: 2 });
    walk.turn(1);
    walk.opened();
    assert.deepEqual(sent.at(-1), { turns: 1, fromEnd: false });
    assert.deepEqual(last(), NO_STEPS);
  });
});

test('a walk speaks to its own frame, and hears only it, from the address it shows', () => {
  const window = new EventTarget();
  Object.assign(globalThis, { window });
  const posted: [unknown, string][] = [];
  const contentWindow = { postMessage: (message: unknown, origin: string) => posted.push([message, origin]) };
  const seen: DeckSteps[] = [];
  const walk = watchDeckWalk({ contentWindow }, 'http://decks.test/a/x?open_artifacts_embed=1', (steps) => seen.push(steps));
  const say = (data: unknown, source: unknown = contentWindow, origin = 'http://decks.test'): void => {
    window.dispatchEvent(Object.assign(new Event('message'), { data, source, origin }));
  };
  const range: StepRange = { taken: 0, least: 0, most: 2 };
  walk.enter(false);
  say({ openArtifacts: 'shell_hello' }, {});
  say({ openArtifacts: 'shell_hello' }, contentWindow, 'http://other.test');
  assert.deepEqual(posted, []);
  say({ openArtifacts: 'shell_hello' });
  assert.deepEqual(posted, [[{ openArtifacts: 'embed_input', input: { show: { turns: 0, fromEnd: false } } }, 'http://decks.test']]);
  say({ openArtifacts: 'embed_emit', data: { range } }, {});
  say({ openArtifacts: 'embed_emit', data: { range } }, contentWindow, 'http://other.test');
  say({ openArtifacts: 'embed_size', data: { range } });
  say({ openArtifacts: 'embed_emit', data: { range: { ...range, most: 'two' } } });
  say(null);
  assert.deepEqual(seen, []);
  say({ openArtifacts: 'embed_emit', data: { range } });
  assert.deepEqual(seen, [{ behind: 0, left: 2 }]);
  walk.stop();
  say({ openArtifacts: 'embed_emit', data: { range: { ...range, most: 9 } } });
  assert.equal(seen.length, 1);
  Reflect.deleteProperty(globalThis, 'window');
});
