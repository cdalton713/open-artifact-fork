/**
 * Dragging a leg of an arrow that is shown going round what is in its way.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { arrowGeometry, detouredArrow, layoutBoxResolver, type ArrowElement, type Board, type BoardElement, type ShapeElement } from '@openartifactsai/whiteboard-core';
import { arrowLegGesture } from '../src/selection/transform.ts';
import { setBoardSnapshot, useBoard } from '../src/state/board.ts';
import type { PointerSample } from '../src/tools/gesture.ts';

function shape(id: string, x: number, y: number, extra: Partial<ShapeElement> = {}): ShapeElement {
  return { type: 'shape', id, kind: 'rect', color: 'white', text: '', x, y, w: 100, h: 60, ...extra };
}

function sample(x: number, y: number): PointerSample {
  return { event: { pointerType: 'mouse', button: 0, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false } as PointerEvent, screen: { x, y }, board: { x, y }, target: null, node: null };
}

describe('dragging a leg of a detoured arrow', () => {
  it('leaves the stored arrow as it was when the drag is cancelled', () => {
    const through: ArrowElement = { type: 'arrow', id: 'a', from: 'l', to: 'r', head: 'end', dash: false, color: 'ink' };
    const elements: BoardElement[] = [shape('l', 0, 0), shape('r', 600, 0), shape('w', 250, -40, { w: 160, h: 140 }), through];
    const board: Board = { title: 'Board', content: { elements } };
    setBoardSnapshot(board, { status: 'ready', pending: 0 });
    const byId = useBoard.getState().byId;
    const route = arrowGeometry(detouredArrow(through, byId), byId, layoutBoxResolver())?.elbow ?? [];
    assert.ok(route.length > 2, 'the arrow is shown going round the wall');
    // The longest leg: the one that runs across, above or below the wall.
    let leg = 0;
    for (let at = 1; at < route.length - 1; at += 1) {
      const span = (i: number): number => Math.hypot(route[i + 1]![0] - route[i]![0], route[i + 1]![1] - route[i]![1]);
      if (span(at) > span(leg)) leg = at;
    }
    const [x0, y0] = route[leg]!;
    const [x1, y1] = route[leg + 1]!;
    const grab = sample((x0 + x1) / 2, (y0 + y1) / 2);
    const gesture = arrowLegGesture(grab, 'a', leg, route);
    assert.ok(gesture, 'the leg can be dragged');
    const across = y0 === y1 ? { x: grab.board.x, y: grab.board.y - 60 } : { x: grab.board.x - 60, y: grab.board.y };
    gesture.move?.(sample(across.x, across.y));
    const dragged = useBoard.getState().byId.get('a');
    assert.ok(dragged?.type === 'arrow' && dragged.bends !== undefined, 'the drag bends the arrow');
    gesture.cancel?.();
    assert.deepEqual(useBoard.getState().byId.get('a'), through, 'cancelling puts the stored arrow back, with no sides or bends');
  });
});
