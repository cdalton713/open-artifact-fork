/**
 * What each find key does where it is pressed, and opening the find bar over
 * a menu or panel: that closes first, and the bar opens once it is out of
 * the way. Without the page, so it is unit-tested.
 */

/** A find key as it was pressed, and what the page was doing. */
export interface FindKeyMoment {
  /** The key: ⌘F, the replace key, or a step to the next (1) or previous (-1) match. */
  key: 'find' | 'replace' | 1 | -1;
  /** An input method is composing. */
  composing: boolean;
  /** Another artifact shows this board inside itself: the find keys are for that page. */
  embedded: boolean;
  editable: boolean;
  /** ⌘G would group the selected items. */
  groups: boolean;
  /** The find bar is open. */
  open: boolean;
  /** A dialog or full screen has the page, or the board is not shown yet. */
  taken: boolean;
}

/**
 * What a find key does: `'leave'` it to the browser and the board, `'hold'`
 * it (nothing happens, the browser's own find stays shut too), open the bar
 * to `'find'` or `'replace'`, or `'step'` through the matches.
 */
export type FindKeyAnswer = 'leave' | 'hold' | 'find' | 'replace' | 'step';

export function answerFindKey(moment: FindKeyMoment): FindKeyAnswer {
  const { key, taken } = moment;
  if (moment.embedded) return 'leave';
  if (key === 'replace') {
    if (moment.composing || !moment.editable) return 'leave';
    return taken ? 'hold' : 'replace';
  }
  if (moment.composing) return 'hold';
  if (key !== 'find' && moment.groups) return 'leave';
  if (taken) return 'hold';
  return key !== 'find' && moment.open ? 'step' : 'find';
}

/** The page as opening the bar needs it. */
export interface FindBarPage {
  /** A dialog or full screen has the page. */
  taken(): boolean;
  /** A menu or panel is open, or still on its way out. */
  covered(): boolean;
  /** Asks the menu or panel in front to close. */
  uncover(): void;
  /** The board does not take the focus now. */
  inert(): boolean;
  /** Opens the bar; whether its field has the focus. */
  show(): boolean;
}

/** When the next look at the page comes: right after what is running, and in the next frame. */
export interface FindOpenClock {
  soon(run: () => void): void;
  frame(run: () => void): void;
}

/** How many times the page is looked at before an opening is given up. */
const MAX_LOOKS = 40;
/** The looks (counted from 0) at which what is still open is asked to close again: a menu in a menu, a panel that kept the first Escape. */
const ASKS_AGAIN: ReadonlySet<number> = new Set([6, 12, 18]);

/** Opens the bar, one opening at a time. */
export interface FindOpener {
  /** Opens the bar now, or once what covers the page is gone. False when the bar could not take the focus. */
  open(page: FindBarPage): boolean;
  /** Gives up an opening still waiting. */
  cancel(): void;
}

export function createFindOpener(clock: FindOpenClock): FindOpener {
  let latest = 0;
  return {
    open(page) {
      latest += 1;
      const mine = latest;
      if (page.taken()) return true;
      if (!page.covered()) return page.inert() || page.show();
      let looks = 0;
      const look = (): void => {
        if (mine !== latest || page.taken()) return;
        const covered = page.covered();
        if (covered && ASKS_AGAIN.has(looks)) page.uncover();
        if (!covered && !page.inert() && page.show()) return;
        looks += 1;
        if (looks < MAX_LOOKS) clock.frame(look);
      };
      page.uncover();
      clock.soon(look);
      return true;
    },
    cancel() {
      latest += 1;
    },
  };
}
