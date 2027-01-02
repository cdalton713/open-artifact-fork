import { LIBRARY_ROUTES, SITES_ROUTES, type SitesView } from '@openartifactsai/protocol';
import { errorInfo } from './errors.ts';
import type { LibraryClient, RemoteRecord } from './library.ts';
import { siteReachable, siteTabOrigins } from './sites.ts';
import type { Log } from './types.ts';
export interface ServersOptions {
  library: Pick<LibraryClient, 'call'>;
  connected: () => boolean;
  /** The page's view changed (display data only). */
  onChange?: (view: ServersView) => void;
  /** The sites a site tab may load, or whether each can be reached, changed (see {@link ServerLists}). */
  onLists?: (lists: ServerLists) => void;
  log: Log;
  pollMs?: number;
}
/**
 * What the main process lets site tabs load and checks them against: `hosts`, the origins of the servers' partition
 * (`allowlist.setServers`); `reachable`, whether each can be reached now, by origin (`tabs.serversChanged`).
 */
export interface ServerLists {
  hosts: string[];
  reachable: Map<string, boolean>;
}
export type ServersView = ReturnType<Servers['view']>;
/**
 * The sites this computer is connected to, as this process reads them from the daemon (with its token, in this
 * process), for the site tabs, and the one switch of the window's page that is the daemon's (`desktop.settings`).
 * The settings are the daemon's (shared by every app on this computer: the command line, the agent apps' plugins);
 * this app keeps no copy of them. Adding, signing in, the default site, automatic sharing and removing are Settings →
 * Sharing's (the library page's own calls of the daemon's `sites.*` routes), not this module's.
 *
 * | What | The daemon's route |
 * | --- | --- |
 * | the Link remotes (name, address, account, reachable): a published artifact's site, followed by its tab | `remotes` |
 * | the sites (`GET sites`, as Settings → Sharing lists them): their live addresses, for "Open site" | `sites` |
 * | "Open agents' artifacts in this app" | `desktop.settings` |
 *
 * The origins a site tab may load ({@link ServerLists}`.hosts`) are the remotes' addresses and the live address of
 * every enabled site (`sites.ts`, `siteTabOrigins`); a site that offers snapshots only is never among them (it opens
 * in the system browser).
 *
 * Changes made elsewhere (Settings → Sharing, the command line, another app) have no event of the daemon's: the lists
 * are read when the page asks (`servers.get(true)`, `sites.changed()`), before "Open site", and every {@link POLL_MS}
 * while connected.
 *
 * The page gets display data only: names, addresses, the account's name, states; never a token.
 */

/** How often the lists are read while connected, ms. */
export const POLL_MS = 3000;
/** A remote's name, as the daemon takes it (`REMOTE_NAME`). */
const SERVER_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/i;

/** One remote of `remotes`, as the page shows it. */
function remoteView(remote: RemoteRecord) {
  const user = remote.user && typeof remote.user === 'object' ? remote.user.name || remote.user.email || remote.user.id || null : null;
  return {
    name: String(remote.name ?? ''),
    host: String(remote.host ?? ''),
    user: typeof user === 'string' ? user : null,
    signedIn: remote.signedIn === true,
    reachable: remote.reachable === true,
    insecure: remote.insecure === true,
  };
}

/** Whether a failed call was refused as a route the daemon does not have (an older daemon, shared with another app). */
const noSuchRoute = (error: unknown) => errorInfo(error).status === 404 || errorInfo(error).code === 'not_found';

/** The origins a site tab may load: the remotes' addresses (`hosts`) and the enabled sites' live addresses. */
export function serverHostsOf(hosts: readonly string[], sites: Pick<SitesView, 'sites'> | null | undefined) {
  return [...new Set([...hosts, ...siteTabOrigins(sites)])];
}

/**
 * Reads `remotes` and `sites` once and answers {@link serverHostsOf} (what the window of an artifact installed as an
 * app lets its site views load); a list that cannot be read is logged and left out.
 */
export async function serverHosts(library: Pick<LibraryClient, 'call'>, log: Log) {
  let hosts: string[] = [];
  let sites: SitesView | null = null;
  try {
    const out = await library.call('remotes');
    hosts = (Array.isArray(out?.remotes) ? out.remotes : []).map((remote) => remote?.host).filter((host): host is string => typeof host === 'string');
  } catch (error) {
    log(`remotes: ${errorInfo(error).message ?? error}`);
  }
  try {
    sites = await library.call(SITES_ROUTES.list);
  } catch (error) {
    if (!noSuchRoute(error)) log(`sites: ${errorInfo(error).message ?? error}`);
  }
  return serverHostsOf(hosts, sites);
}

export class Servers {
  library: ServersOptions['library'];
  connected: ServersOptions['connected'];
  onChange: ServersOptions['onChange'];
  onLists: ServersOptions['onLists'];
  log: Log;
  pollMs: number;
  remotes: ReturnType<typeof remoteView>[] = [];
  /** The last `GET sites` answer, or null (none yet, or an older daemon without the route). Never sent to the page. */
  sites: SitesView | null = null;
  /** The `desktop.settings` the daemon answers (`{ openInDesktop }`), or null when it has none (an older daemon). */
  desktop: { openInDesktop: boolean } | null = null;
  /** Read once since connecting. */
  read = false;
  failure: string | null = null;
  timer: ReturnType<typeof setInterval> | null = null;
  key = '';
  listsKey = '';
  /**
   * `library`: the daemon's Library API (`libraryClient`); `connected()`: whether the kit is connected now;
   * `onChange(view)`; `onLists(lists)`; `log(line)`.
   */
  constructor({ library, connected, onChange, onLists, log, pollMs = POLL_MS }: ServersOptions) {
    this.library = library;
    this.connected = connected;
    this.onChange = onChange;
    this.onLists = onLists;
    this.log = log;
    this.pollMs = pollMs;
  }

  view() {
    return {
      connected: this.connected(),
      read: this.read,
      remotes: this.remotes,
      openInDesktop: this.desktop ? this.desktop.openInDesktop === true : null,
      failure: this.failure,
    };
  }

  /** The origins a site tab may load: the remotes' addresses and the enabled sites' live addresses. */
  hosts() {
    return serverHostsOf(
      this.remotes.map((remote) => remote.host),
      this.sites,
    );
  }

  /**
   * Whether each site can be reached, by origin: a remote as Link last found it; a site's live address that is no
   * remote's as its `state` says (`offline` or not).
   */
  reachable() {
    const entries = new Map<string, boolean>();
    for (const remote of this.remotes) {
      const origin = safeOrigin(remote.host);
      if (origin) entries.set(origin, remote.reachable);
    }
    for (const [origin, reachable] of siteReachable(this.sites)) if (!entries.has(origin)) entries.set(origin, reachable);
    return entries;
  }

  changed() {
    const view = this.view();
    const key = JSON.stringify(view);
    if (key !== this.key) {
      this.key = key;
      this.onChange?.(view);
    }
    const lists = { hosts: this.hosts(), reachable: this.reachable() };
    const listsKey = JSON.stringify([lists.hosts, [...lists.reachable]]);
    if (listsKey !== this.listsKey) {
      this.listsKey = listsKey;
      this.onLists?.(lists);
    }
  }

  /**
   * Reads the sites (`GET sites`) again: `{ ok: true }` once read, else the daemon's words. The last answer is kept when
   * the call fails (none for an older daemon without the route).
   */
  async readSites(): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      this.sites = await this.library.call(SITES_ROUTES.list);
      return { ok: true };
    } catch (error) {
      const message = String(errorInfo(error).message ?? error);
      if (noSuchRoute(error)) this.sites = null;
      else this.log(`sites: ${message}`);
      return { ok: false, error: message };
    }
  }

  /** Reads the lists (and `desktop.settings`) again. */
  async refresh() {
    if (!this.connected()) {
      this.read = false;
      this.changed();
      return this.view();
    }
    try {
      const out = await this.library.call('remotes');
      this.remotes = (Array.isArray(out?.remotes) ? out.remotes : []).map(remoteView).filter((r) => SERVER_NAME.test(r.name));
      this.failure = null;
      this.read = true;
    } catch (error) {
      this.failure = String(errorInfo(error).message ?? error);
    }
    await this.readSites();
    try {
      const desktop = await this.library.call(LIBRARY_ROUTES.desktopSettings);
      this.desktop = { openInDesktop: desktop?.openInDesktop === true };
    } catch (error) {
      // An older daemon (shared with another app) has no such route: the setting is not offered.
      if (noSuchRoute(error)) this.desktop = null;
    }
    this.changed();
    return this.view();
  }

  /** Reads the lists now and every {@link POLL_MS} while connected. */
  start() {
    this.stop();
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.pollMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** "Open agents' artifacts in this app" (`desktop.settings`): the person's switch. */
  async setOpenInDesktop(on: boolean) {
    const out = await this.library.call(LIBRARY_ROUTES.desktopSettings, { body: { openInDesktop: on === true } });
    this.desktop = { openInDesktop: out?.openInDesktop === true };
    this.log(`setting openInDesktop = ${this.desktop.openInDesktop}`);
    this.changed();
    return this.view();
  }
}

function safeOrigin(host: string) {
  try {
    return new URL(host).origin;
  } catch {
    return null;
  }
}
