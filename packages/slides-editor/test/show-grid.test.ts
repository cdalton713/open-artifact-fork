import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide } from '@openartifactsai/slides-core';
import type { BuildPhase } from '../src/render/SlideView.tsx';
import { gridKey, slideOnScreen, tileAcrossRows, tileText, type TileCorner } from '../src/lib/show-grid.ts';

/** Three columns 200 px apart, seven tiles. */
const corners: TileCorner[] = Array.from({ length: 7 }, (_, i) => ({ x: (i % 3) * 200, y: Math.floor(i / 3) * 150 }));
const key = (name: string, held: Partial<Record<'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey', boolean>> = {}) => ({ key: name, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...held });
const press = (name: string, at: number) => gridKey(key(name), at, corners.length, () => corners);

describe('keys in the grid of slides', () => {
  it('step by one without wrapping, and go to the ends', () => {
    assert.deepEqual(press('ArrowRight', 2), { tile: 3 });
    assert.deepEqual(press('ArrowLeft', 3), { tile: 2 });
    assert.equal(press('ArrowLeft', 0), 'stay');
    assert.equal(press('ArrowRight', 6), 'stay');
    assert.deepEqual(press('Home', 5), { tile: 0 });
    assert.deepEqual(press('End', 0), { tile: 6 });
  });

  it('go to the nearest tile of the next row', () => {
    assert.deepEqual(press('ArrowDown', 1), { tile: 4 });
    assert.deepEqual(press('ArrowUp', 6), { tile: 3 });
    assert.deepEqual(press('ArrowDown', 5), { tile: 6 });
    assert.equal(press('ArrowDown', 6), 'stay');
    assert.equal(press('ArrowUp', 1), 'stay');
    assert.equal(tileAcrossRows([{ x: 0, y: 0 }, { x: 0, y: 0.5 }, { x: 900, y: 1 }], 0, 1), 2);
    assert.equal(tileAcrossRows([{ x: 100, y: 0 }, { x: 0, y: 90 }, { x: 200, y: 90 }], 0, 1), 1);
    assert.equal(tileAcrossRows([], 0, 1), undefined);
  });

  it('pick with Enter or Space, and leave other keys and modifiers to the show', () => {
    assert.equal(press('Enter', 2), 'pick');
    assert.equal(press(' ', 2), 'pick');
    for (const other of ['g', 'PageDown', 'Escape', 'Tab', 'b']) assert.equal(press(other, 2), null);
    for (const held of ['shiftKey', 'metaKey', 'ctrlKey', 'altKey'] as const) assert.equal(gridKey(key('ArrowRight', { [held]: true }), 2, 7, () => corners), null);
  });

  it('names a tile by its number in the deck and its title', () => {
    const slide = compileSlide('<section id="a"><h2>Plan</h2></section>', { id: 'a' }).slide;
    assert.deepEqual(tileText(slide, 4, 9), { name: 'Slide 4 of 9: Plan', title: 'Plan' });
    assert.deepEqual(tileText({ ...slide, children: [] }, 1, 9), { name: 'Slide 1 of 9', title: undefined });
  });

  it('draws the slide on stage as its steps have left it', () => {
    const slide = compileSlide('<section id="a"><h2>Plan</h2><p>One</p><p>Two</p><p>Three</p></section>', { id: 'a' }).slide;
    const [title, one, two] = slide.children;
    assert.deepEqual(slideOnScreen(slide, new Map([[1, 'shown'], [2, 'exiting'], [3, 'before']])).children, [title, one, two]);
    assert.deepEqual(slideOnScreen(slide, new Map([[1, 'gone'], [2, 'entering'], [3, 'gone']])).children, [title, two]);
    assert.deepEqual(slideOnScreen(slide, new Map()).children, slide.children);
    const lines = (whole: BuildPhase, ...parts: BuildPhase[]) => new Map([[1, { whole, parts: new Map(parts.map((phase, i) => [i, phase])), effect: 'fade' as const }]]);
    assert.deepEqual(slideOnScreen(slide, lines('shown', 'before', 'before')).children.length, 3);
    assert.deepEqual(slideOnScreen(slide, lines('shown', 'shown', 'before')).children.length, 4);
    assert.deepEqual(slideOnScreen(slide, lines('gone', 'shown', 'shown')).children.length, 3);
  });
});
