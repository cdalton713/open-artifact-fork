import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { boardDetours, detouredArrow, labelSpots, movedLabelEditBox } from '../src/arrows/detours.ts';
import { measureLabelWords, placeArrowLabel } from '../src/arrows/labels.ts';
import { arrowHeads, createElementId, type ArrowElement, type BoardElement, type ShapeElement } from '../src/schema.ts';
import { measuredArrowGeometry } from '../src/geometry.ts';
import { elementsToCopy } from '../src/selection.ts';
import { segmentIntersectsBox } from '../src/hit-test.ts';

const card = (id: string, x: number, y: number, w = 160, h = 100): ShapeElement => ({ type: 'shape', id, kind: 'rect', color: 'white', text: '', x, y, w, h });
const arrow = (fields: Partial<ArrowElement> = {}): ArrowElement => ({ type: 'arrow', id: 'a1', from: 'left', to: 'right', head: 'end', dash: false, color: 'ink', ...fields });
const index = (elements: BoardElement[]) => new Map(elements.map((element) => [element.id, element]));
const crossesBox = (points: readonly (readonly [number, number])[], box: { x: number; y: number; w: number; h: number }) =>
  points.slice(1).some((point, i) => segmentIntersectsBox(points[i]![0], points[i]![1], point[0], point[1], box));

describe('arrows around what is in their way', () => {
  const left = card('left', 0, 0);
  const right = card('right', 700, 0);
  const middle = card('middle', 300, -20, 160, 140);

  it('draws an agent arrow around a card between its ends, without writing anything', () => {
    const board = index([left, right, middle, arrow()]);
    const line = measuredArrowGeometry(board.get('a1') as ArrowElement, board);
    assert.ok(line?.elbow !== undefined, 'the line turns');
    assert.ok(!crossesBox(line.elbow, middle), 'and keeps off the card');
    const shown = detouredArrow(board.get('a1') as ArrowElement, board);
    assert.ok(shown.bends !== undefined, 'the arrow as shown has the bends of its way round');
    assert.equal((board.get('a1') as ArrowElement).bends, undefined, 'the stored arrow is unchanged');
  });

  it('leaves alone arrows drawn on the page, bowed, bent or locked, and boards with nothing in the way', () => {
    const drawn = arrow({ id: createElementId() });
    const onPage = index([left, right, middle, drawn]);
    assert.equal(measuredArrowGeometry(drawn, onPage)?.elbow?.length, 2, 'a line drawn on the page stays straight');
    for (const fields of [{ bow: 20 }, { bends: ['v', 0] as const }, { locked: true }] satisfies Partial<ArrowElement>[]) {
      const kept = arrow(fields);
      const board = index([left, right, middle, kept]);
      assert.equal(detouredArrow(kept, board), kept, `kept: ${JSON.stringify(fields)}`);
    }
    const clear = index([left, right, arrow()]);
    assert.equal(boardDetours(clear).board, clear);
  });

  it('copies an arrow the way it is shown', () => {
    const elements = [left, right, middle, arrow()];
    const copied = elementsToCopy(elements, new Set(['left', 'right']));
    const copiedArrow = copied.find((element) => element.type === 'arrow') as ArrowElement;
    assert.ok(copiedArrow.bends !== undefined);
  });

  it('moves a label off a small badge on its line, to a clear spot along it', () => {
    const badge = card('badge', 330, 30, 40, 40);
    const labelled = arrow({ label: 'Sends the weekly report' });
    const board = index([left, right, badge, labelled]);
    const line = measuredArrowGeometry(labelled, board)!;
    assert.ok(line.labelAt !== undefined, 'the label was moved');
    const placed = placeArrowLabel(line, arrowHeads(labelled), measureLabelWords('Sends the weekly report'));
    const clear = placed.x >= badge.x + badge.w || placed.x + placed.w <= badge.x || placed.y >= badge.y + badge.h || placed.y + placed.h <= badge.y;
    assert.ok(clear, `the label clears the badge: ${JSON.stringify(placed)}`);
  });

  it('offers label spots on the line in the middle first, then beside it', () => {
    const spots = labelSpots([[[0, 0], [400, 0]]], { x: 0, y: 0, w: 80, h: 22, onLine: true });
    assert.deepEqual(spots[0], { x: 160, y: -11, w: 80, h: 22, onLine: true });
    assert.equal(spots[1]!.onLine, false);
    assert.ok(spots[1]!.y > 0 && spots[2]!.y < -11);
  });

  it('grows a moved label being typed from the side nearest its line', () => {
    const line = { x1: 0, y1: 0, x2: 0, y2: 200, elbow: [[0, 0], [0, 200]] as [number, number][] };
    const beside = movedLabelEditBox({ x: 4, y: 90, w: 60, h: 20, onLine: false }, line, 100);
    assert.equal(beside.x, 4, 'kept against the line on its left');
    const onLine = movedLabelEditBox({ x: -30, y: 90, w: 60, h: 20, onLine: true }, line, 100);
    assert.equal(onLine.x, -50, 'centered on the line');
  });
});
