import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { compileSlide, nodeAt, type NodePath, type Rect, type Slide, type SlideNode, type StyleMap } from '@openartifactsai/slides-core';
import { fitInto } from '../src/lib/replace-fit.ts';
import { fillsPictureBox, hasEmptyPictureBox, isEmptyPictureBox, replaceableIn, replaceKey, replaceRow, replaceTargets, type DrawnBoxes } from '../src/lib/replace-selection.ts';

const PICTURE = `/_blob/${'a'.repeat(32)}`;
const OTHER = `/_blob/${'b'.repeat(32)}`;
const slideOf = (body: string): Slide => compileSlide(`<section id="s">${body}</section>`, { faces: new Set(), lints: false }).slide;
const nodesOf = (body: string): SlideNode[] => slideOf(body).children;
const at = (left: number, top: number, width: number, height?: number): string =>
  `position:absolute; left:${left}px; top:${top}px; width:${width}px${height === undefined ? '' : `; height:${height}px`}`;
const box = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const rounded = (rect: { x: number; y: number; w?: number; h?: number }): (number | undefined)[] => [rect.x, rect.y, rect.w, rect.h].map((n) => (n === undefined ? n : Math.round(n * 100) / 100));

function fit(body: string, old: string, into: Rect, sizes: ({ w: number; h: number } | undefined)[] = []): { rect: (number | undefined)[]; node: SlideNode; style: StyleMap }[] {
  const slide = slideOf(old);
  return fitInto(slide, nodesOf(body), sizes, slide.children[0]!, into).map(({ node, rect }) => ({ rect: rounded(rect), node, style: node.style }));
}

const GREEN = `<div style="${at(100, 100, 400, 240)}; background:#2e8b57"></div>`;
const TRIANGLE = `<x-shape kind="diamond" style="${at(100, 100, 400, 240)}; background:#2e8b57"></x-shape>`;

describe('sizing copies for the box they take over', () => {
  it('covers a filled box with a picture and keeps its corners', () => {
    const [placed] = fit(`<img src="${PICTURE}" alt="Boat" data-crop="2 50% 50%" style="${at(0, 0, 400, 200)}">`, GREEN.replace('background', 'border-radius:16px; background'), box(100, 100, 400, 240));
    assert.deepEqual(placed!.rect, [100, 100, 400, 240]);
    assert.equal(placed!.style['object-fit'], 'cover');
    assert.equal(placed!.style['border-radius'], '16px');
    assert.ok(placed!.node.kind === 'image' && placed!.node.crop === undefined);
  });

  it('centers a picture in anything else, whole', () => {
    const [placed] = fit(`<img src="${PICTURE}" alt="Boat" style="${at(0, 0, 400, 200)}">`, TRIANGLE, box(100, 100, 400, 240));
    assert.deepEqual(placed!.rect, [100, 120, 400, 200]);
    assert.notEqual(placed!.style['object-fit'], 'cover');
  });

  it('enlarges one thing to fit and scales what is inside it', () => {
    const [placed] = fit(`<div data-group style="${at(10, 20, 100, 50)}"><x-shape kind="rect" style="${at(10, 10, 20, 20)}; background:#123456"></x-shape></div>`, TRIANGLE, box(100, 100, 400, 240));
    assert.deepEqual(placed!.rect, [100, 120, 400, 200]);
    assert.ok(placed!.node.kind === 'box');
    assert.equal(placed!.node.children[0]!.style.left, '40px');
    assert.equal(placed!.node.children[0]!.style.width, '80px');
  });

  it('never enlarges words', () => {
    const [placed] = fit(`<div style="${at(0, 0, 200, 100)}; background:#eeeeee"><p>Note</p></div>`, TRIANGLE, box(100, 100, 400, 240));
    assert.deepEqual(placed!.rect, [200, 170, 200, 100]);
    assert.ok(placed!.node.kind === 'box');
    assert.equal(placed!.node.children[0]!.style['font-size'], undefined);
  });

  it('writes down the size of words it shrinks', () => {
    const [placed] = fit(`<div style="${at(0, 0, 800, 400)}; background:#eeeeee"><h2>Plan</h2><p style="font-size:40px">Note</p></div>`, TRIANGLE, box(100, 100, 400, 240));
    assert.deepEqual(placed!.rect, [100, 120, 400, 200]);
    assert.ok(placed!.node.kind === 'box');
    assert.deepEqual(placed!.node.children.map((child) => child.style['font-size']), ['32px', '20px']);
  });

  it('gives words, a table and anything without a height the width of the box, and lets them find their height', () => {
    for (const body of [
      `<p style="${at(900, 700, 300, 80)}">Words</p>`,
      `<table style="${at(900, 700, 300)}"><tbody><tr><td>1</td></tr></tbody></table>`,
      `<div style="${at(900, 700, 300)}; background:#eeeeee"><p>Card</p></div>`,
    ])
      assert.deepEqual(fit(body, GREEN, box(100, 100, 400, 240))[0]!.rect, [100, 100, 400, undefined], body);
  });

  it('uses the size measured where a copy came from', () => {
    const [placed] = fit(`<div style="${at(900, 700, 300)}; background:#eeeeee"><x-icon name="Star"></x-icon></div>`, TRIANGLE, box(100, 100, 400, 240), [{ w: 300, h: 300 }]);
    assert.deepEqual(placed!.rect, [180, 100, 240, 240]);
    assert.ok(placed!.node.kind === 'box');
    assert.equal(placed!.node.children[0]!.style.width, '51.2px');
  });

  it('keeps several copies in the same places to one another', () => {
    const placed = fit(
      `<x-shape kind="rect" style="${at(0, 0, 100, 100)}; background:#123456"></x-shape><x-shape kind="rect" style="${at(300, 100, 100, 100)}; background:#123456"></x-shape>`,
      TRIANGLE,
      box(100, 100, 800, 800),
    );
    assert.deepEqual(placed.map(({ rect }) => rect), [[100, 300, 200, 200], [700, 500, 200, 200]]);
  });

  it('moves both ends of a line', () => {
    const [placed] = fit(`<x-connector x1="100" y1="100" x2="300" y2="200"></x-connector>`, TRIANGLE, box(1000, 500, 400, 400));
    assert.ok(placed!.node.kind === 'connector');
    const { x1, y1, x2, y2 } = placed!.node.points!;
    assert.deepEqual([x1, y1, x2, y2].map((end) => end.value), [1000, 600, 1400, 800]);
  });

  it('fits by its other side a thing with no width, or a box with no width', () => {
    assert.deepEqual(fit(`<x-shape kind="rect" style="${at(0, 0, 100, 50)}; background:#123456"></x-shape>`, TRIANGLE, box(100, 100, 400, 100))[0]!.rect, [200, 100, 200, 100]);
    assert.ok(fit(`<x-shape kind="rect" style="${at(0, 0, 100, 50)}; background:#123456"></x-shape>`, TRIANGLE, box(100, 100, 0, 100)).every(({ rect }) => rect.every(Number.isFinite)));
    assert.deepEqual(fit(`<x-connector x1="100" y1="100" x2="100" y2="300"></x-connector>`, TRIANGLE, box(0, 0, 400, 400)).length, 1);
  });

  it('keeps copies apart as they stood, one moved back by half its size included', () => {
    const [left, right] = fit(`<div style="${at(100, 100, 100, 100)}; background:#123456; transform:translate(-50%, -50%)"></div><div style="${at(150, 50, 100, 100)}; background:#123456"></div>`, TRIANGLE, box(0, 0, 400, 200));
    assert.deepEqual(left!.rect, [0, 0, 200, 200]);
    assert.deepEqual(right!.rect, [200, 0, 200, 200]);
  });

  it('gives charts and frames the whole box', () => {
    const [placed] = fit(`<x-embed style="${at(0, 0, 100, 100)}"><p>hi</p></x-embed>`, TRIANGLE, box(100, 100, 400, 240));
    assert.deepEqual(placed!.rect, [100, 100, 400, 240]);
  });
});

/** A stage that draws pinned elements where they are written, and says every picture is 400x200. */
function drawing(slide: Slide): DrawnBoxes {
  return {
    place: (path) => {
      const style = nodeAt(slide, path)?.style;
      const read = (value: string | undefined): number => parseFloat(value ?? '0');
      return style ? { box: box(read(style.left), read(style.top), read(style.width), read(style.height)), parent: { w: 1920, h: 1080 } } : null;
    },
    picture: () => null,
  };
}

function replaceIn(slide: Slide, targets: NodePath[], body: string, drawn = drawing(slide)): ReturnType<typeof replaceTargets> {
  return replaceTargets(slide, targets, nodesOf(body), [], drawn);
}

describe('replacing a selection', () => {
  const words = (name: string, x: number): string => `<p id="${name}" style="${at(x, 100, 300)}">${name}</p>`;

  it('puts the copy into every selected element', () => {
    const slide = slideOf(words('a', 0) + words('b', 400) + words('c', 800));
    const done = replaceIn(slide, [[0], [2]], '<p>Same</p>');
    assert.ok(typeof done === 'object');
    assert.deepEqual(done.slide.children.map((node) => (node.kind === 'text' ? node.runs.map((run) => run.text).join('') : '')), ['Same', 'b', 'Same']);
    assert.deepEqual(done.selection, [[0], [2]]);
  });

  it('selects everything that was put in, counting what came before', () => {
    const rect = (x: number): string => `<x-shape kind="diamond" style="${at(x, 0, 100, 100)}; background:#123456"></x-shape>`;
    const done = replaceIn(slideOf(rect(0) + words('b', 400) + rect(900)), [[0], [2]], rect(0) + rect(200));
    assert.ok(typeof done === 'object');
    assert.deepEqual(done.slide.children.map((node) => node.kind), ['shape', 'shape', 'text', 'shape', 'shape']);
    assert.deepEqual(done.selection, [[0], [1], [3], [4]]);
  });

  it('skips what is not drawn, and says so when nothing is left', () => {
    const slide = slideOf(words('a', 0) + words('b', 400));
    const only = (n: number): DrawnBoxes => ({ ...drawing(slide), place: (path) => (path[0] === n ? drawing(slide).place(path) : null) });
    const icon = `<x-icon name="Star" style="${at(0, 0, 64, 64)}"></x-icon>`;
    const done = replaceIn(slide, [[0], [1]], icon, only(1));
    assert.ok(typeof done === 'object');
    assert.deepEqual(done.slide.children.map((node) => node.kind), ['text', 'icon']);
    assert.deepEqual(done.selection, [[1]]);
    assert.equal(replaceIn(slide, [[0], [1]], icon, only(5)), 'misfit');
  });

  it('changes nothing when the words of a group are locked, or when several copies would go into a row', () => {
    const group = slideOf(`<div data-group style="${at(0, 0, 400, 200)}"><p data-locked style="${at(0, 0, 200)}">Kept</p></div>`);
    assert.equal(replaceIn(group, [[0]], '<p>No</p>'), 'locked');
    const row = slideOf('<div style="display:flex; flex-direction:row"><p>one</p><p>two</p></div>');
    assert.equal(replaceIn(row, [[0, 0]], '<p>a</p><p>b</p>'), 'misfit');
  });

  it('pins down the box of a picture before another shape of picture goes in', () => {
    const slide = slideOf(`<img src="${PICTURE}" alt="Boat" style="position:absolute; left:10px; top:10px; width:400px">`);
    const drawn: DrawnBoxes = { ...drawing(slide), picture: () => ({ w: 400, h: 200, natural: { w: 800, h: 400 } }) };
    const done = replaceIn(slide, [[0]], `<img src="${OTHER}" alt="Pier">`, drawn);
    assert.ok(typeof done === 'object');
    const [node] = done.slide.children;
    assert.ok(node?.kind === 'image');
    assert.deepEqual([node.src, node.alt, node.style.width, node.style.height], [OTHER, 'Pier', '400px', '200px']);
  });
});

describe('filling an empty picture box', () => {
  it('keeps the place, the size and the look of the box', () => {
    const slide = slideOf(`<img alt="" style="${at(200, 100, 640, 360)}; border-radius:24px"><p>Words</p>`);
    const done = replaceIn(slide, [[0]], `<img src="${PICTURE}" alt="Boat" style="${at(900, 700, 300, 300)}">`);
    assert.ok(typeof done === 'object');
    const [node, words] = done.slide.children;
    assert.ok(node?.kind === 'image');
    assert.deepEqual([node.src, node.alt], [PICTURE, 'Boat']);
    assert.deepEqual((['left', 'top', 'width', 'height', 'border-radius'] as const).map((side) => node.style[side]), ['200px', '100px', '640px', '360px', '24px']);
    assert.equal(words, slide.children[1]);
    assert.deepEqual(done.selection, [[0]]);
  });
});

describe('what can be replaced', () => {
  const layout = (node: SlideNode): boolean => node.kind === 'box' && !node.group;

  it('takes unlocked elements, and children of a layout but not the layout on the slide', () => {
    const slide = slideOf(`<div><p>one</p><p data-locked>two</p></div><p style="${at(0, 0, 100)}">three</p>`);
    assert.deepEqual(replaceableIn(slide, [[0, 0], [0, 1], [1], [7]], layout), [[0, 0], [1]]);
    assert.deepEqual(replaceableIn(slide, [[0]], layout), []);
    assert.deepEqual(replaceableIn(slide, [[0], [0, 0]], () => false), [[0]]);
  });

  it('knows an empty picture box, filled or not, and what fills it', () => {
    const [empty, tinted, full] = nodesOf(`<img alt="" style="${at(0, 0, 100, 100)}"><img alt="" style="${at(0, 0, 100, 100)}; background:linear-gradient(#123456, #654321)"><img src="${PICTURE}" alt="Boat">`);
    assert.equal(isEmptyPictureBox(empty), true);
    assert.equal(isEmptyPictureBox(tinted), true);
    assert.equal(isEmptyPictureBox(full), false);
    assert.equal(isEmptyPictureBox({ ...empty!, notShown: '1' } as SlideNode), false);
    assert.equal(fillsPictureBox([full!]), true);
    assert.equal(fillsPictureBox([full!, full!]), false);
    assert.equal(fillsPictureBox([{ ...full!, video: { src: OTHER } } as SlideNode]), false);
    assert.equal(fillsPictureBox(nodesOf('<p>Words</p>')), false);
    assert.equal(fillsPictureBox([{ ...full!, src: 'data:image/svg+xml;utf8,<svg/>' } as SlideNode]), false);
  });

  it('finds an empty picture box on the slide itself', () => {
    const empty = `<img alt="" style="${at(0, 0, 100, 100)}">`;
    assert.equal(hasEmptyPictureBox(slideOf(`<p>one</p>${empty}`)), true);
    assert.equal(hasEmptyPictureBox(slideOf(`<p>one</p><img src="${PICTURE}" alt="Boat">`)), false);
  });
});

describe('when replacing is on offer', () => {
  it('lists the menu row', () => {
    const row = { copied: 'nothing', cellMenu: false, replaceable: 1, canPressPaste: true } as const;
    assert.deepEqual(replaceRow(row), { listed: true, needsCopy: false });
    assert.deepEqual(replaceRow({ ...row, canPressPaste: false }), { listed: true, needsCopy: true });
    assert.deepEqual(replaceRow({ ...row, copied: 'elements', canPressPaste: false }), { listed: true, needsCopy: false });
    assert.deepEqual(replaceRow({ ...row, replaceable: 0 }), { listed: false, needsCopy: false });
    assert.deepEqual(replaceRow({ ...row, copied: 'slides' }), { listed: false, needsCopy: false });
    assert.deepEqual(replaceRow({ ...row, cellMenu: true }), { listed: false, needsCopy: false });
  });

  it('takes the shortcut only when there is something to do or to say', () => {
    assert.equal(replaceKey({ replaceable: 0, allLocked: false, repeat: false }), 'pass');
    assert.equal(replaceKey({ replaceable: 2, allLocked: false, repeat: false }), 'replace');
    assert.equal(replaceKey({ replaceable: 0, allLocked: true, repeat: false }), 'refuse');
    assert.equal(replaceKey({ replaceable: 2, allLocked: false, repeat: true }), 'swallow');
    assert.equal(replaceKey({ replaceable: 0, allLocked: true, repeat: true }), 'swallow');
  });
});
