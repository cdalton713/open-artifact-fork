import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createWalkedView, endOfDeck, placeAfter, stepsAround, type DeckPlace, type SteppedSlide } from '../src/lib/inline-steps.ts';

const DECK: readonly SteppedSlide[] = [{ id: 'a', steps: 0 }, { id: 'b', steps: 2 }, { id: 'c', steps: 1 }];
const at = (id: string, done = 0): DeckPlace => ({ id, done });

describe('the steps of a framed deck', () => {
  it('go on through a slide\u2019s builds, then to the next slide before its builds', () => {
    const walked: DeckPlace[] = [];
    for (let place: DeckPlace | null = at('a'); place && walked.length < 9; ) {
      walked.push(place);
      const next: DeckPlace | null = placeAfter(DECK, place, 1);
      if (next?.id === place.id && next.done === place.done) break;
      place = next;
    }
    assert.deepEqual(walked, [at('a'), at('b'), at('b', 1), at('b', 2), at('c'), at('c', 1)]);
  });

  it('go back through them, and to the slide before with all its builds shown', () => {
    assert.deepEqual(placeAfter(DECK, at('c', 1), -1), at('c'));
    assert.deepEqual(placeAfter(DECK, at('c'), -1), at('b', 2));
    assert.deepEqual(placeAfter(DECK, at('b'), -1), at('a'));
  });

  it('stop at the ends, however many are taken at once', () => {
    assert.deepEqual(placeAfter(DECK, at('a'), -1), at('a'));
    assert.deepEqual(placeAfter(DECK, at('b', 1), 20), at('c', 1));
    assert.deepEqual(placeAfter(DECK, at('c'), -3), at('b'));
    assert.deepEqual(endOfDeck(DECK), at('c', 1));
    assert.equal(placeAfter([], at('a'), 1), null);
    assert.equal(endOfDeck([]), null);
  });

  it('are counted around a place, from the slide the address names', () => {
    assert.deepEqual(stepsAround(DECK, at('b', 1)), { behind: 2, ahead: 3 });
    assert.deepEqual(stepsAround(DECK, at('b', 1), 'b'), { behind: 1, ahead: 3 });
    assert.deepEqual(stepsAround(DECK, at('a'), 'b'), { behind: 0, ahead: 5 });
    assert.deepEqual(stepsAround([], at('a')), { behind: 0, ahead: 0 });
  });

  it('count a step a slide has lost as its last one', () => {
    assert.deepEqual(placeAfter(DECK, at('b', 7), -1), at('b', 1));
  });
});

/** A deck in a show, at rest on `place` until something moves it. */
function framed(options: { deck?: readonly SteppedSlide[]; first?: string } = {}) {
  const answers: unknown[] = [];
  const view = { deck: options.deck ?? DECK, place: at('b', 2), held: false };
  const walked = createWalkedView({
    slides: () => view.deck,
    at: () => view.place,
    first: () => options.first ?? view.deck[0]?.id,
    held: () => view.held,
    go: (place) => void (view.place = place),
    emit: (data) => void answers.push(data),
  });
  const show = (turns: number, fromEnd = false) => walked.heard({ show: { turns, fromEnd } });
  const answer = () => answers.at(-1);
  return { view, walked, show, answer, answers };
}

describe('a show that walks a framed deck', () => {
  it('starts it at the slide the address names, before its builds', () => {
    const { view, show, answer } = framed({ first: 'b' });
    show(4);
    assert.deepEqual(view.place, at('b'));
    assert.deepEqual(answer(), { range: { taken: 4, least: 4, most: 8 } });
  });

  it('starts it at its end when the show came back to it', () => {
    const { view, show, answer } = framed();
    show(0, true);
    assert.deepEqual(view.place, at('c', 1));
    assert.deepEqual(answer(), { range: { taken: 0, least: -5, most: 0 } });
  });

  it('takes as many steps as the count changed by', () => {
    const { view, show, answer } = framed();
    show(0);
    show(1);
    show(2);
    assert.deepEqual(view.place, at('b', 1));
    assert.deepEqual(answer(), { range: { taken: 2, least: 0, most: 5 } });
    show(1);
    assert.deepEqual(view.place, at('b'));
    show(5);
    assert.deepEqual(view.place, at('c', 1));
    assert.deepEqual(answer(), { range: { taken: 5, least: 0, most: 5 } });
  });

  it('answers every word, also one said twice or one it cannot take', () => {
    const { view, show, answers } = framed({ deck: [{ id: 'a', steps: 0 }] });
    show(0);
    show(0);
    show(1);
    assert.deepEqual(view.place, at('a'));
    assert.deepEqual(answers, [{ range: { taken: 0, least: 0, most: 0 } }, { range: { taken: 0, least: 0, most: 0 } }, { range: { taken: 1, least: 1, most: 1 } }]);
  });

  it('hears of a step the reader or the deck took by itself, once', () => {
    const { view, walked, show, answers } = framed();
    walked.check();
    assert.deepEqual(answers, [], 'nobody asked yet');
    show(0);
    view.place = at('b', 1);
    walked.check();
    walked.check();
    view.deck = [...DECK, { id: 'd', steps: 0 }];
    walked.check();
    assert.deepEqual(answers.slice(1), [{ range: { taken: 0, least: -2, most: 3 } }, { range: { taken: 0, least: -2, most: 4 } }]);
  });

  it('has no steps while the deck cannot be stepped, and starts once it can', () => {
    const { view, walked, show, answer } = framed();
    view.held = true;
    show(2);
    assert.deepEqual(answer(), { range: { taken: 2, least: 2, most: 2 } });
    assert.deepEqual(view.place, at('b', 2));
    show(3);
    view.held = false;
    walked.check();
    assert.deepEqual(view.place, at('a'));
    assert.deepEqual(answer(), { range: { taken: 3, least: 3, most: 8 } });
  });

  it('leaves alone an input about something else', () => {
    const { view, walked, answers } = framed();
    assert.equal(walked.heard(null), false);
    assert.equal(walked.heard({ day: 'monday' }), false);
    assert.deepEqual([view.place, answers], [at('b', 2), []]);
  });
});
