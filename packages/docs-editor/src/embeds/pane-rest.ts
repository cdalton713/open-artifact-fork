/** Scrolls of the text no further apart than this are one movement, ms. */
const ONE_MOVE_MS = 120;

export interface PaneRest {
  /** Runs once the pane rests, or now when it does; a later call takes the place of one still waiting. */
  whenAtRest(run: () => void): void;
  stop(): void;
}

/** Whether the pane the text scrolls in is on its way somewhere. */
export function watchPaneRest(pane: EventTarget): PaneRest {
  let moved = -Infinity;
  let waiting = 0;
  const onScroll = (): void => { moved = performance.now(); };
  pane.addEventListener('scroll', onScroll, { passive: true });
  const whenAtRest = (run: () => void): void => {
    clearTimeout(waiting);
    const still = performance.now() - moved;
    if (still >= ONE_MOVE_MS) run();
    else waiting = window.setTimeout(() => whenAtRest(run), ONE_MOVE_MS - still);
  };
  return {
    whenAtRest,
    stop() {
      clearTimeout(waiting);
      pane.removeEventListener('scroll', onScroll);
    },
  };
}
