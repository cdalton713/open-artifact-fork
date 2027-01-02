/** Connects the resting bars (lib/play-bars.ts) to the stores, the pointer and the keyboard. */

import { useEffect, useRef, useState } from 'react';
import { barsMayRest, restBars, type BarsRest } from '../lib/play-bars.ts';
import { useDocument } from '../state/document.ts';
import { useFullScreen } from '../state/full-screen.ts';
import { useView } from '../state/view.ts';
import { useComments } from './comments.ts';
import { useEmbed } from './embed-surface.ts';
import { onScreenPointerMove, popupOpen } from './full-screen.ts';

const TOP = '[data-play-bar="top"]';
const FOOT = '[data-play-bar="foot"]';
const BARS = `${TOP}, ${FOOT}`;

const bars = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(BARS)];

function overBars(x: number, y: number, inPreview: boolean): boolean {
  return bars().some(bar => {
    const { top, bottom, height, left, right } = bar.getBoundingClientRect();
    if (!height) return false;
    const near = x >= left - 8 && x <= right + 8;
    if (bar.matches(TOP)) {
      if (y < 8) return true;
      if (!near || y > bottom + 4) return false;
      if (!bar.closest('[data-bars-resting]')) return true;
      return [...bar.querySelectorAll('button, [role=radio]')].some(control => {
        const r = control.getBoundingClientRect();
        return x >= r.left && x < r.right && y < (inPreview ? r.top + r.height * 0.5 + 2 : r.bottom);
      });
    }
    return y >= window.innerHeight - 8 || (near && y >= top - 4);
  });
}

function letGo(): void {
  const focused = document.activeElement;
  if (document.hasFocus() && focused instanceof HTMLElement && focused.closest(BARS)) focused.blur();
}

/** Whether the bars are out of the way now, and what brings them back by hand. */
export function usePlayBars(): { away: boolean; reach(): void } {
  const [hovers] = useState(() => !matchMedia('(hover: none)').matches);
  const playing = useView((s) => s.mode === 'canvas' && s.screen !== null && s.playing === s.screen.file);
  const fit = useView((s) => s.screen?.fit === true);
  const file = useView((s) => s.screen?.file ?? null);
  const still = useDocument((s) => file !== null && s.canvas.boards[file]?.is_interactive !== true);
  const fullScreen = useFullScreen((s) => s.state !== 'off');
  const embedded = useEmbed((s) => s.surface !== 'full');
  const commenting = useComments((s) => s.on && s.available);
  const rests = barsMayRest({ playing, stillInFit: still && fit, fullScreen, embedded, commenting, hovers });

  const [away, setAway] = useState(false);
  const rest = useRef<BarsRest | null>(null);
  useEffect(() => {
    let x = 0;
    let interactive = false;
    let inPreview = false;
    const machine = restBars({
      overBars: y => !interactive && overBars(x, y, inPreview),
      inUse: () => popupOpen() || bars().some((bar) => bar.matches(':hover, :has(:focus-visible)')),
      letGo,
      changed: setAway,
    });
    rest.current = machine;
    const listening = new AbortController();
    const { signal } = listening;
    const move = (left: number, top: number, busy: boolean, fromFrame = true) => {
      inPreview = fromFrame;
      x = left;
      interactive = busy;
      machine.pointer(top);
    };
    window.addEventListener('pointermove', (event) => move(event.clientX, event.clientY, false, false), { signal, passive: true });
    document.documentElement.addEventListener('pointerleave', () => machine.pointer(null), { signal });
    window.addEventListener('focusin', (event) => {
      if (event.target instanceof Element && event.target.closest(BARS) && event.target.matches(':focus-visible')) machine.reached();
    }, { signal });
    signal.addEventListener('abort', onScreenPointerMove(move));
    return () => {
      listening.abort();
      machine.stop();
      rest.current = null;
    };
  }, []);
  useEffect(() => rest.current?.allow(rests), [rests]);

  return { away: rests && away, reach: () => rest.current?.reached() };
}
