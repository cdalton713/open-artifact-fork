import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, createSourceDeck, patchSourceSlide, readSourceSlide, type BoxNode, type Rect, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { isSeparator, reorderedBy, separatorsAlternate, withFlowOrder, type FlowDrag, type FlowKind } from '../src/lib/flow-reorder.ts';

const box = (style: string, inner: string): BoxNode => {
  const { slide } = compileSlide(`<section><div style="display:flex; ${style}">${inner}</div></section>`);
  return slide.children[0] as BoxNode;
};
const card = (words: string, style = ''): string => `<div style="background:#eee; ${style}"><p>${words}</p></div>`;
const words = (nodes: readonly SlideNode[]): string => JSON.stringify(nodes).match(/"text":"[^"]*"/g)!.map((t) => t.slice(8, -1)).join('');

const cards = box('', card('A') + card('B') + card('C')).children;
/** Three 200px cards in a row, 40px apart. */
const inRow: Rect[] = [0, 240, 480].map((x) => ({ x, y: 100, w: 200, h: 120 }));
const inColumn: Rect[] = [0, 160, 320].map((y) => ({ x: 100, y, w: 200, h: 120 }));

function drag(x: number, y: number, over: Partial<FlowDrag> = {}): number[] | null {
  const children = over.children ?? cards;
  const boxes = over.boxes ?? inRow;
  const held = over.held ?? 0;
  return reorderedBy({
    kind: 'row' as FlowKind,
    children,
    boxes,
    shown: { order: children.map((_, i) => i), places: boxes },
    dragged: [held],
    held,
    press: { x: boxes[held]!.x + 10, y: boxes[held]!.y + 10 },
    travel: { x, y },
    stray: 16,
    ...over,
  });
}

describe('reordering a row', () => {
  it('changes places once the edge ahead passes the middle of the next card', () => {
    assert.equal(drag(139, 0), null);
    assert.deepEqual(drag(140, 0), [1, 0, 2]);
    assert.deepEqual(drag(379, 0), [1, 0, 2]);
    assert.deepEqual(drag(380, 0), [1, 2, 0]);
  });

  it('works backwards from the last card', () => {
    assert.equal(drag(-140, 0, { held: 2 }), null);
    assert.deepEqual(drag(-141, 0, { held: 2 }), [0, 2, 1]);
    assert.deepEqual(drag(-900, 0, { held: 2 }), [2, 0, 1]);
  });

  it('strays 16 screen pixels, or six tenths of the way along', () => {
    assert.deepEqual(drag(200, 120), [1, 0, 2]);
    assert.equal(drag(200, 121), null);
    assert.equal(drag(0, 400), null);
  });

  it('counts from the right in a right-to-left row', () => {
    const boxes = [480, 240, 0].map((x) => ({ x, y: 100, w: 200, h: 120 }));
    assert.deepEqual(drag(-150, 0, { boxes, reversed: { x: true } }), [1, 0, 2]);
    assert.equal(drag(150, 0, { boxes, reversed: { x: true } }), null);
  });

  it('goes on from the order the stage shows', () => {
    const shown = { order: [1, 0, 2], places: inRow };
    assert.deepEqual(drag(130, 0, { shown }), [1, 0, 2]);
    assert.equal(drag(99, 0, { shown }), null);
  });
});

describe('columns and grids', () => {
  it('reorders a column by height', () => {
    assert.deepEqual(drag(0, 110, { kind: 'column', boxes: inColumn }), [1, 0, 2]);
    assert.equal(drag(200, 0, { kind: 'column', boxes: inColumn }), null);
  });

  it('takes the nearest cell of a grid', () => {
    const children = box('', card('A') + card('B') + card('C') + card('D')).children;
    const boxes = [[0, 0], [240, 0], [0, 160], [240, 160]].map(([x, y]) => ({ x: x!, y: y!, w: 200, h: 120 }));
    assert.deepEqual(drag(240, 160, { kind: 'cells', children, boxes }), [1, 2, 3, 0]);
    assert.deepEqual(drag(0, 160, { kind: 'cells', children, boxes }), [1, 2, 0, 3]);
    assert.equal(drag(150, 130, { kind: 'cells', children: children, boxes: boxes.map((b) => ({ ...b, w: 60, h: 60 })) }), null);
  });
});

describe('children that were moved off the flow', () => {
  const shifted = box('', card('A', 'transform:translate(0px,60px)') + card('B') + card('C')).children;
  const boxes = inRow.map((b, i) => (i ? b : { ...b, y: b.y + 60 }));

  it('a shifted card changes places only when it is dragged back into line', () => {
    assert.equal(drag(200, 0, { children: shifted, boxes }), null);
    assert.deepEqual(drag(200, -50, { children: shifted, boxes }), [1, 0, 2]);
    assert.deepEqual(drag(200, -44, { children: shifted, boxes }), [1, 0, 2]);
    assert.equal(drag(200, -43, { children: shifted, boxes }), null);
  });

  it('a card that is only shifted along the row stays free', () => {
    const along = box('', card('A', 'transform:translate(30px,0px)') + card('B') + card('C')).children;
    assert.equal(drag(200, 0, { children: along }), null);
  });

  it('no card passes one that was moved more than half its size away', () => {
    const away = (by: number): SlideNode[] => box('', card('A') + card('B', `transform:translate(${by}px,0px)`) + card('C')).children;
    assert.deepEqual(drag(300, 0, { children: away(100) }), [1, 0, 2]);
    assert.equal(drag(300, 0, { children: away(101) }), null);
  });
});

describe('several cards at once', () => {
  it('follow the pointer', () => {
    assert.equal(drag(200, 0, { dragged: [0, 1], held: 1 }), null);
    assert.deepEqual(drag(330, 0, { dragged: [0, 1], held: 1 }), [2, 0, 1]);
  });
});

describe('separators', () => {
  const bar = '<p>|</p>';
  const row = box('', card('A') + bar + card('B') + bar + card('C'));
  const boxes = [0, 120, 160, 280, 320].map((x, i) => ({ x, y: 0, w: i % 2 ? 20 : 100, h: 40 }));

  it('stay where they are when an item goes to the end', () => {
    const order = drag(320, 0, { children: row.children, boxes });
    assert.deepEqual(order, [2, 1, 4, 3, 0]);
    const slide = compileSlide(`<section><div style="display:flex">${card('A') + bar + card('B') + bar + card('C')}</div></section>`).slide;
    assert.equal(words(withFlowOrder(slide, [0], order!, [0]).children), 'B|C|A');
  });

  it('move like the rest when the items are plain text', () => {
    const plain = box('', '<p>one</p><p>|</p><p>two</p>');
    assert.equal(separatorsAlternate(plain.children), false);
    assert.deepEqual(drag(200, 0, { children: plain.children, boxes: boxes.slice(0, 3) }), [1, 2, 0]);
  });

  it('are punctuation, icons, lines, empty shapes and unpainted boxes of them', () => {
    assert.equal(isSeparator(box('', '<hr>').children[0]!), true);
    assert.equal(isSeparator(box('', '<div style="display:flex"><p>&middot;</p></div>').children[0]!), true);
    assert.equal(isSeparator(box('', '<div style="display:flex; background:#eee"><p>&middot;</p></div>').children[0]!), false);
    assert.equal(isSeparator(box('', '<p>7</p>').children[0]!), false);
  });
});

describe('the new order on the slide', () => {
  const pinned = '<div style="position:absolute; left:0px; top:0px; width:10px; height:10px; background:#111"><p>P</p></div>';
  const row = (inner: string): string => `<section id="s"><div style="display:flex; position:relative">${inner}</div></section>`;
  const inside = (slide: Slide): readonly SlideNode[] => (slide.children[0] as BoxNode).children;

  it('leaves a pinned child where it is in the list', () => {
    const { slide } = compileSlide(row(card('A') + pinned + card('B')));
    assert.equal(words(inside(withFlowOrder(slide, [0], [1, 0], [0]))), 'BPA');
  });

  it('takes the dragged card back into line', () => {
    const { slide } = compileSlide(row(card('A', 'transform:translate(0px,60px)') + card('B', 'transform:translate(0px,10px)')));
    const children = inside(withFlowOrder(slide, [0], [1, 0], [0]));
    assert.deepEqual(children.map((child) => Boolean(child.style.transform)), [true, false]);
  });

  it('survives a deck of source files', () => {
    const file = '<section id="s"><div class="row"><p class="off">A</p><p>B</p><p>C</p></div></section>';
    const deck = createSourceDeck('.row{display:flex;gap:40px} .off{transform:translate(0px,60px)}');
    const before = readSourceSlide(file, deck, { id: 's', index: 0 }).slide;
    const written = patchSourceSlide(file, before, withFlowOrder(before, [0], [1, 2, 0], [0]), deck)!;
    assert.ok(written);
    const back = inside(readSourceSlide(written, deck, { id: 's', index: 0 }).slide);
    assert.equal(words(back), 'BCA');
    assert.ok(back.every((child) => !child.style.transform || child.style.transform === 'none'));
  });
});
