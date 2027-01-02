import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { watchCard } from '../src/services/card-surface.ts';
import { copiedSlideHash } from '../src/services/location.ts';
import { useFeedback } from '../src/services/save-feedback.ts';
import { useDeck } from '../src/state/deck.ts';
import { useInlineView } from '../src/state/inline.ts';

interface Framing {
  /** How many pages are around this one. */
  depth: 0 | 1 | 2;
  search?: string;
}

/** Puts the page in a frame; answers the attributes its root carries. */
function framed({ depth, search = '' }: Framing): Set<string> {
  const marks = new Set<string>();
  const heard = { addEventListener() {}, removeEventListener() {} };
  const root = { ...heard, dataset: {}, toggleAttribute: (name: string, on: boolean) => void (on ? marks.add(name) : marks.delete(name)) };
  const document = { ...heard, documentElement: root, activeElement: null, hasFocus: () => false };
  const top = {};
  const page: { parent: object; top: object } & Record<string, unknown> = {
    ...heard, document, innerWidth: 300, innerHeight: 169, setTimeout: () => 0, clearTimeout() {}, top, parent: depth === 2 ? {} : top,
  };
  if (depth === 0) page.parent = page;
  const stubs = { window: page, location: { search, hash: '' }, document };
  for (const [name, value] of Object.entries(stubs)) Object.defineProperty(globalThis, name, { value, configurable: true });
  return marks;
}

afterEach(() => {
  for (const name of ['window', 'location', 'document']) Reflect.deleteProperty(globalThis, name);
});

describe('the address a slide is copied with', () => {
  it('leads to the slide in its deck from a page, and to the slide on its own from a card', () => {
    framed({ depth: 0 });
    assert.equal(copiedSlideHash('plan'), '#slide-~plan');
    framed({ depth: 1 });
    assert.equal(copiedSlideHash('plan'), '#slide-~plan');
    framed({ depth: 1, search: '?open_artifacts_card=edit' });
    assert.equal(copiedSlideHash('plan'), '#slide-~plan.only');
    framed({ depth: 2 });
    assert.equal(copiedSlideHash('plan'), '#slide-~plan.only');
  });
});

describe('the bars of a small card', () => {
  it('come back when a save fails or takes long, not while one is under way', () => {
    useDeck.setState(useDeck.getInitialState(), true);
    useDeck.setState({ save: 'saved' });
    const marks = framed({ depth: 2 });
    watchCard();
    const trouble = (): boolean => marks.has('data-slide-save-trouble');
    assert.equal(marks.has('data-slide-card-small'), true);
    assert.equal(trouble(), false);
    useDeck.setState({ save: 'saving' });
    assert.equal(trouble(), false);
    useFeedback.setState({ waiting: true });
    assert.equal(trouble(), true);
    useFeedback.setState({ waiting: false });
    assert.equal(trouble(), false);
    useDeck.setState({ save: 'offline' });
    assert.equal(trouble(), true);
    useDeck.setState({ save: 'saved' });
    assert.equal(trouble(), false);
  });
});

describe('a slide the view steps through', () => {
  it('rests until somebody steps, and moves in only what the next step brings', () => {
    const view = () => {
      const { current, done, animate, seen } = useInlineView.getState();
      return { current, done, animate, seen };
    };
    const { show, step } = useInlineView.getState();
    show('one');
    assert.deepEqual(view(), { current: 'one', done: null, animate: false, seen: false });
    step({ id: 'two', done: 0 }, 1);
    assert.deepEqual(view(), { current: 'two', done: 0, animate: false, seen: false });
    step({ id: 'two', done: 1 }, 1);
    assert.deepEqual(view(), { current: 'two', done: 1, animate: true, seen: false });
    step({ id: 'two', done: 0 }, -1);
    assert.deepEqual(view(), { current: 'two', done: 0, animate: false, seen: true });
    step({ id: 'one', done: 3 }, -1);
    assert.deepEqual(view(), { current: 'one', done: 3, animate: false, seen: true });
    show('two');
    assert.equal(view().done, null);
  });
});
