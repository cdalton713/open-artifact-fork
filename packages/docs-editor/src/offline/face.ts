/** What the page says while its server can't be reached and just after. Pure: what is known and the time go in, a face comes out. */

/**
 * `kept`: can't reach the server, what is typed is kept in this browser; `unkept`: the same, kept nowhere; `reading`:
 * the same, for someone who can't edit; `syncing`: reached again, edits on their way; `synced`: they have arrived.
 */
export type OfflineFace = 'kept' | 'unkept' | 'reading' | 'syncing' | 'synced';

export interface LinkFacts {
  /** The device itself has no network (never so for a server on this device). */
  noNetwork: boolean;
  /** The server can't be reached. */
  down: boolean;
  /** Edits wait to be saved. */
  waits: boolean;
  /** Since when the oldest of them does. */
  waitsSince: number | null;
  /** What waits is in this browser's log. */
  kept: boolean;
  mayEdit: boolean;
  /** Saving is in a trouble of its own, with a banner of its own. */
  trouble: boolean;
}

export interface Link {
  face: OfflineFace | null;
  downSince: number | null;
  /** Since when it can be reached again (`null`: always, or not now). */
  upSince: number | null;
  /** Edits waited since the server was last reached with nothing waiting. */
  edited: boolean;
  /** The words are "Offline" rather than "Can’t connect". */
  noNetwork: boolean;
  noNetworkAt: number | null;
  /** When what was typed while cut off had arrived. */
  syncedAt: number | null;
  /** When edits last waited. */
  waitedAt: number | null;
  /** Edits the page said are kept nowhere are on their way: `synced` once they arrive. */
  owed: boolean;
}

export const LINK_UP: Link = { face: null, downSince: null, upSince: null, edited: false, noNetwork: false, noNetworkAt: null, syncedAt: null, waitedAt: null, owed: false };

/** A break shorter than this says nothing. */
const DOWN_SHOWN_MS = 3_000;
/** A save this slow says that it is on its way, … */
const SLOW_MS = 4_000;
/** … and one this slow that it isn’t getting through. */
const SILENT_MS = 15_000;
/** `synced` waits for this long without an edit, so typing doesn't set the words off each time. */
const QUIET_MS = 1_000;
export const SYNCED_SHOWN_MS = 120_000;
const NO_NETWORK_SAID_MS = 30_000;

/** What other open pages of this browser keep of the doc. */
export interface OtherPages {
  /** The edits that wait there, and since when they do while this page reaches the server. */
  waiting: ReadonlyMap<string, number>;
  /** This page didn't reach the server. */
  cutOff: boolean;
  /** Since when a person who looks at this page misses them. */
  missedSince: number | null;
  /** `unshown`: this page will show them once it reaches the server; `stuck`: it does, and they still don't arrive. */
  says: 'unshown' | 'stuck' | null;
}

export const NO_OTHER_PAGES: OtherPages = { waiting: new Map(), cutOff: false, missedSince: null, says: null };

const UNSHOWN_MS = 4_000;
const STUCK_MS = 45_000;

export function nextOtherPages(was: OtherPages, facts: { edits: readonly string[]; cutOff: boolean; inView: boolean }, now: number): OtherPages {
  const waiting = new Map(facts.edits.map((edit): [string, number] => [edit, was.cutOff || facts.cutOff ? now : (was.waiting.get(edit) ?? now)]));
  const missedSince = facts.cutOff && facts.inView && waiting.size ? (was.missedSince ?? now) : null;
  const unshown = missedSince !== null && now - missedSince >= UNSHOWN_MS;
  return { waiting, cutOff: facts.cutOff, missedSince, says: unshown ? 'unshown' : [...waiting.values()].some(since => now - since >= STUCK_MS) ? 'stuck' : null };
}

/** Whether the face says the server can't be reached. */
export const cutOff = (face: OfflineFace | null): boolean => face === 'kept' || face === 'unkept' || face === 'reading';

export function nextLink(was: Link, facts: LinkFacts, now: number): Link {
  const next: Link = {
    ...was,
    downSince: facts.down ? (was.downSince ?? now) : null,
    upSince: facts.down ? null : was.downSince !== null ? now : was.upSince,
    noNetworkAt: facts.noNetwork ? now : was.noNetworkAt,
    waitedAt: facts.waits ? now : was.waitedAt,
  };
  next.face = facts.trouble ? null : brokenFace(next, facts, now) ?? (facts.mayEdit ? mendedFace(next, facts, now) : null);
  if (facts.trouble || cutOff(next.face)) [next.syncedAt, next.owed] = [null, false];
  const quiet = next.face === null && !facts.down && !facts.waits;
  next.edited = next.face !== 'synced' && !quiet && (was.edited || facts.waits);
  next.noNetwork = facts.noNetwork || (!quiet && next.noNetworkAt !== null && now - next.noNetworkAt < NO_NETWORK_SAID_MS);
  return next;
}

/** How long the oldest waiting edit has gone unanswered by a server that can be reached. */
const silence = (link: Link, facts: LinkFacts, now: number): number =>
  !facts.down && facts.waits && facts.kept && facts.mayEdit && facts.waitsSince !== null ? now - Math.max(facts.waitsSince, link.upSince ?? 0) : 0;

/** The face while the server can't be reached, or `null`. */
function brokenFace(link: Link, facts: LinkFacts, now: number): OfflineFace | null {
  const down = link.downSince !== null && ((facts.noNetwork && !facts.kept) || cutOff(link.face) || now - link.downSince >= DOWN_SHOWN_MS);
  if (!down && silence(link, facts, now) < SILENT_MS) return null;
  if (!facts.mayEdit && (facts.kept || !facts.waits)) return 'reading';
  return facts.kept ? 'kept' : 'unkept';
}

/** The face while the server can be reached; `link.face` is still the face before. */
function mendedFace(link: Link, facts: LinkFacts, now: number): OfflineFace | null {
  const arrived = () => {
    if (link.waitedAt !== null && now - link.waitedAt < QUIET_MS) return 'syncing';
    link.owed = false;
    link.syncedAt ??= now;
    return now - link.syncedAt < SYNCED_SHOWN_MS ? 'synced' : null;
  };
  if (!facts.waits) return link.face === 'syncing' || link.face === 'synced' || link.owed || (link.edited && link.face !== null) ? arrived() : null;
  if (link.face === null || link.face === 'reading') return silence(link, facts, now) >= SLOW_MS ? 'syncing' : null;
  if (!facts.kept) {
    link.owed ||= link.face === 'unkept';
    return null;
  }
  // Edits made after the others arrived say nothing while the server is briefly out of reach.
  return link.face === 'synced' && facts.down ? null : 'syncing';
}
