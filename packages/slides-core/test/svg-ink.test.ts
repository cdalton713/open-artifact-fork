import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileSlide } from '../src/compile.ts';
import { inkOfDrawing, svgInkColor, withDrawingInk, withSvgInk } from '../src/svg-ink.ts';
import type { ImageNode, SvgNode } from '../src/model.ts';

const svg = (inside: string, attrs = ''): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"${attrs}>${inside}</svg>`;

test('a drawing made of lines has the color of its lines', () => {
  const lines = svg('<path d="M4 12h16"/><g><line x1="4" y1="4" x2="20" y2="20" fill="red"/></g>', ' fill="none" stroke="#1a56db"');
  assert.equal(svgInkColor(lines), '#1a56db');
  const black = withSvgInk(lines, '#1a1a1a');
  assert.equal(svgInkColor(black), '#1a1a1a');
  assert.match(black, /<path stroke="#1a1a1a" d="M4 12h16"\/>/);
});

test('fills and lines of one color change together, whichever way they are written', () => {
  const both = svg('<rect width="8" height="8" fill="#f00" stroke="red"/><circle r="4" style="fill: rgb(255,0,0); opacity: .5"/><text>A<tspan fill="#ff0000">b</tspan></text>', ' fill="red"');
  assert.equal(svgInkColor(both), '#ff0000');
  assert.equal(
    withSvgInk(both, '#00f'),
    svg('<rect width="8" height="8" fill="#0000ff" stroke="#0000ff"/><circle r="4" style="fill:#0000ff; opacity: .5"/><text fill="#0000ff">A<tspan fill="#0000ff">b</tspan></text>', ' fill="red"'),
  );
});

test('a drawing in two colors has no ink and stays as it is', () => {
  const two = svg('<path d="M0 0h9" fill="#111"/><path d="M0 9h9" fill="#e11"/>');
  assert.equal(svgInkColor(two), undefined);
  assert.equal(withSvgInk(two, '#00f'), two);
  assert.equal(svgInkColor(svg('<rect width="9" height="9" fill="#111"/><text fill="#fff">A</text>')), undefined);
});

test('a single shape keeps its second color', () => {
  const card = svg('<rect width="9" height="9" fill="#fff" stroke="#111"/>');
  assert.equal(svgInkColor(card), '#ffffff');
  assert.equal(withSvgInk(card, '#ff0'), svg('<rect width="9" height="9" fill="#ffff00" stroke="#111"/>'));
  const ring = svg('<circle r="9" stroke="#e11"/>');
  assert.equal(svgInkColor(ring), '#ee1111');
  assert.equal(withSvgInk(ring, '#00f'), svg('<circle r="9" stroke="#0000ff"/>'));
});

test('unpainted shapes are black, and currentColor is the color around', () => {
  assert.equal(svgInkColor(svg('<path d="M0 0h9"/>')), '#000000');
  const current = svg('<path d="M0 0h9"/><path d="M0 9h9"/>', ' fill="none" stroke="currentColor"');
  assert.equal(svgInkColor(current), '#000000');
  assert.equal(svgInkColor(current, '#fff'), '#ffffff');
  assert.equal(svgInkColor(svg('<g color="#0a0"><path d="M0 0h9" fill="currentColor"/></g>')), '#00aa00');
});

test('nothing is said of drawings that show other things, a gradient, or a sheet\'s colors', () => {
  const path = '<path id="p" d="M0 0h9"/>';
  for (const other of ['<use href="#p"/>', '<image href="#p"/>', '<svg><path d="M0 0"/></svg>', '<g><use href="#p"/></g>', '<path d="M9 9h9" fill="url(#g)"/>', '<style>path{fill:red}</style>']) {
    assert.equal(svgInkColor(svg(path + other)), undefined, other);
  }
  assert.equal(svgInkColor(svg('<rect width="9" height="9" fill="none"/>')), undefined);
  assert.equal(svgInkColor(svg(`<defs><linearGradient id="g"/></defs><title>A</title>${path}`)), '#000000');
});

test('faded and masked groups are drawings like any other', () => {
  const faded = svg('<g opacity=".4" mask="url(#m)"><path d="M0 0h9" fill="#123456"/></g>');
  assert.equal(withSvgInk(faded, '#654321'), svg('<g opacity=".4" mask="url(#m)"><path d="M0 0h9" fill="#654321"/></g>'));
});

test('arrowheads of the same color follow the line', () => {
  const arrow = svg('<defs><marker id="a"><path d="M0 0l9 4-9 4z" fill="#111"/></marker><marker id="b"><circle r="2" fill="#e11"/></marker></defs><path d="M0 9h9" fill="none" stroke="#111" marker-end="url(#a)"/>');
  const next = withSvgInk(arrow, '#2563eb');
  assert.match(next, /l9 4-9 4z" fill="#2563eb"/);
  assert.match(next, /<circle r="2" fill="#e11"/);
  assert.match(next, /stroke="#2563eb"/);
});

test('drawings on a slide, written there or as a picture', () => {
  const slide = compileSlide(
    `<section id="a" style="color:#123456"><svg viewBox="0 0 9 9" style="width:90px"><path d="M0 0h9" fill="currentColor"/></svg><img alt="Mark" src="data:image/svg+xml,${encodeURIComponent(svg('<path d="M0 0h9" fill="#e11"/>'))}"></section>`,
    { id: 'a' },
  ).slide;
  const [drawing, picture] = slide.children as [SvgNode, ImageNode];
  assert.equal(inkOfDrawing(drawing, '#123456'), '#123456');
  assert.match(withDrawingInk(drawing, '#fff', '#123456').markup, /fill="#ffffff"/);
  assert.equal(inkOfDrawing(picture), '#ee1111');
  const next = withDrawingInk(picture, '#00f');
  assert.equal(inkOfDrawing(next), '#0000ff');
  assert.equal(next.alt, 'Mark');
  assert.equal(inkOfDrawing({ ...picture, src: '/_blob/0123456789abcdef0123456789abcdef' }), undefined);
  const base64: ImageNode = { ...picture, src: `data:image/svg+xml;base64,${btoa(svg('<path d="M0 0h9" fill="#0a0"/>'))}` };
  assert.equal(inkOfDrawing(base64), '#00aa00');
});
