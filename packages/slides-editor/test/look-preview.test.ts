import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { compileSlide } from '@openartifactsai/slides-core';
import { endLookPreview, hoverLook } from '../src/components/stage/look-preview.ts';
import { useStageGesture } from '../src/components/stage/store.ts';

const page = (color: string) => compileSlide(`<section id="a" style="background:${color}"><p>Words</p></section>`, { id: 'a' }).slide;
const of = page('#ffffff');
const dark = { of, slide: page('#0b1020') };
const light = { of, slide: page('#fafafa') };
const shown = () => useStageGesture.getState().look;

describe('a look shown on the stage', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
  afterEach(() => {
    endLookPreview();
    mock.timers.reset();
  });

  it('shows once the pointer rests on it, and goes when the pointer leaves', () => {
    hoverLook(dark);
    mock.timers.tick(119);
    assert.equal(shown(), null);
    mock.timers.tick(1);
    assert.equal(shown(), dark);
    hoverLook(null);
    mock.timers.tick(89);
    assert.equal(shown(), dark);
    mock.timers.tick(1);
    assert.equal(shown(), null);
  });

  it('passes to the next one without showing the slide as it is in between', () => {
    hoverLook(dark);
    mock.timers.tick(120);
    hoverLook(null);
    hoverLook(light);
    mock.timers.tick(40);
    assert.equal(shown(), light);
  });

  it('does not show for a pointer that only passes, or once the look was picked', () => {
    hoverLook(dark);
    mock.timers.tick(60);
    hoverLook(null);
    mock.timers.tick(1000);
    assert.equal(shown(), null);
    hoverLook(dark);
    mock.timers.tick(120);
    hoverLook(light);
    endLookPreview();
    assert.equal(shown(), null);
    mock.timers.tick(1000);
    assert.equal(shown(), null);
  });
});
