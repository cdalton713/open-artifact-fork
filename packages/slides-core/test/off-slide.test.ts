import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  FARTHEST,
  compileSlide,
  createSourceDeck,
  mayRestOffSlide,
  moveLayer,
  moveMember,
  nodeAt,
  patchSourceSlide,
  pinnedRectOf,
  placedRect,
  readSourceSlide,
  restsOffSlide,
  searchSlide,
  serializeSlide,
  setNodeRect,
  slideTitle,
  withoutShift,
  type Slide,
} from '../src/index.ts';

const read = (inside: string): Slide => compileSlide(`<section id="s">${inside}</section>`).slide;
const styleOf = (slide: Slide, ...path: number[]) => nodeAt(slide, path)!.style;
const TEXT = '<h2 style="position:absolute;left:100px;top:80px;width:272px;height:60px">Aside</h2>';

describe('objects past the edges of the slide', () => {
  it('keeps a negative offset directly on the slide, through a save and a reload', () => {
    const slide = setNodeRect(read(TEXT), [0], { x: -272, y: -20, w: 272, h: 60 });
    assert.equal(styleOf(slide, 0).left, '-272px');
    const again = compileSlide(serializeSlide(slide));
    assert.deepEqual(placedRect(again.slide, [0]), { x: -272, y: -20, w: 272, h: 60 });
    assert.deepEqual(again.diagnostics.filter((d) => d.level === 'warning'), []);
  });

  it('keeps it in a deck of source files too', () => {
    const file = `<section id="s">${TEXT}</section>`;
    const deck = createSourceDeck('');
    const before = readSourceSlide(file, deck, { id: 's', index: 0 }).slide;
    const after = setNodeRect(before, [0], { x: -60, y: -20, w: 272, h: 60 });
    const written = patchSourceSlide(file, before, after, deck)!;
    const back = readSourceSlide(written, deck, { id: 's', index: 0 }).slide;
    assert.deepEqual(placedRect(back, [0]), { x: -60, y: -20, w: 272, h: 60 });
  });

  it('stops a layer of a box, and a line tied to something, at the edge', () => {
    const boxed = '<div style="position:absolute;left:200px;top:200px;width:400px;height:300px"><p style="position:absolute;left:40px;top:30px;width:100px;height:20px">In</p></div>';
    const slide = read(boxed);
    assert.equal(styleOf(setNodeRect(slide, [0, 0], { x: -60, y: 10, w: 100, h: 20 }), 0, 0).left, '0px');
    assert.equal(styleOf(moveLayer(slide, [0, 0], -90, -5), 0, 0).left, '0px');
    assert.equal(styleOf(moveLayer(slide, [0, 0], -90, -5), 0, 0).top, '25px');
    assert.equal(styleOf(read(boxed.replace('left:40px', 'left:-40px')), 0, 0).left, '0');
    const tied = read('<x-shape id="a" kind="rect" style="position:absolute;left:300px;top:300px;width:90px;height:90px"></x-shape><x-connector from="a" x1="300" y1="300" x2="50" y2="60"></x-connector>');
    const moved = nodeAt(moveLayer(tied, [1], -200, -20), [1])!;
    assert.ok(moved.kind === 'connector' && moved.startTarget);
    assert.equal(moved.points!.x2.value, 0);
    assert.equal(moved.points!.y2.value, 40);
    assert.equal(mayRestOffSlide(moved, [1]), false);
    assert.equal(mayRestOffSlide(nodeAt(tied, [0])!, [0]), true);
    assert.equal(mayRestOffSlide(nodeAt(slide, [0, 0])!, [0, 0]), false);
  });

  it('lets a free line go past the edge', () => {
    const line = nodeAt(moveLayer(read('<x-connector x1="10" y1="10" x2="60" y2="60"></x-connector>'), [0], -40, 0), [0])!;
    assert.ok(line.kind === 'connector');
    assert.deepEqual([line.points!.x1.value, line.points!.x2.value], [-30, 20]);
  });

  it('writes no coordinate farther out than the limit', () => {
    assert.equal(styleOf(setNodeRect(read(TEXT), [0], { x: -9000, y: 9000, w: 10, h: 10 }), 0).left, `-${FARTHEST}px`);
    assert.equal(styleOf(moveLayer(read(TEXT), [0], 9000, 0), 0).left, `${FARTHEST}px`);
  });

  it('reads the rect of a layer held by its far edges', () => {
    const slide = read('<p style="position:absolute;right:120px;bottom:80px;width:300px;height:100px">Foot</p>');
    assert.equal(pinnedRectOf(nodeAt(slide, [0])!), null);
    assert.deepEqual(placedRect(slide, [0]), { x: 1500, y: 900, w: 300, h: 100 });
    assert.deepEqual(placedRect(read('<p style="position:absolute;left:calc(0% - 24px);top:0;width:300px;height:100px">Foot</p>'), [0]), { x: -24, y: 0, w: 300, h: 100 });
  });
});

describe('objects parked beside the slide', () => {
  const at = (style: string, tag = 'h2'): Slide => read(`<${tag} style="position:absolute;${style}">Aside</${tag}><p>Shown</p>`);
  const parked = (style: string): boolean => restsOffSlide(nodeAt(at(style), [0])!);

  it('counts one wholly beyond an edge on either axis', () => {
    assert.equal(parked('left:1920px;top:0;width:200px'), true);
    assert.equal(parked('left:1919px;top:0;width:200px'), false);
    assert.equal(parked('left:-200px;top:0;width:200px'), true);
    assert.equal(parked('left:-199px;top:0;width:200px'), false);
    assert.equal(parked('left:0;top:1080px;width:200px'), true);
    assert.equal(parked('right:1920px;top:0'), true);
    assert.equal(parked('left:100%;top:0;width:200px'), false);
  });

  it('does not count one the show may bring in', () => {
    assert.equal(parked('left:1920px;top:0;width:200px;transform:translate(-400px, 0)'), false);
    const timed = read('<p data-timing="fade" style="position:absolute;left:1920px;top:0;width:200px">In</p>');
    assert.equal(nodeAt(timed, [0])!.timing === undefined || !restsOffSlide(nodeAt(timed, [0])!), true);
    const built = read('<p data-build-in="fade" style="position:absolute;left:1920px;top:0;width:200px">In</p>');
    assert.ok(nodeAt(built, [0])!.buildIn);
    assert.equal(restsOffSlide(nodeAt(built, [0])!), false);
  });

  it('leaves its words out of the title and of search', () => {
    const slide = at('left:1920px;top:0;width:200px');
    assert.equal(slideTitle(slide), 'Shown');
    assert.equal(searchSlide(slide, 'Aside').length, 0);
    assert.equal(searchSlide(at('left:1800px;top:0;width:200px'), 'Aside').length, 1);
  });

  it('tells where text that sizes itself ends once it is dragged past the near edge, and lets go when it comes back', () => {
    const slide = read('<h2 style="position:absolute;left:100px;top:80px">Aside</h2>');
    const drawn = { x: 100, y: 80, w: 150, h: 60 };
    const out = moveLayer(slide, [0], -300, 0, drawn);
    assert.equal(styleOf(out, 0).left, undefined);
    assert.equal(styleOf(out, 0).right, '1970px');
    assert.equal(styleOf(out, 0).height, undefined);
    assert.equal(slideTitle(out), undefined);
    const back = moveLayer(out, [0], 300, 0, { ...drawn, x: -200 });
    assert.deepEqual(styleOf(back, 0), styleOf(slide, 0));
  });
});

describe('what a layer is held by', () => {
  const host = (layer: string): Slide => read(`<div style="position:absolute;left:0;top:0;width:1000px;height:500px"><img alt="" style="position:absolute;${layer}"></div>`);

  it('keeps percentages and far edges when it is resized', () => {
    const wide = setNodeRect(host('left:10%;top:20%;width:242px;height:60px'), [0, 0], { x: 100, y: 90, w: 322, h: 80 });
    assert.deepEqual([styleOf(wide, 0, 0).left, styleOf(wide, 0, 0).top, styleOf(wide, 0, 0).width], ['10%', '18%', '322px']);
    const mixed = setNodeRect(host('left:calc(10% + 4px);bottom:20px;width:100px;height:60px'), [0, 0], { x: 110, y: 400, w: 100, h: 90 });
    assert.equal(styleOf(mixed, 0, 0).left, 'calc(10% + 10px)');
    assert.equal(styleOf(mixed, 0, 0).top, undefined);
    assert.equal(styleOf(mixed, 0, 0).bottom, '10px');
  });

  it('keeps a stretched layer stretched', () => {
    const slide = setNodeRect(host('left:10px;right:30px;top:0;height:60px'), [0, 0], { x: 20, y: 0, w: 900, h: 60 });
    assert.deepEqual([styleOf(slide, 0, 0).left, styleOf(slide, 0, 0).right, styleOf(slide, 0, 0).width], ['20px', '80px', undefined]);
  });
});

describe('leaving a box', () => {
  it('a plain group goes on fitting the member that was moved', () => {
    const slide = read(
      '<div data-group style="position:absolute;left:100px;top:100px;width:300px;height:100px">' +
      '<img alt="" style="position:absolute;left:0;top:0;width:100px;height:100px"><img alt="" style="position:absolute;left:200px;top:0;width:100px;height:100px"></div>',
    );
    const moved = moveMember(slide, [0, 0], -60, 40, () => null)!;
    assert.deepEqual(placedRect(moved, [0]), { x: 40, y: 100, w: 360, h: 140 });
    assert.deepEqual(placedRect(moved, [0, 0]), { x: 0, y: 40, w: 100, h: 100 });
    assert.deepEqual(placedRect(moved, [0, 1]), { x: 260, y: 0, w: 100, h: 100 });
    assert.equal(moveMember(read(TEXT), [0], 1, 1, () => null), undefined);
  });

  it('drops a shift that the measured place already has in it, and nothing else', () => {
    const shifted = (transform: string) => withoutShift(nodeAt(read(`<p style="position:absolute;left:0;top:0;transform:${transform}">x</p>`), [0])!).style.transform;
    assert.equal(shifted('translate(40px, 0)'), undefined);
    assert.equal(shifted('translate(40px, 10px) rotate(12deg)'), 'rotate(12deg)');
    assert.equal(shifted('rotate(12deg)'), 'rotate(12deg)');
  });
});
