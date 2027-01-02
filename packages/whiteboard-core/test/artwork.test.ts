import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as board from '../src/index.ts';
import { paintSurface } from '../src/look-paint/paint.ts';
import { completePath, geometryForPaint, geometryStatus } from '../src/drawn-svg/look-marks.ts';
import { fabricPaint, hangingCloth, type Fabric } from '../src/drawn-svg/fabric.ts';
import { illustratePerson } from '../src/drawn-svg/character-art.ts';

const brush: board.DrawingStroke = {
  tool: 'line', color: 'ink', size: 1, style: 'marker', seed: 19, zoom: 1, unit: 0.5,
  points: board.encodeReplaySamples([[8.5, 12.4, 0.6, 0], [10, 14, 0.3, 4]]),
};

describe('paint in a drawing with a moving origin', () => {
  it('keeps a valid source corner and drops extra fields in invalid coordinates', () => {
    const read = (from: string) => board.normalizeDrawingStroke({ ...brush, from })?.from;
    assert.equal(read('-18.25,20.2'), '-18.25,20.2');
    for (const bad of ['99,1,2', '-1000000000,8', '.25,9', '1, 2', '1e2,3', '24.125,1', '--1,0']) assert.equal(read(bad), undefined);
  });

  it('adds the origin to the bounds before rounding and grouping', () => {
    const a = { ...brush, from: '200.2,-10.5' };
    const b = { ...brush, from: '210,-14' };
    assert.deepEqual(board.drawingEditSummaries({ a, b, c: brush }, []), [
      { did: 'drew', box: [198, -13, 231, 15] }, { did: 'drew', box: [-2, 1, 21, 25] },
    ]);
  });

  it('translates only the first recorded sample without touching stored marks', () => {
    const saved = { brush, dot: { ...brush, from: '7.1,-3' } };
    assert.equal(board.strokeCorner([7.102, -2.981]), '7.1,-3');
    assert.equal(board.positionDrawingStrokes(saved, [7.1, -3]), saved);
    const translated = board.positionDrawingStrokes(saved, [5.6, 0]);
    assert.equal(translated.brush, brush);
    assert.equal(translated.dot!.from, '7.1,-3');
    assert.equal(saved.dot.points, brush.points);
    assert.equal(translated.dot!.points, board.encodeReplaySamples([[10, 9.4, 0.6, 0], [11.5, 11, 0.3, 4]]));
  });

  it('checks the four sides of a preview in drawing units', () => {
    const box = [7, 11, 4, 4] as const;
    assert.equal(board.strokeInside(box, brush, 1), true);
    assert.equal(board.strokeInside(box, brush, 1.1), false);
    assert.equal(board.strokeInside([9, 13, 1, 1], brush, -1), true);
  });
});

describe('retaining a drawing viewport', () => {
  const art = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-8 24 200 100">' +
    '<g id="lamp"><rect x="2" y="30" width="16" height="24" fill="#4a9"/></g>' +
    '<g id="chair"><rect x="55" y="71" width="28" height="20" fill="#7af"/></g></svg>';
  const image: board.ImageElement = { type: 'image', id: 'room', src: board.svgToBase64DataUrl(art), x: 70, y: 30, w: 400, h: 200 };

  it('keeps a wide margin on one side and caps expansion of the opposite side', () => {
    const page = [-8, 24, 200, 100] as const;
    assert.deepEqual(board.fitDrawingViewport(page, [[-4, 0, 204, 102]]), page);
    assert.deepEqual(board.fitDrawingViewport(page, [[-5, -27, 680, 102]], [-340, 0, 200, 100]), [-348, -13, 600, 137]);
    const enlarged = art.replace('viewBox="-8 24 200 100"', 'class="of -8 24 200 100" viewBox="-25 20 217 104"');
    const space = board.spaceOfSvg(enlarged)!;
    assert.deepEqual(space.offset, [17, 4]);
    assert.deepEqual(board.preserveDrawingSpace(space, []), [-17, -4, 200, 100]);
    assert.deepEqual(board.preserveDrawingSpace(space, [[-7, 0, 0, 0]]), [0, -4, 200, 100]);
  });

  it('rounds a crop outward once and preserves its on-board scale', () => {
    const before = board.spaceOfSvg(art)!;
    const cropped = { ...image, crop: { zoom: 2, x: 0.500001, y: 0.499999 } };
    assert.deepEqual(board.cropOnDrawing(cropped, before), [50, 25, 150, 75]);
    const expanded = [-58, -1, 300, 150] as const;
    const fitted = board.resizedDrawing(cropped, before.view, expanded, true);
    assert.equal(fitted.crop?.zoom, 3);
    assert.ok(Math.abs(fitted.crop.x - 0.5000005) < 1e-12);
    assert.ok(Math.abs(fitted.crop.y - 0.4999995) < 1e-12);
    assert.deepEqual(board.resizedDrawing({ ...image, turn: 90 }, before.view, [-8, 24, 240, 100], true),
      { x: 30, y: 70, w: 480, h: 200 });
  });

  it('can expand, then return to the previous drawing after a layer move', () => {
    const ref = { id: 'lamp', n: 0 };
    const moved = board.setDrawingLayerMatrix(art, ref, [1, 0, 0, 1, -35, 0]);
    const first = board.fitLayerEdit(image, art, moved);
    assert.ok(typeof first !== 'string');
    assert.deepEqual(first.frame, { x: 0, y: 30, w: 470, h: 200 });
    assert.deepEqual(board.spaceOfSvg(first.svg)?.page, [-8, 24, 200, 100]);
    const returned = board.setDrawingLayerMatrix(first.svg, ref, board.IDENTITY_MATRIX);
    const last = board.fitLayerEdit({ ...image, ...first.frame }, first.svg, returned);
    assert.ok(typeof last !== 'string');
    assert.deepEqual(last.frame, { x: 70, y: 30, w: 400, h: 200 });
    assert.deepEqual(board.spaceOfSvg(last.svg)?.view, [-8, 24, 200, 100]);
    assert.doesNotMatch(last.svg, /class="of /);
  });
});

describe('recovering SVG drawing geometry', () => {
  function shape(markup: string) {
    const root = board.parseSvgTree('<svg xmlns="http://www.w3.org/2000/svg">' + markup + '</svg>');
    assert.ok(root instanceof board.XmlElement);
    return root.children[0]!;
  }

  it('stops at an incomplete group without truncating arcs or decimal exponents', () => {
    assert.equal(completePath('M0 12L1,4 7,8 9Z'), 'M0 12L1,4 7,8');
    assert.equal(completePath('M2-1Q3 5 10 2T23'), 'M2-1Q3 5 10 2');
    for (const d of ['M3e-2,1 L6', 'M3 4 A2 4 0 1', 'M4 2 L3.2 1 Z']) assert.equal(completePath(d), d);
    for (const d of ['M3e-2,1L6 8', 'M3 4 A2 4 0 3 0 12 8', 'M3 4L,2 3']) assert.equal(geometryStatus(shape('<path d="' + d + '"/>')), 'keep');
    assert.equal(geometryStatus(geometryForPaint(shape('<path d="M4"/>'))), 'skip');
  });

  it('repairs only malformed coordinates and never edits a persisted node', () => {
    const source = shape('<rect width="6" height="10" x="1 -5" rx="4 6" ry="2 3" fill="#654"/>');
    const repaired = geometryForPaint(source);
    assert.notEqual(repaired, source);
    assert.equal(repaired.getAttribute('x'), '0');
    assert.equal(source.getAttribute('x'), '1 -5');
    assert.equal(repaired.getAttribute('rx'), '4 6');
    assert.equal(repaired.getAttribute('ry'), '2 3');
    assert.equal(repaired.getAttribute('fill'), '#654');
    assert.equal(geometryForPaint(repaired), repaired);
    assert.equal(geometryStatus(repaired), 'keep');
    const polygon = shape('<polygon points="4 2 9 2 5 12 4 2 label"/>');
    assert.equal(geometryForPaint(polygon).getAttribute('points'), '4 2 9 2 5 12 4 2');
  });
});

describe('painting named layers', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" class="of 5 8 80 48" viewBox="-5 8 100 48">' +
    '<g id="badge"><path d="M9 12L23 14 26 39 9 49 9 12 6" fill="#364dcb"/></g>' +
    '<g id="band" transform="translate(6 8)"><rect x="19" y="6" width="20" height="15" fill="#fab432"/></g></svg>';
  const run = (look: board.PaintedLook, brushes?: board.BrushPainters) => {
    const root = board.parseSvgTree(svg);
    assert.ok(root instanceof board.XmlElement);
    return board.paintDrawingLook(root, new Set(), look, 200, false, board.drawingLayerGroups(root, svg), brushes);
  };

  it('selects strokes for draft, shapes for marker and watercolor, and standalone paper', () => {
    const calls: string[] = [];
    const painter = (name: string): typeof paintSurface => (...args) => {
      calls.push(name);
      return paintSurface(...args);
    };
    for (const look of ['draft', 'marker', 'watercolor', 'paper'] as const) {
      const result = run(look, { strokes: painter('strokes'), shapes: painter('shapes') });
      assert.ok(result);
      assert.deepEqual([result.wide, result.tall], [200, 96]);
      assert.ok(result.rgba.some(value => value > 0));
      assert.deepEqual(calls.splice(0), look === 'paper' ? [] : Array(2).fill(look === 'draft' ? 'strokes' : 'shapes'));
      assert.deepEqual(result.rgba, run(look)?.rgba);
      if (look !== 'draft') assert.deepEqual(result.rgba, run(look, { strokes: painter('strokes') })?.rgba);
    }
    assert.equal(run('draft', {}), undefined);
  });
});

describe('fabric and accessories', () => {
  const skin = '#f1d3c2';
  const paint = (item: Omit<Fabric, 'color'>, mode: 0 | 1 | 2 = 1) => fabricPaint({ ...item, color: skin }, skin, mode);

  it('distinguishes head fabric from skin and preserves the tone on hanging cloth', () => {
    for (const kind of ['hood', 'garment', 'scarf', 'tie'] as const) assert.equal(paint({ kind }).fill, '#aec6e0');
    assert.equal(paint({ kind: 'hood' }, 0).fill, skin);
    assert.equal(hangingCloth({ kind: 'hood' }), true);
    assert.equal(paint({ kind: 'wrap', down: true }).cloth, '#aec6e0');
    assert.equal(paint({ kind: 'wrap', knot: true, tail: 15 }).cloth, '#aec6e0');
    assert.equal(paint({ kind: 'wrap', knot: true, tail: 14 }).cloth, undefined);
    assert.equal(paint({ kind: 'wrap', tail: 19 }).fill, skin);
    assert.deepEqual(paint({}, 2), paint({ kind: 'garment' }, 2));
  });

  it('draws clothing behind the face while retaining the arms in front', () => {
    const person = board.readPersonLayer('actor', 'floor 110 195; near wave; over arms', 250, 220)!;
    for (const kind of ['hood', 'wrap', 'tie', 'scarf'] as const) {
      const art = illustratePerson({ ...person, skin, accessories: [{ kind, color: skin, down: true }] }, 2);
      assert.match(art.back, /#aec6e0/);
      assert.match(art.front, /<path/);
      assert.doesNotMatch(art.front, /#aec6e0/);
    }
  });
});
