/** A page that only shows files, left open until its session ran out: when to ask for the session again. */

export interface ReopenPolicy {
  /** Refused reads in a row that nobody is waiting on before the session is asked about. */
  refusals: number;
  /** The least time between two asks, ms, by itself and after the person acted. */
  gapMs: number;
  askedGapMs: number;
}

export const REOPEN_POLICY: ReopenPolicy = { refusals: 8, gapMs: 120_000, askedGapMs: 30_000 };

/** Kept for the tab, so that a page that opens again to the same refusal does not go on opening. */
const LAST_ASKED = 'open-artifacts:refused-reads-asked';

export interface RefusedReadsOptions {
  /** The tab's storage; reading it may throw. */
  storage(): Pick<Storage, 'getItem' | 'setItem'>;
  now(): number;
  policy?: ReopenPolicy;
}

export interface RefusedReads {
  /** A read was refused. `acted`: the person just did something, such as pressing Try again. True: ask for the session. */
  refused(acted: boolean): boolean;
  /** A read went through. */
  answered(): void;
}

export function createRefusedReads({ storage, now, policy = REOPEN_POLICY }: RefusedReadsOptions): RefusedReads {
  let count = 0;
  return {
    refused(acted) {
      count++;
      if (!acted && count < policy.refusals) return false;
      try {
        const tab = storage();
        const sinceLast = now() - Number(tab.getItem(LAST_ASKED) ?? Number.NaN);
        if (sinceLast >= 0 && sinceLast < (acted ? policy.askedGapMs : policy.gapMs)) return false;
        tab.setItem(LAST_ASKED, String(now()));
      } catch {
        // Nothing would stop it from opening over and over by itself.
        if (!acted) return false;
      }
      count = 0;
      return true;
    },
    answered() {
      count = 0;
    },
  };
}
