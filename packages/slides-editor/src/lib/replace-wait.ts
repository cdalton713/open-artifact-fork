/**
 * "Paste to replace" with nothing copied here: the next paste, whatever the
 * system clipboard holds, goes in place of the selection.
 */

/** What a wait belongs to. Another slide, selection or mode is no longer what the person asked for. */
export interface WaitScene {
  slideId: string | null;
  selected: string;
  typing: boolean;
  presenting: boolean;
  gridOpen: boolean;
}

export function waitScene({ slideId, selected, typing, presenting, gridOpen }: WaitScene): string {
  return `${slideId ?? ''},${selected},${typing},${presenting},${gridOpen}`;
}

export interface PasteWait {
  /** Starts waiting, over again when already waiting. */
  start: () => void;
  /** Ends the wait. True when there was one. */
  take: () => boolean;
}

/** `show` puts up the notice and returns how to take it down. It calls `lapsed` when the wait is over without a paste. */
export function pasteWait(show: (lapsed: () => void) => () => void): PasteWait {
  let takeDown: (() => void) | null = null;
  const take = (): boolean => {
    const current = takeDown;
    takeDown = null;
    current?.();
    return current !== null;
  };
  return {
    take,
    start: () => {
      take();
      const mine = show(() => {
        if (takeDown === mine) take();
      });
      takeDown = mine;
    },
  };
}
