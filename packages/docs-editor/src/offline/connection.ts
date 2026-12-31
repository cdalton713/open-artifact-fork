/** Whether the page reaches its server, and the face it shows for that (face.ts): watched from the doc's start. */
import { create } from 'zustand';
import { maybeDocClient } from '../app/doc-client.ts';
import { maybeSession } from '../app/session.ts';
import { getDocs, useDocs } from '../app/store.ts';
import { type Link, type LinkFacts, LINK_UP, cutOff, nextLink } from './face.ts';
import type { PillFacts } from './words.ts';

interface Connection {
  link: Link;
  waits: boolean;
  /** What is typed now is kept in this browser. */
  kept: boolean;
  deviceFull: boolean;
}

export const useConnection = create<Connection>(() => ({ link: LINK_UP, waits: false, kept: true, deviceFull: false }));

/** Whether what needs the server can't be done now. */
export const isCutOff = (): boolean => cutOff(useConnection.getState().link.face);
export const useCutOff = (): boolean => useConnection(state => cutOff(state.link.face));

/** How long after the page reached its server again what is read counts as what it missed. */
const JUST_MS = 5_000;
let cutOffAt = 0;

/** Whether the page says it is cut off, or just stopped saying so. */
export const wasCutOff = (): boolean => isCutOff() || Date.now() - cutOffAt < JUST_MS;

/** How often the face is looked at again while there is anything to say. */
const LOOK_MS = 250;

/** The page's server runs on this device: it can be reached with no network at all. */
export const servedHere = (host = typeof location === 'undefined' ? '' : location.hostname): boolean =>
  host === 'localhost' || host.endsWith('.localhost') || /^127(\.\d+){3}$/.test(host) || host === '[::1]';

/** What there is to say about the connection now; null when nothing is. */
export const pillFacts = ({ link: { face, noNetwork, edited }, waits, deviceFull }: Connection, mayComment: boolean): PillFacts | null =>
  face ? { face, noNetwork, waits, edited, mayComment, local: servedHere(), deviceFull } : null;

/** The event stream closed after it had been open. */
let streamDown = false;
let timer: ReturnType<typeof setTimeout> | null = null;

function facts(): LinkFacts {
  const { saving, outdated, writable } = getDocs();
  const syncs = maybeDocClient()?.syncs() ?? [];
  const since = syncs.flatMap(sync => (sync.waitsSince === null ? [] : [sync.waitsSince]));
  const noNetwork = !servedHere() && typeof navigator !== 'undefined' && navigator.onLine === false;
  return {
    noNetwork,
    down: noNetwork || streamDown || syncs.some(sync => sync.unreached),
    waits: syncs.some(sync => sync.hasLocalChanges),
    waitsSince: since.length ? Math.min(...since) : null,
    kept: !writable || syncs.every(sync => sync.canKeep),
    mayEdit: writable,
    trouble: outdated !== null || Object.values(saving).includes('stopped'),
  };
}

function look(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const was = useConnection.getState();
  const now = facts();
  const link = nextLink(was.link, now, Date.now());
  if (cutOff(was.link.face)) cutOffAt = Date.now();
  const deviceFull = !!maybeDocClient()?.syncs().some(sync => sync.deviceFull);
  const same = (Object.keys(link) as Array<keyof Link>).every(key => link[key] === was.link[key]);
  if (!same || was.waits !== now.waits || was.kept !== now.kept || was.deviceFull !== deviceFull) useConnection.setState({ link: same ? was.link : link, waits: now.waits, kept: now.kept, deviceFull });
  if (link.face || now.down || now.waits) timer = setTimeout(look, LOOK_MS);
}

/** Watches the connection until the answer is called. */
export function watchConnection(): () => void {
  let opened = false;
  const forgetRoom = maybeSession()?.room?.onConnection?.(online => {
    opened ||= online;
    streamDown = opened && !online;
    look();
  });
  const forgetDocs = useDocs.subscribe((state, before) => {
    if (state.saving !== before.saving || state.outdated !== before.outdated || state.writable !== before.writable) look();
  });
  window.addEventListener('online', look);
  window.addEventListener('offline', look);
  look();
  return () => {
    forgetRoom?.();
    forgetDocs();
    window.removeEventListener('online', look);
    window.removeEventListener('offline', look);
    if (timer) clearTimeout(timer);
    timer = null;
  };
}
