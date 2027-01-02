/** When the pictures of embedded pages are taken: a page runs in full for each, so the ones nobody waits for take turns. */

/** From the first picture asked for to the first one begun, ms: a deck that has just opened has other work. */
export const FIRST_STILL_MS = 1000;
/** Between one begun and the next, ms. */
export const NEXT_STILL_MS = 300;
export const STILLS_AT_ONCE = 8;
/** At once while the person is doing something. */
export const STILLS_WHILE_WORKING = 2;
/** At once of those something waits for: an export, a print, a show. */
export const AWAITED_AT_ONCE = 4;

export interface StillPace {
  now(): number;
  later(run: () => void, ms: number): () => void;
  /** None is begun meanwhile, but for those waited for. */
  held(): boolean;
  /** The person has just done something. */
  working(): boolean;
}

export interface StillTurn {
  /** Something waits for it now. */
  hurry(): void;
  /** Nothing waits for it any more. It goes on. */
  relax(): void;
  /** Gives up the turn. False when it has begun, or something waits for it. */
  leave(): boolean;
}

export interface StillQueue {
  join(take: () => Promise<void>, awaited: boolean): StillTurn;
}

interface Waiting {
  take: () => Promise<void>;
  awaited: boolean;
}

export function createStillQueue(pace: StillPace): StillQueue {
  const waiting = new Set<Waiting>();
  const begun = new Set<Waiting>();
  const underWay = (awaited: boolean): number => [...begun].filter((turn) => turn.awaited === awaited).length;

  const begin = (turn: Waiting): void => {
    waiting.delete(turn);
    begun.add(turn);
    const over = (): void => {
      begun.delete(turn);
      look();
    };
    void turn.take().then(over, over);
  };

  /** When the next one nothing waits for may begin; null before the first has come. */
  let opensAt: number | null = null;
  let stopLooking = (): void => undefined;
  const look = (): void => {
    stopLooking();
    for (const turn of [...waiting]) if (turn.awaited && underWay(true) < AWAITED_AT_ONCE) begin(turn);
    const next = [...waiting].find((turn) => !turn.awaited);
    if (!next) return;
    opensAt ??= pace.now() + FIRST_STILL_MS;
    if (pace.now() >= opensAt && !pace.held() && underWay(false) < (pace.working() ? STILLS_WHILE_WORKING : STILLS_AT_ONCE)) {
      opensAt = pace.now() + NEXT_STILL_MS;
      begin(next);
    }
    stopLooking = pace.later(look, Math.max(opensAt - pace.now(), 0) || NEXT_STILL_MS);
  };

  return {
    join(take, awaited) {
      const turn: Waiting = { take, awaited };
      waiting.add(turn);
      look();
      return {
        hurry() {
          if (turn.awaited || !waiting.has(turn)) return;
          turn.awaited = true;
          look();
        },
        relax() {
          turn.awaited = false;
          look();
        },
        leave: () => !turn.awaited && waiting.delete(turn),
      };
    },
  };
}
