import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, nodeAt, pinnedRectOf, type ImageNode, type Slide } from '@openartifactsai/slides-core';
import { applyPictureEdit, CENTER, cleanCrop, cropRefusal, cropTarget, handleState, pictureRect, placePicture, resizedWindow, resizeCropFrame, trimPicture, zoomFits, type CropBox, type PictureEdit } from '../src/components/stage/crop.ts';
import { cropStart } from '../src/components/stage/crop-start.ts';

const close = (a: number, b: number, eps = 1e-6): void => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

/** The picture's rect in the old frame's coordinates, after a frame change. */
function pictureAfter(next: CropBox, image: { w: number; h: number }, crop: { zoom: number; x: number; y: number }): CropBox {
  const r = pictureRect(next, image, crop);
  return { x: next.x + r.x, y: next.y + r.y, w: r.w, h: r.h };
}

describe('resizeCropFrame', () => {
  const frame = { w: 400, h: 300 };
  const image = { w: 1600, h: 900 };

  it('keeps the picture still when a side moves in', () => {
    const crop = { zoom: 1, x: 50, y: 50 };
    const before = pictureRect(frame, image, crop);
    for (const [edge, dx, dy] of [
      ['e', -100, 0],
      ['w', 80, 0],
      ['n', 0, 50],
      ['se', -50, -60],
      ['nw', 40, 30],
    ] as const) {
      const { frame: next, crop: c } = resizeCropFrame(frame, image, crop, edge, dx, dy);
      const after = pictureAfter(next, image, c);
      close(after.x, before.x, 1e-3);
      close(after.y, before.y, 1e-3);
      close(after.w, before.w, 1e-3);
      close(after.h, before.h, 1e-3);
    }
  });

  it('moves only the dragged sides', () => {
    const { frame: next } = resizeCropFrame(frame, image, { zoom: 1, x: 50, y: 50 }, 'e', -100, 25);
    assert.deepEqual(next, { x: 0, y: 0, w: 300, h: 300 });
  });

  it('stops the frame at the picture edges', () => {
    // The picture overflows the frame sideways only (16:9 in a 4:3 frame).
    const crop = { zoom: 1, x: 50, y: 50 };
    const picture = pictureRect(frame, image, crop);
    const { frame: wide } = resizeCropFrame(frame, image, crop, 'e', 10_000, 0);
    close(wide.x + wide.w, picture.x + picture.w);
    const { frame: tall } = resizeCropFrame(frame, image, crop, 's', 0, 10_000);
    assert.equal(tall.h, frame.h);
  });

  it('keeps a minimum frame size', () => {
    const { frame: next, crop } = resizeCropFrame(frame, image, { zoom: 1, x: 50, y: 50 }, 'se', -10_000, -10_000, 8);
    assert.ok(next.w >= 8 && next.h >= 8);
    assert.ok(crop.zoom <= 50);
  });
});

describe('picture crop session', () => {
  const image = { w: 1800, h: 900 };
  const window = { x: 0, y: 0, w: 400, h: 300 };
  const rect = { ...window, x: 620, y: 440 };
  const start = { window, crop: CENTER };
  const source = '<img alt="night" src="project/ds/pics/sky.png" style="position:absolute;left:620px;top:440px;width:400px;height:300px">';
  const make = (html = source): Slide => compileSlide(`<section id="scene">${html}</section>`, { id: 'scene', lints: false }).slide;
  const slide = make();
  const edit: PictureEdit = {
    slideId: 'scene', path: [0], natural: image, bounds: rect, identity: cropTarget(slide, [0])!, start, live: start,
  };

  it('keeps a pointed pixel in place through zoom and centers an axis without overflow', () => {
    const point = { x: 70, y: 150 };
    const zoom = placePicture(start, image, 0, 0, 2.75, point);
    const before = pictureRect(window, image, start.crop);
    const after = pictureRect(window, image, zoom.crop);
    close((point.x - before.x) / before.w, (point.x - after.x) / after.w);
    close((point.y - before.y) / before.h, (point.y - after.y) / after.h);
    const moved = placePicture(zoom, image, -10000, 10000);
    assert.deepEqual(moved.crop, { zoom: 2.75, x: 100, y: 0 });
    const clean = cleanCrop(placePicture(moved, image, 0, 0, .01), image);
    assert.equal(clean.zoom, 1);
    assert.equal(clean.y, 50);
  });

  it('applies successive trims along rotated axes while preserving the opposite corner', () => {
    const left = trimPicture(start, image, 'w', 31, 0, 8);
    const top = trimPicture(left, image, 'n', 0, 12, 8);
    const next = resizedWindow(rect, top.window, start.window, 90);
    assert.deepEqual(next, { x: 629.5, y: 461.5, w: 369, h: 288 });
    assert.deepEqual(rounded(pictureAfter(top.window, image, top.crop)), rounded(pictureRect(window, image, CENTER)));
    function rounded(r: CropBox) { return [r.x, r.y, r.w, r.h].map(Math.round); }
  });

  it('leaves opening and closing a crop out of history and keeps changes to the description', () => {
    assert.equal(applyPictureEdit(slide, edit), slide);
    const current = make(source.replace('night', 'sky'));
    const next = applyPictureEdit(current, { ...edit, live: placePicture(start, image, 0, 0, 2) })!;
    assert.ok(next);
    const photo = nodeAt(next, [0]);
    assert.ok(photo?.kind === 'image');
    assert.equal(photo.alt, 'sky');
    assert.equal(photo.crop?.zoom, 2);
  });

  it('rejects replacements, structural changes and incompatible sizes', () => {
    for (const changed of [source.replace('sky.png', 'sky2.png'), source + '<p>one</p>', source.replace('400px', '210px')]) {
      assert.equal(applyPictureEdit(make(changed), edit), null);
    }
    assert.match(cropRefusal(make(source.replace('sky.png', 'sky.svg')), [0])!, /SVG/);
    assert.match(cropRefusal(make(source.replace(/src="[^"]+"/, 'data-video="/_blob/0123456789abcdef0123456789abcdef"')), [0])!, /cover/);
    assert.match(cropRefusal(make(`<div style="transform:rotate(30deg)">${source}</div>`), [0, 0])!, /transformed/);
    assert.deepEqual(handleState(slide, [0]), {});
    assert.ok(handleState(make(source.replace('position:absolute;', '')), [0])?.nw);
  });
});

describe('crop a picture that does not cover its frame', () => {
  const square = { w: 800, h: 800 };
  const outer = { w: 1000, h: 400 };
  const pinned = (style = '', attrs = ''): Slide =>
    compileSlide(`<section id="fit"><img alt="chart" src="project/pics/chart.png"${attrs} style="position:absolute;left:100px;top:50px;width:1000px;height:400px;${style}"></section>`, { id: 'fit', lints: false }).slide;
  const open = (slide: Slide, path = [0], inner = outer): PictureEdit => {
    const opened = cropStart(slide, path, square, inner, outer);
    return { slideId: 'fit', path, identity: cropTarget(slide, path)!, bounds: { x: 100, y: 50, ...outer }, ...opened, live: opened.start };
  };
  const picture = (slide: Slide, path = [0]): ImageNode => {
    const node = nodeAt(slide, path);
    assert.ok(node?.kind === 'image');
    return node;
  };

  it('starts from the picture that is seen', () => {
    const edit = open(pinned('object-fit:contain'));
    assert.deepEqual(edit.start, { window: { x: 0, y: 0, w: 400, h: 400 }, crop: CENTER });
    assert.deepEqual(edit.spare, { w: 300, h: 0 });
  });

  it('writes nothing when nothing changed, and shows the smaller frame meanwhile', () => {
    const slide = pinned('object-fit:contain');
    assert.equal(applyPictureEdit(slide, open(slide)), slide);
    assert.deepEqual(pinnedRectOf(picture(applyPictureEdit(slide, open(slide), true)!)), { x: 400, y: 50, w: 400, h: 400 });
  });

  it('leaves the frame as large as the window, filled by the picture', () => {
    const slide = pinned('object-fit:contain');
    const edit = open(slide);
    const node = picture(applyPictureEdit(slide, { ...edit, live: placePicture(edit.start, edit.natural, 0, 0, 2) })!);
    assert.equal(node.style.width, '400px');
    assert.equal(node.style.height, '400px');
    assert.equal(node.style.left, '400px');
    assert.equal(node.style['object-fit'], 'cover');
    assert.equal(node.crop?.zoom, 2);
    const trimmed = picture(applyPictureEdit(slide, { ...edit, live: trimPicture(edit.start, edit.natural, 'e', -100, 0, 8) })!);
    assert.deepEqual(pinnedRectOf(trimmed), { x: 400, y: 50, w: 300, h: 400 });
  });

  it('gives the room to the margins of a picture in a row', () => {
    const slide = (margin: string): Slide =>
      compileSlide(`<section id="fit"><div style="display:flex;flex-direction:row"><img alt="chart" src="project/pics/chart.png" style="width:1000px;height:400px;object-fit:contain${margin}"></div></section>`, { id: 'fit', lints: false }).slide;
    const crop = (from: Slide): ImageNode => {
      const edit = open(from, [0, 0]);
      return picture(applyPictureEdit(from, { ...edit, live: placePicture(edit.start, edit.natural, 0, 0, 2) })!, [0, 0]);
    };
    assert.deepEqual([crop(slide('')).style.width, crop(slide('')).style.margin], ['400px', '0px 300px 0px 300px']);
    assert.equal(crop(slide(';margin:10px 20px')).style.margin, '10px 320px 10px 320px');
    // An auto margin already decides the room beside the picture.
    assert.equal(open(slide(';margin:0 auto'), [0, 0]).spare, undefined);
  });

  it('keeps a frame that is seen or that something else sizes', () => {
    for (const style of ['background:#fff', 'border:2px solid #000', 'box-shadow:0 2px 8px #0008', 'transform:skewX(10deg)']) {
      assert.equal(open(pinned(`object-fit:contain;${style}`)).spare, undefined, style);
    }
    assert.deepEqual(open(pinned('object-fit:contain;background:transparent')).spare, { w: 300, h: 0 });
    assert.equal(cropStart(pinned('object-fit:contain'), [0], square, { w: 401, h: 400 }, { w: 401, h: 400 }).spare, undefined);
    assert.equal(cropStart(pinned('object-fit:contain'), [0], { w: 999, h: 400 }, outer, outer).spare, undefined, 'less than 2px');
  });

  it('crops a stretched picture as it is stretched', () => {
    const slide = pinned('object-fit:fill', ' data-crop="2 3 25% 75%"');
    const edit = open(slide);
    assert.deepEqual(edit.natural, { w: 2000, h: 1200 });
    assert.deepEqual(edit.start.crop, { zoom: 2, x: 25, y: 75 });
    assert.equal(applyPictureEdit(slide, edit), slide);
    const larger = picture(applyPictureEdit(slide, { ...edit, live: placePicture(edit.start, edit.natural, 0, 0, 4) })!);
    assert.equal(larger.style['object-fit'], 'fill');
    assert.deepEqual([larger.crop?.zoom, larger.crop?.down], [4, 6]);
    // Trimming the frame to half its width doubles the zoom across only.
    const half = picture(applyPictureEdit(slide, { ...edit, live: trimPicture(edit.start, edit.natural, 'e', -500, 0, 8) })!);
    assert.deepEqual([half.style.width, half.crop?.zoom, half.crop?.down], ['500px', 4, 3]);
  });

  it('keeps an evenly zoomed stretched picture stretched, and drops a zoom that is back at 1', () => {
    const slide = pinned('object-fit:fill');
    const edit = open(slide);
    const zoomed = picture(applyPictureEdit(slide, { ...edit, live: placePicture(edit.start, edit.natural, 0, 0, 2) })!);
    assert.deepEqual([zoomed.crop?.zoom, zoomed.crop?.down], [2, 2]);
    const cropped = pinned('object-fit:fill', ' data-crop="2 2 50% 50%"');
    const back = open(cropped);
    assert.equal(picture(applyPictureEdit(cropped, { ...back, live: placePicture(back.start, back.natural, 0, 0, 1) })!).crop, undefined);
  });

  it('stops a stretched picture at the largest zoom on either axis', () => {
    const edit = open(pinned('object-fit:fill', ' data-crop="1 2 50% 50%"'));
    assert.equal(zoomFits(edit, placePicture(edit.start, edit.natural, 0, 0, 25)), true);
    assert.equal(zoomFits(edit, placePicture(edit.start, edit.natural, 0, 0, 25.01)), false);
    assert.equal(zoomFits({ natural: square }, placePicture(edit.start, square, 0, 0, 50)), true);
  });
});
