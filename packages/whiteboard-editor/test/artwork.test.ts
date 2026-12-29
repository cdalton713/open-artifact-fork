import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  createCommandHistory, drawingStrokeDigest, encodeReplaySamples, IDENTITY_MATRIX, svgToBase64DataUrl,
  type DrawingStroke, type ImageElement,
} from '@openartifactsai/whiteboard-core';
import { chooseUnderlays, crossingKeys, exportQuota, screenQuotas, type CutPath } from '../src/lib/eraser-cuts.ts';
import { editCoordinates, eraserAimAt, drawingLayerSeats, layerThumbnailBox, layerUnders, pagePoint, strokePlacement, underlaysAt, visibleStrokes, withUnderlayHints } from '../src/lib/drawing-paint.ts';
import { clearDrawingEdits, openPainting, paintPress, paintingElement, recolorShape, shapesToColor } from '../src/services/drawing-paint.ts';
import { setLayerHistory } from '../src/services/drawing-layers.ts';
import { useDrawingPaint } from '../src/state/drawing-paint.ts';
import { setBoardSnapshot, useBoard } from '../src/state/board.ts';
import { useSelection } from '../src/state/selection.ts';
import { useTool } from '../src/state/tool.ts';
import { previewScale, recordingKey, recordingPreview, wetPreviewFits } from '../src/lib/wet-strokes.ts';

const mark: DrawingStroke = {
  tool: 'line', style: 'comic', unit: 1, size: 1, zoom: 2, color: '#4834b0', seed: 17, pen: true, layer: 'rim',
  points: encodeReplaySamples([[5, 3, 0.4, 0], [15, 15, 0.6, 32]]), from: '30,18',
};
const svg = '<svg xmlns="http://www.w3.org/2000/svg" class="of 18 9 120 100" viewBox="3 -6 135 115">' +
  '<g id="plate"><rect x="18" y="9" width="120" height="100" fill="#ddf"/></g>' +
  '<g id="rim" transform="matrix(1.5 0 0 1.5 2 3)"><rect x="18" y="9" width="9" height="4" fill="#ba9"/></g></svg>';
const image: ImageElement = { id: 'dish', type: 'image', src: svgToBase64DataUrl(svg), x: 0, y: 0, w: 270, h: 230, brushed: { a: mark } };

describe('drawing origins in previews', () => {
  it('shares coordinates for the layer menu, painting, hit testing and erasing', () => {
    const coords = editCoordinates(image.src);
    assert.deepEqual(coords.corner, [18, 9]);
    assert.deepEqual(coords.offset, [15, 15]);
    assert.equal(coords.longest, 120);
    assert.deepEqual(strokePlacement(image, [135, 115]), { scale: 2, x: 30, y: 30 });
    assert.deepEqual(pagePoint(image.src, [32, 27]), [17, 12]);
    const strokes = visibleStrokes(image);
    assert.equal(visibleStrokes(image), strokes);
    assert.equal(strokes.a?.points, encodeReplaySamples([[17, 12, 0.4, 0], [27, 24, 0.6, 32]]));
    const seats = drawingLayerSeats(image.src);
    assert.deepEqual(seats.get('rim')?.place, [1.5, 0, 0, 1.5, 11, 7.5]);
    assert.deepEqual(eraserAimAt(image, seats, [51.5, 40.5]), { spares: true, layer: 'rim' });
    assert.deepEqual(layerThumbnailBox(image, 'rim', [26, 22.5, 39.5, 28.5]), [26, 22.5, 73.25, 65.25]);
    const other = { ...image, src: svgToBase64DataUrl(svg.replace('of 18 9 120 100', 'of 30 18 100 90')) };
    assert.equal(visibleStrokes(other).a, mark);
    assert.notEqual(drawingStrokeDigest(strokes.a!), drawingStrokeDigest(mark));
  });

  it('uses the visible corner if the layer geometry cannot be read', () => {
    const source = svgToBase64DataUrl(svg.replace('<svg ', '<svg preserveAspectRatio="none" '));
    assert.deepEqual(editCoordinates(source).corner, [3, -6]);
    assert.deepEqual(pagePoint(source, [6, 5]), [6, 5]);
  });

  it('keys a brush by the ordered painting fields only', () => {
    const labels = ['line', 'comic', '1', '#4834b0', '1', '2', '17', 'true', '', '', mark.points];
    const digest = createHash('sha256').update(labels.join(',')).digest('hex').slice(0, 20);
    assert.equal(drawingStrokeDigest(mark), digest);
    assert.equal(drawingStrokeDigest({ ...mark, from: '0,0', layer: 'plate' }), digest);
    assert.notEqual(drawingStrokeDigest({ ...mark, joins: 'aa' }), digest);
    const wet = { size: 5, zoom: 1, seed: 43, count: 2, points: mark.points, box: [5, 3, 15, 15] as [number, number, number, number] };
    const line = { id: 'p', color: '#61804c', brush: 'marker' as const, width: 5, points: [5, 3, 15, 15], wet };
    const match = createHash('sha256').update(['marker#61804c', '5', '43', '1', '', '', wet.points].join(',')).digest('hex').slice(0, 20);
    assert.equal(recordingKey(line), match);
    assert.notEqual(recordingKey({ ...line, color: '#aa00ee' }), match);
  });
});

describe('painting a drawing that already has edits', () => {
  it('anchors old edits once on release, even if the page moved during the stroke', t => {
    const history = createCommandHistory();
    const board = useBoard.getState(), selection = useSelection.getState();
    const tool = useTool.getState(), session = useDrawingPaint.getState();
    t.after(() => {
      useBoard.setState(board, true);
      useSelection.setState(selection, true);
      useTool.setState(tool, true);
      useDrawingPaint.setState(session, true);
    });
    for (const name of ['requestAnimationFrame', 'cancelAnimationFrame']) {
      const prior = Object.getOwnPropertyDescriptor(globalThis, name);
      Object.defineProperty(globalThis, name, { value: () => 1, configurable: true });
      t.after(() => {
        if (prior) Object.defineProperty(globalThis, name, prior);
        else Reflect.deleteProperty(globalThis, name);
      });
    }
    setLayerHistory({ begin() {}, seed: step => history.seed(step) });
    t.after(() => setLayerHistory(null));
    const load = (drawing: ImageElement) => setBoardSnapshot({
      title: 'Catalogue', content: { elements: [drawing] },
    }, { status: 'ready', pending: 0 });
    const { from: _origin, ...unmarked } = mark;
    const older = { ...unmarked, layer: 'plate' };
    const prior = { '000000000001': mark, '000000000002': older };
    const current = () => paintingElement()!;
    load({ ...image, style: 'comic', brushed: prior });
    assert.equal(openPainting(image.id, 'plate'), true);

    const [shape] = shapesToColor(current(), 'plate', 'comic');
    assert.ok(shape);
    assert.equal(recolorShape(current(), shape, '#279b87', []), true);
    assert.ok(current().recolored);
    assert.deepEqual(current().brushed, prior);
    assert.equal(clearDrawingEdits(), true);
    assert.deepEqual(current().brushed, { '000000000001': mark });
    history.undo();
    assert.deepEqual(current().brushed, prior);
    history.undo();
    assert.deepEqual(current().brushed, prior);
    const sample = (x: number) => ({
      board: { x, y: 60 }, screen: { x, y: 60 }, target: image.id, node: null,
      event: { button: 0, buttons: 1, pointerType: 'mouse', timeStamp: 2 * x, tiltX: 0, tiltY: 0 } as PointerEvent,
    });
    const { kit, setKit } = useDrawingPaint.getState();
    setKit({ ...kit, tool: 'line' });
    paintPress(sample(80))?.cancel?.();
    assert.deepEqual(current().brushed, prior);
    const gesture = paintPress(sample(80));
    gesture?.move?.(sample(90));
    const changed = svg.replace('of 18 9 120 100', 'of 22 12 116 97');
    load({ ...current(), src: svgToBase64DataUrl(changed) });
    gesture?.up?.(sample(110));
    const added = current().brushed!;
    assert.equal(Object.keys(added).length, 3);
    assert.deepEqual(added['000000000001'], mark);
    assert.deepEqual(added['000000000002'], { ...older, from: '18,9' });
    assert.deepEqual(Object.values(added).map(line => line.from).sort(), ['18,9', '18,9', '30,18']);
    const later = { '000000000003': { ...older, layer: 'rim' } };
    load({ ...current(), brushed: { ...added, ...later } });
    history.undo();
    assert.deepEqual(current().brushed, { ...prior, '000000000002': added['000000000002'], ...later });
    history.redo();
    assert.deepEqual(current().brushed, { ...added, ...later });
  });
});

describe('intersections under the eraser', () => {
  const path = (layer: string, xy: number[], order?: string): CutPath => ({ layer, xy, order, matrix: IDENTITY_MATRIX, width: 6 });
  it('keeps the stacking order for crossing names and time order for individual pictures', () => {
    const paths: CutPath[] = [
      path('a', [0, 2, 80, 2], 'c'),
      { ...path('b', [30, 20, 30, 70], 'b'), matrix: [1, 0, 0, 1, 0, -21] },
      path('c', [110, 20, 144, 80], 'a'),
      path('d', [144, 20, 110, 80], 'd'),
    ];
    assert.deepEqual(crossingKeys(paths), ['a\nb', 'c\nd']);
    assert.deepEqual(chooseUnderlays(paths, ['b', 'b', 'a\nb', 'd\ne']), { singles: ['c', 'b', 'a', 'd'], groups: ['a\nb', 'c\nd', 'd\ne'] });
  });

  it('finds a shared floor and the largest two-layer intersection first', () => {
    const paths = [
      path('back', [0, 5, 100, 5]),
      path('middle', [50, 0, 50, 90]),
      path('front', [50, 30, 50, 95]),
    ];
    assert.deepEqual(crossingKeys(paths), ['back\nmiddle\nfront', 'middle\nfront', 'back\nmiddle']);
    assert.deepEqual(chooseUnderlays([], ['x', 'x', 'y', 'x\ny']), { singles: ['x', 'y'], groups: ['x\ny'] });
    const first = { ...mark, tool: 'away' as const };
    const second = { ...first, layer: 'plate', points: encodeReplaySamples([[0, 40], [64, 14]]) };
    const under = layerUnders({ ...image, brushed: { a: first, b: second } });
    assert.equal(under.length, 3);
    assert.equal(under[2]?.intersections.length, 2);
    assert.equal(under[2]?.remove.length, 0);
    assert.equal(under[0]?.remove.length, 1);
  });

  it('loads the next visible layer and its crossing in stack order while hovering a cut', () => {
    const scene = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="12 7 100 80">' +
      '<g id="cloth"><rect x="12" y="7" width="100" height="80" fill="#888188"/></g>' +
      '<g id="rim"><rect x="18" y="9" width="85" height="65" fill="#997788"/></g></svg>';
    const src = svgToBase64DataUrl(scene);
    const at = [30, 24] as const;
    assert.deepEqual(underlaysAt({ src }, at), ['rim']);
    const cut = { ...mark, tool: 'away' as const, from: '12,7', points: encodeReplaySamples([[14,24], [52,24]]) };
    const hints = underlaysAt({ src, brushed: { cut } }, at);
    assert.deepEqual(hints, ['cloth', 'cloth\nrim']);
    const saved = { singles: ['rim'], groups: [] };
    const seats = drawingLayerSeats(src);
    assert.deepEqual(withUnderlayHints(saved, seats, [...hints!, 'missing', 'cloth\nmissing']), {
      singles: ['rim', 'cloth'], groups: ['cloth\nrim'],
    });
  });

  it('prioritizes active drawings, protects first allocations, and caps the page and export separately', () => {
    const item = { rank: 1, held: 0, singles: 6, groups: 4 };
    const asks = new Map([['idle', { ...item, rank: 0 }], ['active', { ...item, rank: 2 }], ['held', { ...item, held: 6 }], ['new', item]]);
    const given = screenQuotas(asks);
    assert.deepEqual([given.get('active'), given.get('held'), given.get('new'), given.get('idle')], [
      { singles: 6, groups: 4 }, { singles: 6, groups: 2 }, { singles: 6, groups: 0 }, { singles: 0, groups: 0 },
    ]);
    const focus = new Map(['a', 'b', 'c'].map(id => [id, { ...item, rank: 2 }]));
    assert.equal([...screenQuotas(focus).values()].reduce((n, q) => n + q.singles + q.groups, 0), 30);
    const grant = exportQuota();
    const keys = { singles: ['a', 'b', 'c', 'd', 'e', 'f'], groups: ['a\nb', 'a\nc', 'b\nc', 'd\nf'] };
    assert.deepEqual([1,2,3,4,5].map(() => grant(keys).length), [10,10,10,6,0]);
    const spare = exportQuota();
    for (let i = 0; i < 4; i++) spare({ singles: keys.singles.slice(0, 5), groups: [] });
    assert.deepEqual(spare(keys), keys.singles.slice(0, 4));
  });
});

describe('wet preview boundaries', () => {
  it('checks old samples in their own space after scaling and moving a stroke', () => {
    const cell = { left: 208, top: -45, w: 24, h: 20, bounds: [210, -43, 230, -27], scale: 1 };
    const original = recordingPreview(cell, [5, 3, 15, 15]);
    assert.deepEqual(original, { left: 4, top: 1.5, w: 12, h: 15, scale: 1 });
    assert.equal(wetPreviewFits(original, mark, 'marker', 1), true);
    assert.equal(wetPreviewFits(cell, mark, 'marker', 1), false);
    assert.equal(wetPreviewFits({ ...original, w: 3 }, mark, 'marker', 1), false);
  });

  it('requires the full tip while drawing and permits a short overrun while reading', () => {
    const recording = { points: mark.points, size: 2 };
    const cell = { left: 3, top: 1, w: 14, h: 16, scale: 2 };
    assert.equal(previewScale(cell, recording), 2);
    assert.equal(previewScale({ ...cell, w: 13.9 }, recording), 0);
    const edge = { ...cell, left: 8, top: 6, w: 4, h: 6 };
    assert.equal(wetPreviewFits(edge, recording, 'marker', 2), true);
    assert.equal(wetPreviewFits({ ...edge, w: 3.9 }, recording, 'marker', 2), false);
    assert.equal(wetPreviewFits({ ...edge, w: 3.9 }, recording, 'watercolor', 2), true);
    assert.equal(wetPreviewFits({ ...cell, scale: 2.03 }, recording, 'pencil', 2), false);
    assert.equal(wetPreviewFits({ ...cell, left: -80 }, recording, 'watercolor', 2), false);
    const nearby = { ...recording, points: encodeReplaySamples([[-76, 0]]) };
    assert.equal(wetPreviewFits({ ...cell, left: -80 }, recording, 'watercolor', 2, [recording, nearby]), true);
  });
});
