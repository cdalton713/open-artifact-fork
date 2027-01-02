import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import { parseDeckIndex, type Slide } from '@openartifactsai/slides-core';
import { configureDeck, holdStep, useDeck } from '../src/state/deck.ts';

/* A drag, or a key held down, is one undo step of its own. */

const INDEX = JSON.stringify({ v: 5, title: 'Deck', order: ['a'] });
const HTML = '<section id="a" style="background:#ffffff"><h1>One</h1></section>';

function background(): string | undefined {
  return useDeck.getState().slides.a!.slide.style.background;
}

/** Writes a background as a picker does, `after` ms since the last write. */
function paint(color: string, label = 'Fill', after = 16): void {
  mock.timers.tick(after);
  const slide = useDeck.getState().slides.a!.slide;
  const next: Slide = { ...slide, style: { ...slide.style, background: color } };
  useDeck.getState().apply(label, { slides: { a: next } }, { coalesce: 'fill' });
}

const steps = (): number => useDeck.getState().undo.length;

describe('one undo step for a drag or a held key', () => {
  beforeEach(() => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date'] });
    configureDeck(parseDeckIndex(INDEX).index, null, ['a']);
    useDeck.setState({ undo: [], redo: [] });
    useDeck.getState().load({ title: 'Deck', readOnly: false, index: { text: INDEX, hash: 'h' }, slides: { a: { text: HTML, hash: 'h1' } } });
  });

  it('lasts through a pause longer than the merge window, and undoes at once', () => {
    const end = holdStep();
    paint('#111111');
    paint('#222222', 'Fill', 4000);
    paint('#333333', 'Fill', 9000);
    end();
    assert.equal(steps(), 1);
    useDeck.getState().undoStep();
    assert.equal(background(), '#ffffff');
  });

  it('is not joined by what comes right after, or what came right before', () => {
    paint('#111111');
    const first = holdStep();
    paint('#222222');
    first();
    const second = holdStep();
    paint('#333333');
    second();
    paint('#444444');
    paint('#555555');
    assert.equal(steps(), 4);
    useDeck.getState().undoStep();
    assert.equal(background(), '#333333');
  });

  it('keeps edits of another kind apart', () => {
    const end = holdStep();
    paint('#111111');
    paint('#222222', 'Card color');
    end();
    assert.equal(steps(), 2);
  });

  it('an end that comes late leaves the next drag alone', () => {
    const first = holdStep();
    paint('#111111');
    const second = holdStep();
    first();
    paint('#222222');
    paint('#333333', 'Fill', 3000);
    second();
    assert.equal(steps(), 2);
  });

  it('without one, steps merge within the window only', () => {
    paint('#111111');
    paint('#222222');
    paint('#333333', 'Fill', 2000);
    assert.equal(steps(), 2);
  });
});
