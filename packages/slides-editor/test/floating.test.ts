import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide } from '@openartifactsai/slides-core';
import {
  clearAndroidMenu,
  clearerSide,
  keepsSide,
  placeFloatingAcross,
  placeFloatingToolbar,
  reflectionUnder,
  sideFits,
  stripMiddle,
  underSelection,
  type FloatingLayout,
  type ScreenBox,
  type StripSides,
} from '../src/lib/floating.ts';

const base: Omit<FloatingLayout, 'selTop' | 'selBottom'> = { menuH: 40, bandTop: 60, bandBottom: 700, caret: () => null };

describe('placeFloatingToolbar', () => {
  it('sits 10px above the selection when there is room', () => {
    assert.deepEqual(placeFloatingToolbar({ ...base, selTop: 300, selBottom: 400 }), { top: 250, placed: 'above', overlaps: false });
  });

  it('goes below when the selection is near the top', () => {
    assert.deepEqual(placeFloatingToolbar({ ...base, selTop: 90, selBottom: 400 }), { top: 410, placed: 'below', overlaps: false });
  });

  it('pins to the top when the selection fills the view and no caret is known', () => {
    assert.deepEqual(placeFloatingToolbar({ ...base, selTop: 70, selBottom: 690 }), { top: 68, placed: 'above', overlaps: true });
  });

  it('stays clear of the caret line inside a tall selection', () => {
    const caret = (): { top: number; bottom: number } => ({ top: 80, bottom: 110 });
    assert.deepEqual(placeFloatingToolbar({ ...base, selTop: 70, selBottom: 690, caret }), { top: 120, placed: 'below', overlaps: true });
  });

  it('keeps above the caret when the caret is low enough', () => {
    const caret = (): { top: number; bottom: number } => ({ top: 400, bottom: 430 });
    assert.deepEqual(placeFloatingToolbar({ ...base, selTop: 70, selBottom: 690, caret }), { top: 68, placed: 'above', overlaps: true });
  });
});

describe('placeFloatingAcross', () => {
  it('centers the toolbar on the middle it is given', () => {
    assert.equal(placeFloatingAcross(500, 300, 100, 900), 350);
  });

  it('keeps 8px inside the band on both sides', () => {
    assert.equal(placeFloatingAcross(150, 300, 100, 900), 108);
    assert.equal(placeFloatingAcross(850, 300, 100, 900), 592);
  });

  it('starts at the band’s left margin when it is wider than the band', () => {
    assert.equal(placeFloatingAcross(500, 1000, 100, 900), 108);
  });

  it('rounds to whole pixels', () => {
    assert.equal(placeFloatingAcross(500.4, 301, 100, 900), 350);
  });
});

describe('stripMiddle', () => {
  const spot = { key: 'a', left: 100, width: 200, middle: 200 };

  it('is the selection’s middle when nothing holds the strip', () => {
    assert.equal(stripMiddle(spot, 'a', 140, 260, false), 270);
    assert.equal(stripMiddle(null, 'a', 140, 260, true), 270);
  });

  it('follows a held selection that moved', () => {
    assert.equal(stripMiddle(spot, 'a', 130, 200, true), 230);
  });

  it('stays put when a held selection changes size', () => {
    assert.equal(stripMiddle(spot, 'a', 100, 320, true), 200);
    assert.equal(stripMiddle(spot, 'a', 60, 280, true), 200);
  });

  it('keeps an off-center spot while the selection only moves', () => {
    const off = { key: 'a', left: 100, width: 320, middle: 200 };
    assert.equal(stripMiddle(off, 'a', 110, 320, true), 210);
  });

  it('recenters over another selection', () => {
    assert.equal(stripMiddle(spot, 'b', 400, 100, true), 450);
  });
});

describe('clearAndroidMenu', () => {
  const strip = { top: 100, bottom: 140 };
  const words = { top: 150, bottom: 170 };
  const room = { top: 0, bottom: 800 };

  it('goes up over the menu, or down under it when the top has no room', () => {
    assert.equal(clearAndroidMenu(strip, words, room, 0), -54);
    assert.equal(clearAndroidMenu(strip, words, { ...room, top: 90 }, 0), 98);
    assert.equal(clearAndroidMenu(strip, words, { top: 90, bottom: 230 }, 0), 0);
  });

  it('stays without selected words, under them, and well above them', () => {
    assert.equal(clearAndroidMenu(strip, null, room, -54), 0);
    assert.equal(clearAndroidMenu({ top: 180, bottom: 220 }, words, room, 0), 0);
    assert.equal(clearAndroidMenu({ top: 40, bottom: 80 }, words, room, 0), 0);
    assert.equal(clearAndroidMenu({ top: 100, bottom: 100 }, words, room, 0), 0);
  });

  it('keeps a move that still clears the menu', () => {
    assert.equal(clearAndroidMenu(strip, words, room, -60), -60);
    assert.equal(clearAndroidMenu(strip, words, room, 110), 110);
    assert.equal(clearAndroidMenu(strip, words, room, -20), -54);
  });

  it('rounds away from the menu', () => {
    assert.equal(clearAndroidMenu(strip, { top: 150.6, bottom: 170.2 }, room, 0), -54);
    assert.equal(clearAndroidMenu(strip, { top: 150.6, bottom: 170.2 }, { ...room, top: 90 }, 0), 99);
  });
});

const box = (left: number, top: number, right: number, bottom: number): ScreenBox => ({ left, right, top, bottom });

describe('clearerSide', () => {
  // The strip is 300×40: over the selection it takes 250–290 down, under it 410–450, 350–650 across.
  const sides: StripSides = { over: box(400, 300, 600, 400), band: box(0, 0, 1000, 800), width: 300, height: 40, words: [], pictures: [] };
  const title = box(360, 240, 640, 280);
  const under = box(360, 420, 640, 450);

  it('is above while nothing is hidden there', () => {
    assert.equal(clearerSide(sides), 'above');
    assert.equal(clearerSide({ ...sides, words: [under], pictures: [under] }), 'above');
  });

  it('is below when a line of words or a picture is above and below is empty', () => {
    assert.equal(clearerSide({ ...sides, words: [title] }), 'below');
    assert.equal(clearerSide({ ...sides, pictures: [title] }), 'below');
  });

  it('is the side that hides no words when both sides hide something', () => {
    assert.equal(clearerSide({ ...sides, words: [title], pictures: [under] }), 'below');
    assert.equal(clearerSide({ ...sides, pictures: [title, under] }), 'above');
    assert.equal(clearerSide({ ...sides, words: [title, under] }), 'above');
  });

  it('lets the strip reach 3px over a line', () => {
    assert.equal(clearerSide({ ...sides, words: [box(360, 200, 640, 253)] }), 'above');
    assert.equal(clearerSide({ ...sides, words: [box(360, 200, 640, 254)] }), 'below');
    assert.equal(clearerSide({ ...sides, words: [box(360, 287, 640, 299)] }), 'above');
  });

  it('counts only what is under the strip across, where the band keeps it', () => {
    assert.equal(clearerSide({ ...sides, words: [box(0, 240, 350, 280)] }), 'above');
    // Kept 8px inside the band the strip is at 8–308, not at -100–200.
    assert.equal(clearerSide({ ...sides, over: box(0, 300, 100, 400), words: [box(280, 240, 400, 280)] }), 'below');
  });

  it('leaves out what is in the selection or behind it', () => {
    assert.equal(clearerSide({ ...sides, words: [box(420, 290, 580, 320)], pictures: [box(0, 0, 1000, 800)] }), 'above');
    assert.equal(clearerSide({ ...sides, words: [box(420, 270, 580, 320)] }), 'below');
  });

  it('is below when there is no room above, and above when the selection is low', () => {
    const tall: StripSides = { over: box(100, 40, 300, 200), band: box(0, -8, 800, 608), width: 300, height: 44, words: [], pictures: [] };
    assert.equal(clearerSide(tall), 'below');
    assert.equal(clearerSide({ ...tall, words: [box(100, 215, 300, 235)] }), 'above');
    assert.equal(clearerSide({ ...tall, pictures: [box(100, 215, 300, 235)] }), 'above');
    assert.equal(clearerSide({ ...tall, over: box(100, 400, 300, 590), words: [box(100, 360, 300, 380)] }), 'above');
  });
});

describe('the strip under a selection', () => {
  it('needs its gap, its height and the margin of the band', () => {
    assert.equal(underSelection(400), 410);
    assert.equal(sideFits(400, 40, { bottom: 458 }), true);
    assert.equal(sideFits(400, 40, { bottom: 457 }), false);
  });

  const nodesOf = (body: string) => compileSlide(`<section id="s">${body}</section>`, { id: 's', lints: false }).slide;

  it('goes under the reflection of a picture, not of a turned one or a video', () => {
    const reach = (body: string): number => reflectionUnder(nodesOf(body).children, 200);
    const plain = '<img src="a.png" alt="a" style="position:absolute;left:0;top:0;width:200px;height:200px';
    assert.equal(reach(`${plain}">`), 0);
    const [picture] = nodesOf(`${plain}">`).children;
    assert.ok(picture?.kind === 'image');
    assert.equal(reflectionUnder([{ ...picture, reflection: 35 }], 200), 90);
    assert.equal(reflectionUnder([{ ...picture, reflection: 35 }, picture], 200), 0);
    assert.equal(reflectionUnder([{ ...picture, reflection: 35, style: { ...picture.style, transform: 'rotate(12deg)' } }], 200), 0);
    assert.equal(reflectionUnder([{ ...picture, reflection: 35, video: { src: 'a.mp4' } }], 200), 0);
  });

  it('is not looked for with a table or a text frame of a set height', () => {
    const slide = nodesOf(
      [
        '<table><tr><td>A</td></tr></table>',
        '<p style="position:absolute;left:0;top:0;width:200px;height:100px">Fixed</p>',
        '<p style="position:absolute;left:0;top:0;width:200px">Free</p>',
        '<div style="position:absolute;left:0;top:0;width:200px;height:100px"><p>Inside</p></div>',
      ].join(''),
    );
    assert.equal(keepsSide(slide, [[0]]), true);
    assert.equal(keepsSide(slide, [[1]]), true);
    assert.equal(keepsSide(slide, [[2]]), false);
    assert.equal(keepsSide(slide, [[3]]), false);
    assert.equal(keepsSide(slide, [[3, 0]]), false);
    assert.equal(keepsSide(slide, [[2], [1]]), true);
    assert.equal(keepsSide(slide, [[1], [2]]), false);
  });
});
