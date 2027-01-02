import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, rgbaToHex, type NodePath, type Rect, type Slide } from '@openartifactsai/slides-core';
import { groundUnder, hasOwnInk } from '../src/lib/contrast-ground.ts';

const slide = (body: string, style = ''): Slide => compileSlide(`<section id="a" style="${style}">${body}</section>`, { id: 'a' }).slide;
const at = (x: number, y: number, w: number, h: number): string => `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;`;
const words = (style = ''): string => `<p style="${at(200, 200, 600, 80)}${style}">Words</p>`;
const box = (style: string, inside = '', place = at(100, 100, 900, 500)): string => `<div style="${place}${style}">${inside}</div>`;
/** What the last thing on the slide stands on, as "color from". */
const under = (body: string, { page = '', drawn = {}, path }: { page?: string; drawn?: Record<string, Rect>; path?: NodePath } = {}): string | null => {
  const made = slide(body, page);
  const ground = groundUnder(made, path ?? [made.children.length - 1], { locate: (p) => drawn[p.join('.')] ?? null });
  return ground && `${rgbaToHex(ground.color)} ${ground.from}`;
};

const CHART = `<x-chart kind="bar" style="${at(100, 100, 900, 500)}"><table><tr><th></th><th>A</th></tr><tr><th>Q1</th><td>3</td></tr></table></x-chart>`;
const PICTURE = `<img src="asset:abc" alt="" style="${at(100, 100, 900, 500)}">`;
const TABLE = `<table style="${at(100, 100, 900, 500)}"><tr><td>A</td></tr></table>`;

describe('what words stand on', () => {
  it('is the page, a box they are in, or their own fill', () => {
    assert.equal(under(words()), '#ffffff page');
    assert.equal(under(words(), { page: 'background:#101828' }), '#101828 page');
    assert.equal(under(words('background:#0b5fff')), '#0b5fff self');
    assert.equal(under(box('background:#101828', '<p>Words</p>'), { path: [0, 0] }), '#101828 group');
  });

  it('is the panel under them, a see-through one mixed with what it is on', () => {
    assert.equal(under(box('background:#101828') + words()), '#101828 box');
    assert.equal(under(box('background:rgba(0,0,0,0.5)') + words()), '#808080 box');
    assert.equal(under(box('background:#101828', '', at(0, 0, 1920, 1080)) + words()), '#101828 box');
    assert.equal(under(box('background:#101828') + box('background:#ffffff', '', at(1200, 100, 200, 200)) + words()), '#101828 box');
  });

  it('cannot be told over a chart, a picture, a table or a gradient', () => {
    for (const beneath of [CHART, PICTURE, TABLE, box('background:linear-gradient(90deg,#000000,#ffffff)')]) assert.equal(under(beneath + words()), null, beneath);
    assert.equal(under(words(), { page: 'background:linear-gradient(90deg,#000000,#ffffff)' }), null);
    assert.equal(under(PICTURE + box('background:#101828') + words()), '#101828 box', 'a solid panel hides the picture');
  });

  it('cannot be told where a box is behind only some of them', () => {
    assert.equal(under(box('background:#101828', '', at(100, 100, 300, 500)) + words()), null);
    assert.equal(under(box('background:#101828', '', at(820, 100, 300, 500)) + words()), '#ffffff page');
    assert.equal(under(box('background:#101828', '', at(820, 100, 300, 500)) + words('white-space:nowrap')), null, 'a line that does not wrap may run into it');
  });

  it('skips layers that paint nothing', () => {
    assert.equal(under(box('', '<p>Other</p>') + words()), '#ffffff page');
    assert.equal(under(box('background:#101828') + box('border-radius:8px') + words()), '#101828 box');
  });

  it('is read from what the stage draws', () => {
    const body = box('background:#101828', '', at(100, 270, 900, 500)) + words('line-height:3');
    assert.equal(under(body, { drawn: { '1': { x: 200, y: 200, w: 600, h: 60 } } }), '#ffffff page');
    assert.equal(under(body, { drawn: { '1': { x: 200, y: 200, w: 600, h: 240 } } }), null);
    const pulled = '<div style="margin-top:-200px;background:#101828;height:300px"></div><p>Words</p>';
    assert.equal(under(pulled, { drawn: { '0': { x: 0, y: 0, w: 1920, h: 40 }, '1': { x: 0, y: 60, w: 1920, h: 40 } } }), '#ffffff page');
    assert.equal(under(pulled, { drawn: { '0': { x: 0, y: 0, w: 1920, h: 80 }, '1': { x: 0, y: 60, w: 1920, h: 40 } } }), null);
    assert.equal(under(pulled), null, 'nowhere to be found');
  });

  it('cannot be told under a filter, a fade, a shadow or something painted over', () => {
    assert.equal(under(words('opacity:0.5')), null);
    assert.equal(under(words('text-shadow:0 2px 4px #000000')), null);
    assert.equal(under(box('filter:blur(4px)', '<p>Words</p>'), { path: [0, 0] }), null);
    assert.equal(under(box('background:#101828;opacity:0.9') + words()), null);
    assert.equal(under(box('background:#101828;transform:rotate(8deg)') + words()), null);
    const shaded = (gap: number): string => box('background:#101828;box-shadow:0 0 40px #000000', '', at(800 + gap, 100, 300, 500));
    assert.equal(under(shaded(20) + words()), null);
    assert.equal(under(shaded(60) + words()), '#ffffff page');
    for (const [over, told] of [[CHART, false], [box('background:rgba(0,0,0,0.5)'), false], [box('background:#101828'), true], [box(''), true]] as const) {
      assert.equal(under(words() + over, { path: [0] }), told ? '#ffffff page' : null, over);
    }
  });

  it('of an icon is not its own fill', () => {
    const made = slide(`<x-icon name="Star" style="${at(200, 200, 80, 80)}background:#101828"></x-icon>`);
    const ground = groundUnder(made, [0], { locate: () => null, fill: false });
    assert.equal(ground && rgbaToHex(ground.color), '#ffffff');
  });
});

describe('words with a color of their own', () => {
  const own = (body: string): boolean => hasOwnInk(slide(body).children[0]!);

  it('are found in text, lists and text boxes', () => {
    assert.equal(own('<p>Plain <b>words</b></p>'), false);
    assert.equal(own('<p>Some <span style="color:#b4232a">red</span> words</p>'), true);
    assert.equal(own('<p>Some <span data-words style="background:#ffec99">marked</span> words</p>'), true);
    assert.equal(own('<ul><li>One</li><li>Two<ul><li><span style="color:#b4232a">red</span></li></ul></li></ul>'), true);
    assert.equal(own(`<div data-textbox style="${at(0, 0, 600, 300)}"><p>One</p><p>Two <span data-words style="background:#ffec99">marked</span></p></div>`), true);
  });
});
