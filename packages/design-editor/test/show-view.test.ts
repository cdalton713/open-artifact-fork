import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Canvas } from '@openartifactsai/design-core';
import { boxOnCanvas, Fit, fitOf, SHOW_MAX_ZOOM, showCamera, showTarget, textHolder, type TextTree } from '../src/lib/show-view.ts';

const canvas: Canvas = {
  v: 1,
  pages: [{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }],
  boards: {
    'Main.dc.html': { x: 0, y: 0, w: 400, h: 300 },
    'B.dc.html': { x: 1000, y: 0, w: 200, h: 100, page: 'p2' },
    'C.dc.html': { x: 1000, y: 500, w: 300, h: 100, page: 'p2' },
  },
  order: ['Main.dc.html', 'B.dc.html', 'C.dc.html'],
  notes: {},
  designSystems: [],
};

describe('where a shown place lands', () => {
  it('names one artboard by its path or without .dc.html, on its own page', () => {
    assert.deepEqual(showTarget({ n: 1, boards: ['Main'], text: ['Hi'] }, canvas, 'p2'), { page: 'p1', board: 'Main.dc.html', text: ['Hi'] });
    assert.deepEqual(showTarget({ n: 1, boards: ['B.dc.html'], present: true }, canvas, 'p1'), { page: 'p2', board: 'B.dc.html', present: true });
    assert.deepEqual(showTarget({ n: 1, boards: ['B.dc.html'] }, canvas, 'p1'), { page: 'p2', board: 'B.dc.html', area: { x: 1000, y: 0, w: 200, h: 100 } });
  });

  it('frames several artboards on the first one’s page, a page by id or name, or an area on the current page', () => {
    assert.deepEqual(showTarget({ n: 1, boards: ['B.dc.html', 'C.dc.html'] }, canvas, 'p1'), { page: 'p2', area: { x: 1000, y: 0, w: 300, h: 600 } });
    assert.deepEqual(showTarget({ n: 1, boards: ['Main.dc.html', 'C.dc.html'] }, canvas, 'p2'), { page: 'p1', area: { x: 0, y: 0, w: 400, h: 300 } });
    assert.deepEqual(showTarget({ n: 1, page: 'Two' }, canvas, 'p1'), { page: 'p2', area: { x: 1000, y: 0, w: 300, h: 600 } });
    assert.deepEqual(showTarget({ n: 1, area: { x: 5, y: 6, w: 7, h: 8 } }, canvas, 'p2'), { page: 'p2', area: { x: 5, y: 6, w: 7, h: 8 } });
  });

  it('waits while what it names is not on the canvas', () => {
    assert.equal(showTarget({ n: 1, boards: ['Later.dc.html'] }, canvas, 'p1'), null);
    assert.equal(showTarget({ n: 1, page: 'Three' }, canvas, 'p1'), null);
  });
});

describe('the camera on a shown place', () => {
  it('centres it below the toolbar and above the room kept free, zoomed no closer than the cap', () => {
    assert.deepEqual(showCamera({ x: 100, y: 200, w: 200, h: 50 }, { width: 1000, height: 800 }, 40, 96, 0.1), { zoom: SHOW_MAX_ZOOM, x: 100, y: -78 });
  });

  it('fits a large place with padding, and no farther out than the smallest zoom', () => {
    const camera = showCamera({ x: 0, y: 0, w: 4000, h: 3000 }, { width: 1000, height: 800 }, 0, 0, 0.01);
    assert.equal(camera.zoom, Math.min(904 / 4000, 704 / 3000));
    assert.equal(showCamera({ x: 0, y: 0, w: 1e6, h: 10 }, { width: 1000, height: 800 }, 0, 0, 0.05).zoom, 0.05);
  });
});

describe('finding text in an artboard', () => {
  it('scores a whole label, a word of its own and a piece of a word', () => {
    assert.equal(fitOf('Order now', 'Order now'), Fit.Whole);
    assert.equal(fitOf('Spring menu today', 'menu'), Fit.Words);
    assert.equal(fitOf('Menus', 'Menu'), Fit.InsideWord);
    assert.equal(fitOf('价格是12元', '价格'), Fit.Words, 'scripts without spaces have no word edges');
    assert.equal(fitOf('a$12b', '$12'), Fit.InsideWord);
    assert.equal(fitOf('Menus', 'x'), Fit.None);
  });

  interface Node {
    labels: string[];
    parent: Node | null;
    size: number;
    shown?: false;
  }
  const root: Node = { labels: [], parent: null, size: 10_000 };
  const card: Node = { labels: [], parent: root, size: 2000 };
  const title: Node = { labels: ['Spring menu'], parent: card, size: 300 };
  const price: Node = { labels: ['$12'], parent: card, size: 100 };
  const footer: Node = { labels: ['Spring menu specials'], parent: root, size: 500 };
  const hidden: Node = { labels: ['Order now'], parent: root, size: 50, shown: false };
  const button: Node = { labels: ['Order now'], parent: root, size: 80 };
  const tree: TextTree<Node> = {
    elements: [root, card, title, price, footer, hidden, button],
    labels: (node) => node.labels,
    parent: (node) => node.parent,
    shown: (node) => node.shown !== false,
    size: (node) => node.size,
  };

  it('picks the element whose own text it is over one that only contains it', () => {
    assert.equal(textHolder(tree, ['  Spring\nmenu ']), title);
  });

  it('picks the smallest element holding every piece', () => {
    assert.equal(textHolder(tree, ['Spring menu', '$12']), card);
  });

  it('prefers an element on screen', () => {
    assert.equal(textHolder(tree, ['Order now']), button);
  });

  it('finds nothing for text that is not there', () => {
    assert.equal(textHolder(tree, ['Checkout']), undefined);
    assert.equal(textHolder(tree, [' ']), undefined);
  });

  it('turns a box in the frame into canvas px, cut to the frame', () => {
    const board = { x: 2000, y: 0, w: 500, h: 250 };
    assert.deepEqual(boxOnCanvas({ x: 100, y: 50, w: 200, h: 100 }, { w: 1000, h: 500 }, board), { x: 2050, y: 25, w: 100, h: 50 });
    assert.deepEqual(boxOnCanvas({ x: -50, y: 450, w: 200, h: 200 }, { w: 1000, h: 500 }, board), { x: 2000, y: 225, w: 75, h: 25 });
  });
});
