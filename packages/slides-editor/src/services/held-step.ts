/**
 * One undo step per drag, and per key held down, for the controls that write
 * as they move (sliders, the color picker): put {@link useHeldStep}'s props on
 * an element around them.
 */
import { useEffect, useRef, type FocusEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { DRAG_ENDS, endsDrag } from '@openartifactsai/ui';
import { holdStep } from '../state/deck.ts';

/** The keys a slider moves by. */
const MOVES: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);

/** What {@link useHeldStep} gives the element around the controls. */
export interface HeldStepProps {
  onPointerDownCapture: (event: PointerEvent<HTMLElement>) => void;
  onKeyDownCapture: (event: KeyboardEvent<HTMLElement>) => void;
  onKeyUpCapture: (event: KeyboardEvent<HTMLElement>) => void;
  onBlurCapture: (event: FocusEvent<HTMLElement>) => void;
}

/** Makes each drag or held key inside an element one undo step. `onStart`: one begins; `onEnd`: it is over, with its last write. */
export function useHeldStep(onStart?: () => void, onEnd?: () => void): HeldStepProps {
  /** What ends the step under way, and what it is made by. */
  const current = useRef<{ by: 'pointer' | 'key'; end: () => void } | null>(null);
  const finish = (): void => {
    current.current?.end();
    current.current = null;
  };
  const start = (by: 'pointer' | 'key', stop?: () => void): (() => void) => {
    finish();
    const release = holdStep();
    const mine = {
      by,
      end: () => {
        stop?.();
        onEnd?.();
        release();
      },
    };
    current.current = mine;
    onStart?.();
    return () => {
      if (current.current === mine) finish();
    };
  };
  useEffect(() => finish, []);
  return {
    onPointerDownCapture: (event) => {
      const { pointerId } = event;
      const listeners = new AbortController();
      const end = start('pointer', () => listeners.abort());
      const onEnd = (ended: Event): void => {
        // In the capture phase every element's blur passes here too: only the window's ends a drag.
        if (ended.type === 'blur' && ended.target !== window) return;
        if (!endsDrag({ type: ended.type, ...(ended instanceof window.PointerEvent ? { pointerId: ended.pointerId } : {}) }, pointerId)) return;
        // A slider writes the end of a cancelled drag one task later: that is still this step.
        setTimeout(() => setTimeout(end));
      };
      for (const type of DRAG_ENDS) window.addEventListener(type, onEnd, { capture: true, signal: listeners.signal });
    },
    onKeyDownCapture: (event) => {
      if (!event.repeat && MOVES.has(event.key)) start('key');
    },
    onKeyUpCapture: () => {
      if (current.current?.by === 'key') finish();
    },
    onBlurCapture: () => {
      if (current.current?.by === 'key') finish();
    },
  };
}
