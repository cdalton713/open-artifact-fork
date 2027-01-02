/**
 * How a start from the home page's form went, left for the artifact's own page to say: the home page goes there at
 * once, and a toast on it would go away with it. Kept in the tab's `sessionStorage` for that one opening. No DOM here
 * beyond the storage passed in, so the tests run it in Node.
 */
export interface StartNote {
  message: string;
  /** Something did not work: nobody has the artifact, or a file is missing. */
  failed: boolean;
  /** Its words went into the conversation beside the page, whose agent takes it over; `message` may then be ''. */
  here?: boolean;
}

const KEY = 'open-artifacts.start-note';
/** A note older than this is not about the opening it is found at. */
const NOTE_MS = 60_000;

type Tab = Pick<Window, 'sessionStorage'>;

/** Leaves `note` for the page of `artifact`; null: nothing to say, and nothing left from an earlier start. */
export function leaveStartNote(tab: Tab, artifact: string, note: StartNote | null, now = Date.now()): void {
  try {
    if (note) tab.sessionStorage.setItem(KEY, JSON.stringify({ artifact, ...note, time: now }));
    else tab.sessionStorage.removeItem(KEY);
  } catch {
    // The browser may not allow storage: the artifact's page still shows its request and how to hand it over.
  }
}

/** Takes the note left for `artifact`, once. */
export function takeStartNote(tab: Tab, artifact: string, now = Date.now()): StartNote | null {
  try {
    const raw = tab.sessionStorage.getItem(KEY);
    if (!raw) return null;
    tab.sessionStorage.removeItem(KEY);
    const kept = JSON.parse(raw) as Partial<StartNote & { artifact: string; time: number }>;
    const age = now - Number(kept.time);
    if (kept.artifact !== artifact || typeof kept.message !== 'string' || !(kept.message || kept.here) || !(age >= 0 && age < NOTE_MS)) return null;
    return { message: kept.message, failed: kept.failed === true, ...(kept.here === true ? { here: true } : {}) };
  } catch {
    return null;
  }
}
