/**
 * The steps of a drag, taken again while the pointer rests: the view can
 * move under it (a wheel, a pinch, the edge of the view), and the keys held
 * or the board can change what the last step made.
 */

import type { ResizeKeys } from '@openartifactsai/whiteboard-core';
import { screenToBoard, type Point } from '../lib/camera.ts';
import { useCamera } from '../state/camera.ts';
import type { PointerSample } from '../tools/gesture.ts';

/** The keys held during a pointer or keyboard event. */
export function heldKeys(event: Pick<MouseEvent | KeyboardEvent, 'shiftKey' | 'altKey' | 'metaKey' | 'ctrlKey'>): ResizeKeys {
  return { shift: event.shiftKey, alt: event.altKey, command: event.metaKey || event.ctrlKey };
}

/** Where a drag is at a step. */
export interface DragStep {
  at: Point;
  keys: ResizeKeys;
  pointerType: string;
}

export interface DragSteps {
  /** Takes the step the pointer moved to. */
  move(sample: PointerSample): void;
  /** Takes the last step again, with other `keys` held when given; nothing before the first move. */
  again(keys?: ResizeKeys): void;
  /** Stops following the view. */
  stop(): void;
}

function sameStep(a: DragStep, b: DragStep): boolean {
  return a.at.x === b.at.x && a.at.y === b.at.y && a.keys.shift === b.keys.shift && a.keys.alt === b.keys.alt && a.keys.command === b.keys.command;
}

/** Runs `take` for each step of a drag, and again when the view moves under a resting pointer. */
export function dragSteps(take: (step: DragStep) => void): DragSteps {
  let last: { screen: Point; step: DragStep } | undefined;
  const again = (keys?: ResizeKeys): void => {
    if (last === undefined) return;
    last.step = { ...last.step, at: screenToBoard(useCamera.getState().camera, last.screen), ...(keys !== undefined ? { keys } : {}) };
    take(last.step);
  };
  const stop = useCamera.subscribe((state, previous) => {
    if (state.camera !== previous.camera) again();
  });
  return {
    move({ screen, board, event }) {
      const step = { at: board, keys: heldKeys(event), pointerType: event.pointerType };
      // Scrolling at the view's edge moves the view, then sends the pointer again.
      const same = last !== undefined && sameStep(last.step, step);
      last = { screen, step };
      if (!same) take(step);
    },
    again,
    stop,
  };
}
