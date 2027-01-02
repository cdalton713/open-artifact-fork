/** Runs something once no menu, dialog or popover is in the way, asking them to close with Escape. */

/** How many frames to wait for the way to clear. */
const PATIENCE_FRAMES = 40;
/** Frames on which the key is sent again: for what closes one layer at a time, or only now holds focus. */
const REPEAT_ESCAPE_ON: ReadonlySet<number> = new Set([6, 12, 18]);

export interface Uncovering {
  covered(): boolean;
  escape(): void;
  run(): void;
  soon(task: () => void): void;
  nextFrame(task: () => void): number;
  cancelFrame(handle: number): void;
}

/** Returns a way to give up; does nothing more once it has run `run` or been given up. */
export function runOnceUncovered({ covered, escape, run, soon, nextFrame, cancelFrame }: Uncovering): () => void {
  if (!covered()) {
    run();
    return () => undefined;
  }
  let waited = 0;
  let frame = 0;
  let live = true;
  function finish(): void {
    if (!live) return;
    live = false;
    run();
  }
  function look(): void {
    if (!live) return;
    if (!covered()) {
      // What has just closed gives its focus back in a task of its own: run after that, or it takes the focus from `run`.
      soon(finish);
    } else {
      if (REPEAT_ESCAPE_ON.has(waited)) escape();
      waited += 1;
      if (waited < PATIENCE_FRAMES) frame = nextFrame(look);
    }
  }
  escape();
  soon(look);
  return () => {
    live = false;
    cancelFrame(frame);
  };
}
