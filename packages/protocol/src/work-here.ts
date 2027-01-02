/**
 * How the page of a live artifact on its site leads back to a local copy on the computer the person came from.
 *
 * A daemon that sends the person to the site's page (`GET /a/<id>`, for a live artifact) puts its own address and a key
 * on it. The site's Shell keeps both in the browser, takes them off the address, and goes back with them when the
 * person picks a local copy: the daemon's own page there does the switch, by itself with the key, else after a press.
 * The key is good for one artifact and for as long as that daemon runs, and only ever means "a local copy".
 *
 * A page opened by the site's own address, in a browser that came from no daemon yet, has neither. It can offer the
 * address a daemon usually has ({@link USUAL_HERE}); the daemon there asks before it switches.
 */
import { DEFAULT_SETTINGS } from './settings.ts';
import { shellPath } from './shell.ts';

export const WORK_HERE_PARAMS = {
  /**
   * To the site: the daemon's origin, `http://` and a name of this computer. To the daemon: `1`, by an Electron app that
   * follows the way back in its views; any other Electron view is not given the address.
   */
  here: 'open_artifacts_here',
  key: 'open_artifacts_here_key',
  /** To the daemon: `local`, its page that makes the artifact a local copy. */
  work: 'open_artifacts_work',
} as const;

/** The computer a site's page came from: the daemon's origin, and the key for this artifact (`''`: the daemon asks). */
export interface WorkHere {
  origin: string;
  key: string;
}

/** Where a daemon on this computer is, unless its settings name another port or this one was taken. It asks, without a key. */
export const USUAL_HERE: WorkHere = { origin: `http://127.0.0.1:${DEFAULT_SETTINGS.serverPort}`, key: '' };

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The origin of a daemon on this computer: plain `http` on a loopback name, with a port. `null` for anything else. */
export function hereOrigin(value: string | null | undefined): string | null {
  if (!value || value.length > 64) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && url.origin === value && url.port && LOOPBACK.has(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}

/** What the daemon put on a site's address; `null` when there is none, or it names another computer. */
export function workHereOf(search: string): WorkHere | null {
  const params = new URLSearchParams(search);
  const origin = hereOrigin(params.get(WORK_HERE_PARAMS.here));
  if (!origin) return null;
  const key = params.get(WORK_HERE_PARAMS.key) ?? '';
  return { origin, key: /^[\w-]{1,64}$/.test(key) ? key : '' };
}

/** A site's address with the way back on it. */
export function withWorkHere(address: string, { origin, key }: WorkHere): string {
  const url = new URL(address);
  url.searchParams.set(WORK_HERE_PARAMS.here, origin);
  if (key) url.searchParams.set(WORK_HERE_PARAMS.key, key);
  return url.href;
}

/** The daemon's page that makes artifact `id` a local copy, at the place `hash` (a fragment with its `#`, or `''`). */
export function workLocalAddress(id: string, { origin, key }: WorkHere, hash = ''): string {
  const params = new URLSearchParams({ [WORK_HERE_PARAMS.work]: 'local', ...(key ? { [WORK_HERE_PARAMS.key]: key } : {}) });
  return `${origin}${shellPath(id)}?${params}${hash}`;
}

/** An address without any of these parameters; the same string when it has none. */
export function withoutWorkHere(address: string): string {
  const url = new URL(address);
  const names = Object.values(WORK_HERE_PARAMS).filter((name) => url.searchParams.has(name));
  if (!names.length) return address;
  for (const name of names) url.searchParams.delete(name);
  return url.href;
}
