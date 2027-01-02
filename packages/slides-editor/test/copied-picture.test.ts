import assert from 'node:assert/strict';
import test from 'node:test';
import { compileSlide, type ImageNode, type SlideNode } from '@openartifactsai/slides-core';
import { hasPicture, holdsLetters, isSeeThrough, looksLikeFile, pictureArea, pictureScale, pictureSlide, pictureWait, shownPart } from '../src/lib/copied-picture.ts';

const pinned = (rest: string, x = 100, y = 100, w = 400, h = 300): string => `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;${rest}`;
const slideOf = (html: string) => compileSlide(`<section id="s">${html}</section>`, { faces: new Set(), lints: false }).slide;
const nodesOf = (html: string): SlideNode[] => slideOf(html).children;
const picture = (attributes = '', style = ''): ImageNode => {
  const [node] = nodesOf(`<img src="/_blob/0123456789abcdef0123456789abcdef" ${attributes} style="${pinned(style)}">`);
  assert.equal(node?.kind, 'image');
  return node as ImageNode;
};
const shape = (kind: string, inside = '', x = 100, y = 100, w = 400, h = 300): string => `<x-shape kind="${kind}" style="${pinned('background:#cc3333', x, y, w, h)}">${inside}</x-shape>`;
const words = `<p style="${pinned('')}">Quarterly plan</p>`;
const here = (src: string): string => src;

test('words, tables and charts are copied without a picture; anything drawn brings one', () => {
  assert.equal(hasPicture(nodesOf(words)), false);
  assert.equal(hasPicture(nodesOf(`<table style="${pinned('')}"><tr><td>A</td></tr></table>`)), false);
  assert.equal(hasPicture(nodesOf(`<p style="${pinned('')}"></p>`)), false);
  assert.equal(hasPicture(nodesOf(`<div style="${pinned('background:#fc0')}"></div>`)), true);
  assert.equal(hasPicture(nodesOf(`<div style="${pinned('background:#fc0')}"><p>Inside</p></div>`)), false);
  assert.equal(hasPicture(nodesOf(`<div style="${pinned('')}"></div>`)), false);
  assert.equal(hasPicture(nodesOf(shape('rect'))), true);
  assert.equal(hasPicture(nodesOf(shape('rect', '<p>Inside</p>'))), true);
  assert.equal(hasPicture([picture()]), true);
  assert.equal(hasPicture(nodesOf(words + shape('rect'))), true);
});

test('a small mark or an icon beside words is decoration, alone it is the copy', () => {
  assert.equal(hasPicture(nodesOf(shape('rect', '', 100, 100, 400, 16))), true);
  assert.equal(hasPicture(nodesOf(words + shape('rect', '', 100, 100, 400, 16))), false);
  assert.equal(hasPicture(nodesOf(words + shape('rect', '', 100, 100, 400, 17))), true);
  const icon: SlideNode = { kind: 'icon', name: 'Star', style: { width: '80px', height: '80px' } };
  assert.equal(hasPicture([icon]), true);
  assert.equal(hasPicture([...nodesOf(words), icon]), false);
});

test('the page is behind the picture only when the copy has words or something written', () => {
  assert.equal(isSeeThrough(nodesOf(shape('rect')), here), true);
  assert.equal(isSeeThrough([picture()], here), true);
  assert.equal(isSeeThrough([picture()], () => 'data:image/svg+xml,x'), false);
  assert.equal(isSeeThrough(nodesOf(shape('rect', '<p>Inside</p>')), here), false);
  assert.equal(isSeeThrough(nodesOf(words + shape('rect')), here), false);
  assert.equal(holdsLetters(nodesOf(shape('rect'))), false);
  assert.equal(holdsLetters(nodesOf(words)), true);
});

test('a picture the slide turns or decorates is not copied from its file', () => {
  const file = 'https://deck.example/_blob/1';
  assert.equal(looksLikeFile(picture(), file), true);
  assert.equal(looksLikeFile(picture('', 'object-fit:contain'), file), true);
  for (const changed of ['data-flip="x"', 'data-flip="y"', 'data-flip="xy"', 'data-reflection="40"', 'data-contact-shadow="40"']) {
    const node = picture(changed);
    assert.notDeepEqual(node, picture(), changed);
    assert.equal(looksLikeFile(node, file), false, changed);
  }
  assert.equal(looksLikeFile(picture('', 'object-fit:fill'), file), false);
  assert.equal(looksLikeFile(picture(), 'https://deck.example/logo.SVG'), false);
  assert.equal(looksLikeFile(picture(), 'data:image/svg+xml;base64,AA'), false);
});

test('a cropped picture is copied as it is cropped, no longer than 4096', () => {
  const frame = { w: 400, h: 300 };
  assert.deepEqual(shownPart(picture(), frame, { w: 1600, h: 900 }), { from: { x: 200, y: 0, w: 1200, h: 900 }, w: 1200, h: 900 });
  assert.deepEqual(shownPart(picture('', 'object-fit:contain'), frame, { w: 1600, h: 900 }), { from: { x: 0, y: 0, w: 1600, h: 900 }, w: 1600, h: 900 });
  const zoomed: ImageNode = { ...picture(), crop: { zoom: 2, x: 0, y: 100 } };
  assert.deepEqual(shownPart(zoomed, frame, { w: 1600, h: 900 }), { from: { x: 0, y: 450, w: 600, h: 450 }, w: 600, h: 450 });
  assert.deepEqual(shownPart(picture('', 'object-fit:contain'), frame, { w: 8192, h: 1000 }), { from: { x: 0, y: 0, w: 8192, h: 1000 }, w: 4096, h: 500 });
});

test('the picture of objects has a margin, stays on the slide and is drawn up to twice as large', () => {
  assert.deepEqual(pictureArea([{ x: 100, y: 200, w: 300, h: 100 }, { x: 350, y: 250, w: 100, h: 100 }]), { x: 76, y: 176, w: 398, h: 198 });
  assert.deepEqual(pictureArea([{ x: -50, y: 1000, w: 300, h: 200 }]), { x: 0, y: 976, w: 274, h: 104 });
  assert.equal(pictureArea([{ x: 2000, y: 100, w: 300, h: 200 }]), null);
  assert.equal(pictureArea([]), null);
  assert.deepEqual(pictureArea([{ x: 0, y: 0, w: 0, h: 0 }, { x: 500, y: 500, w: 100, h: 0 }]), { x: 476, y: 476, w: 148, h: 48 });
  assert.equal(pictureScale({ w: 500, h: 300 }), 2);
  assert.equal(pictureScale({ w: 1600, h: 300 }), 1.25);
  assert.equal(pictureScale({ w: 1920, h: 2160 }), 1);
});

test('a picture of objects is drawn from them, the paper behind them and what is laid out', () => {
  const paper = `<div style="${pinned('background:#eee', 0, 0, 1920, 1080)}"></div>`;
  const slide = slideOf(`${paper}<h1>Title</h1>${shape('rect')}${shape('ellipse')}`);
  assert.equal(slide.children.length, 4);
  const behind = pictureSlide(slide, [[3]], false);
  assert.deepEqual([behind.places, behind.paths, behind.paper], [[0, 1, 3], [[2]], [[0]]]);
  assert.deepEqual(behind.slide.children, [0, 1, 3].map((i) => slide.children[i]));
  const alone = pictureSlide(slide, [[3]], true);
  assert.deepEqual([alone.places, alone.paths, alone.paper], [[1, 3], [[1]], []]);
  const itself = pictureSlide(slide, [[0]], false);
  assert.deepEqual([itself.places, itself.paths, itself.paper], [[0, 1], [[0]], []]);
});

test('objects inside a group keep their place in it, and a code frame keeps the words it may draw around', () => {
  const group = `<div style="${pinned('')}">${shape('rect')}${shape('ellipse')}</div>`;
  const slide = slideOf(`${words}${group}`);
  assert.deepEqual(pictureSlide(slide, [[1, 0], [1, 1]], true).paths, [[0, 0], [0, 1]]);
  const frame: SlideNode = { kind: 'embed', scene: true, html: '<script></script>', style: slide.children[0]!.style };
  assert.deepEqual(pictureSlide({ ...slide, children: [...slide.children, frame] }, [[2]], false).places, [0, 1, 2]);
});

test('a picture beside words has four seconds, two when the page is not in front', () => {
  assert.equal(pictureWait(true, true), 4000);
  assert.equal(pictureWait(true, false), Infinity);
  assert.equal(pictureWait(false, true), 2000);
  assert.equal(pictureWait(false, false), 2000);
});
