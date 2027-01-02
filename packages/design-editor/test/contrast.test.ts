import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Backdrop } from '@openartifactsai/dc';
import { contrastVerdict, groundColor, isLargeText, ratioFigure } from '../src/lib/contrast.ts';
import { inkSamples, readableInk } from '../src/lib/readable-ink.ts';

const behind = (fills: string[], more: Partial<Backdrop> = {}): Backdrop => ({ fills, ink: 'rgb(0, 0, 0)', picture: false, flat: true, ...more });
const grey = 'rgb(119, 119, 119)';

describe('a contrast verdict over several texts', () => {
  it('covers every ground with the worst one', () => {
    const verdict = contrastVerdict([
      { ink: grey, behind: behind(['rgb(255, 255, 255)']), large: false },
      { ink: grey, behind: behind(['rgb(32, 32, 32)']), large: false },
    ])!;
    assert.equal(verdict.ground, 'rgb(32, 32, 32)');
    assert.equal(verdict.passes, false);
    assert.equal(verdict.min, 4.5);
  });

  it('takes the large-text threshold only when all are large', () => {
    const on = behind(['rgb(255, 255, 255)']);
    assert.equal(contrastVerdict([{ ink: grey, behind: on, large: true }])!.passes, true);
    assert.equal(contrastVerdict([{ ink: grey, behind: on, large: true }, { ink: grey, behind: on, large: false }])!.passes, false);
  });

  it('says nothing for different colors, a picture or a missing reading', () => {
    const on = behind(['rgb(255, 255, 255)']);
    const one = { ink: grey, behind: on, large: false };
    assert.equal(contrastVerdict([one, { ...one, ink: 'rgb(0, 0, 0)' }]), null);
    assert.equal(contrastVerdict([{ ...one, behind: behind([], { picture: true }) }]), null);
    assert.equal(contrastVerdict([one, null]), null);
    assert.equal(contrastVerdict([]), null);
  });

  it('composites see-through fills over white', () => {
    assert.deepEqual(groundColor(['rgba(0, 0, 0, 0.5)']), [127.5, 127.5, 127.5]);
    assert.equal(groundColor(['color(display-p3 1 0 0)']), null);
  });

  it('counts 24px, or 18.66px bold, as large', () => {
    assert.deepEqual([isLargeText(24, 400), isLargeText(19, 700), isLargeText(19, 600), isLargeText(18, 700)], [true, true, false, false]);
  });

  it('never rounds a ratio up', () => {
    assert.deepEqual([ratioFigure(4.49), ratioFigure(4.5), ratioFigure(21)], ['4.4', '4.5', '21']);
  });
});

describe('the color of new text', () => {
  it('turns white on a dark ground', () => {
    assert.equal(readableInk([behind(['rgb(17, 17, 17)'])]), '#ffffff');
  });

  it('turns black under unreadable light ink', () => {
    assert.equal(readableInk([behind(['rgb(255, 255, 255)'], { ink: 'rgb(250, 250, 250)' })]), '#000000');
  });

  it('is left alone on white, where part of the ground is readable, and over pictures', () => {
    assert.equal(readableInk([behind([])]), null);
    assert.equal(readableInk([behind(['rgb(255, 255, 255)']), behind(['rgb(0, 0, 90)'])]), null);
    assert.equal(readableInk([behind(['rgb(17, 17, 17)']), behind([], { flat: false })]), null);
    assert.equal(readableInk([null]), null);
  });

  it('samples a grid and the start of the first line', () => {
    const points = inkSamples('text', { x: 10, y: 20 }, null);
    assert.equal(points.length, 16);
    assert.deepEqual(points[0], { x: 20, y: 20 + 16 / 6 });
    assert.deepEqual(points.at(-1), { x: 60, y: 28 });
    assert.deepEqual(inkSamples('table', { x: 0, y: 0 }, { x: 0, y: 0, w: 300, h: 100 }).at(-1), { x: 50, y: 22 });
    // A click stands for a box of this size.
    assert.deepEqual(inkSamples('text', { x: 0, y: 0 }, null)[14], { x: 90, y: (2.5 / 3) * 16 });
    assert.deepEqual(inkSamples('table', { x: 0, y: 0 }, null)[14], { x: 90, y: (2.5 / 3) * 130 });
  });
});
