import { WORK_HERE_PARAMS } from '@openartifactsai/protocol';
import { LEGACY_SCHEME } from './legacy.ts';
import { onThisComputer } from './offline.ts';
export type NavigationDecision = { action: 'allow' | 'home' | 'block' } | { action: 'open-tab'; id: string; work?: string } | { action: 'external'; url: string };
/**
 * Which addresses an artifact view may load, and what the app does with a top-level navigation in a view.
 *
 * The allowlist is the daemon's own origin plus exactly the origins `embed.origins` lists (refreshed on every
 * `embed/origins` event), never "all of loopback": another program on this computer may serve loopback too. Remote
 * entries (a type whose page is on another computer) are left out: this app does not show remote pages yet.
 * Adapted from `examples/harness-node/allowlist.mjs`.
 *
 * A top-level navigation in a view (`decide`):
 * - the same artifact's Shell (`/a/<this id>`, a reload or a new place): allowed;
 * - another artifact's Shell (`/a/<other id>` on an allowed origin: "Duplicate", the doc's "Copy as…"): not loaded
 *   here; the app opens that artifact in a tab of its own;
 * - the daemon's home page (`/`): not loaded here; the app goes to its first tab;
 * - anything else on an allowed origin: blocked (a view shows one artifact);
 * - an http(s) address elsewhere: handed to the system browser;
 * - anything else: blocked.
 *
 * The sites a site tab may load are a list of their own (`setServers`: the Link remotes an artifact is published to,
 * and the live address of each enabled site of `GET sites`, `sites.ts`; refreshed with those lists), never part of
 * the local allowlist: a local view (the daemon's partition) never loads a site's page, and a site's page is shown
 * only in a view of the servers' partition (`tabs.ts`). In such a view (`decideServer`):
 * - an address on one of the sites (its pages, its sign-in): allowed; only those origins;
 * - a local artifact's Shell: opens a tab of it; the daemon's home page: the first tab; anything else local: blocked;
 * - any other http(s) address: the system browser; anything else: blocked.
 * Its subframes (`serverSubframeAllowed`): any http(s) address but this computer's own pages (the site's content
 * origin is not listed anywhere, its own CSP decides its frames), and the page's own frames.
 * A local view's subframes (`subframeAllowed`): the page's own frames, the allowed origins, and the video players a
 * slide frames (`VIDEO_PLAYERS`), whose own frames may go anywhere on the web but this computer.
 * Pure: the tests check it without Electron.
 */

/** A test for one origin or a CSP-style pattern (`http://*.frame.localhost:4123`). */
function matcherOf(entry: string) {
  let pattern: URL;
  try {
    pattern = new URL(entry.replace('*.', 'wildcard-placeholder.'));
  } catch {
    return () => false;
  }
  const wildcard = entry.includes('*.');
  const suffix = wildcard ? pattern.hostname.replace(/^wildcard-placeholder/, '') : '';
  return (url: URL) =>
    url.protocol === pattern.protocol &&
    url.port === pattern.port &&
    (wildcard ? url.hostname.endsWith(suffix) && url.hostname.length > suffix.length : url.hostname === pattern.hostname);
}

const parse = (address: string | null | undefined) => {
  try {
    return address ? new URL(address) : null;
  } catch {
    return null;
  }
};

export const httpish = (address: unknown) => /^https?:\/\//i.test(String(address ?? ''));

/** A subframe address with no origin of its own: the page made it. */
export const ownSubframe = (address: string) => address.startsWith('blob:') || address === 'about:srcdoc' || address === 'about:blank';

export class OriginAllowlist {
  daemon: string | null = null;
  origins: string[] = [];
  matchers: ((url: URL) => boolean)[] = [];
  servers: string[] = [];
  listed: string[] = [];
  constructor() {
    this.daemon = null;
    this.origins = [];
    this.matchers = [];
    this.servers = [];
  }

  /** The daemon's own origin (`http://127.0.0.1:<port>`), from its `daemon.json`. */
  setDaemon(url: string | null) {
    this.daemon = url ? new URL(url).origin : null;
    this.rebuild();
  }

  /** From an `embed.origins` answer or an `embed/origins` event: every local entry; remote ones are left out. */
  fromDaemon(result: { origins?: readonly string[]; entries?: { origin?: string; pattern?: string; remote?: boolean }[] }) {
    const entries = Array.isArray(result?.entries) ? result.entries : [];
    this.listed = entries.length
      ? entries
          .filter((entry) => !entry.remote)
          .map((entry) => entry.origin ?? entry.pattern)
          .filter((origin): origin is string => typeof origin === 'string')
      : [...(result?.origins ?? [])];
    this.rebuild();
  }

  /**
   * The sites a site tab may load (the remotes' `host`s and the enabled sites' live addresses): their origins, the only
   * ones a server view loads.
   */
  setServers(hosts: readonly string[]) {
    const origins: string[] = [];
    for (const host of hosts) {
      const url = parse(host);
      if (url && (url.protocol === 'https:' || url.protocol === 'http:')) origins.push(url.origin);
    }
    this.servers = [...new Set(origins)];
  }

  /** The site's origin an address is on (one of `setServers`), or null; this computer's own pages never are. */
  serverOf(address: string | null | undefined) {
    const url = parse(address);
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:') || this.allows(address)) return null;
    return (this.servers ?? []).find((origin) => origin === url.origin) ?? null;
  }

  rebuild() {
    this.origins = [...new Set([...(this.daemon ? [this.daemon] : []), ...(this.listed ?? [])])];
    this.matchers = this.origins.map(matcherOf);
  }

  allows(address: string | null | undefined) {
    const url = parse(address);
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return false;
    return this.matchers.some((matches) => matches(url));
  }
}

/** Whether an address is the daemon's page that makes an artifact a local copy (`workLocalAddress`). */
export const worksLocal = (address: string) => parse(address)?.searchParams.get(WORK_HERE_PARAMS.work) === 'local';

/** The artifact id of a Shell address (`/a/<id>`), or null. */
export function shellArtifactId(address: string) {
  const url = parse(address);
  if (!url) return null;
  const match = /^\/a\/([^/?#]+)/.exec(url.pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/**
 * What to do with a top-level navigation of the view showing artifact `current` (see the module comment):
 * `{ action: 'allow' }`, `{ action: 'open-tab', id }`, `{ action: 'home' }`, `{ action: 'external', url }` or
 * `{ action: 'block' }`.
 */
export function decide(address: string, { allowlist, current }: { allowlist: OriginAllowlist; current: string }): NavigationDecision {
  const url = parse(address);
  if (!url) return { action: 'block' };
  if (allowlist.allows(address)) {
    const id = shellArtifactId(address);
    if (id && id === current) return { action: 'allow' };
    if (id) return { action: 'open-tab', id };
    if (url.pathname === '/' && allowlist.daemon && url.origin === allowlist.daemon) return { action: 'home' };
    return { action: 'block' };
  }
  if (httpish(address)) return { action: 'external', url: url.href };
  return { action: 'block' };
}

/**
 * What to do with a top-level navigation of a view showing a site's page (see the module comment): a site of
 * `setServers` stays; this computer's Shell of an artifact opens (or goes back to) its tab; the daemon's home is the home
 * tab; any other web address goes to the system browser. `work`: the page asks for a local copy, with this key (`''`:
 * none).
 */
export function decideServer(address: string, { allowlist }: { allowlist: OriginAllowlist }): NavigationDecision {
  const url = parse(address);
  if (!url) return { action: 'block' };
  if (allowlist.allows(address)) {
    const id = shellArtifactId(address);
    if (id) return { action: 'open-tab', id, ...(worksLocal(address) ? { work: url.searchParams.get(WORK_HERE_PARAMS.key) ?? '' } : {}) };
    if (url.pathname === '/' && allowlist.daemon && url.origin === allowlist.daemon) return { action: 'home' };
    return { action: 'block' };
  }
  // Only the sites of `setServers`: anything else (another site's sign-in included) goes to the system browser.
  if (allowlist.serverOf(address)) return { action: 'allow' };
  if (httpish(address)) return { action: 'external', url: url.href };
  return { action: 'block' };
}

/** A connected site sign-in started from `/auth/<provider>/start`: its origin, return path, start, browser and chooser URLs. */
export interface SiteSignIn {
  origin: string;
  returnTo: string;
  start: string;
  browser: string;
  choose: string;
}

/**
 * A fresh visit to the connected site's sign-in page lets the browser use an existing session or start a
 * flow with its own cookie. Leave the provider's state behind. The site also checks the return path.
 */
export function siteSignIn(address: string, allowlist: OriginAllowlist, previous?: SiteSignIn | null): SiteSignIn | null {
  const origin = allowlist.serverOf(address);
  if (!origin) return null;
  const url = new URL(address);
  // Plugins can redirect through an intermediate page on the site. A callback or another site ends the chain.
  if (previous && origin === allowlist.serverOf(previous.browser) && !url.pathname.startsWith('/auth/')) return previous;
  if (!/^\/auth\/(?:github|(?:oidc|plugin)(?::|%3[Aa])[a-z0-9][a-z0-9_-]*)\/start$/.test(url.pathname)) return null;
  const start = new URL(url.pathname, origin);
  const browser = new URL('/auth/sign-in', origin);
  const choose = new URL('/auth/sign-in?choose=1', origin);
  const path = url.searchParams.get('return_to');
  let returnTo = '/';
  if (
    path &&
    path.length <= 2048 &&
    path.startsWith('/') &&
    !path.startsWith('//') &&
    !/[\\\u0000-\u001f\u007f]/.test(path) &&
    !new URL(path, origin).pathname.startsWith('//')
  ) {
    returnTo = path;
    start.searchParams.set('return_to', path);
    browser.searchParams.set('return_to', path);
    choose.searchParams.set('return_to', path);
  }
  return { origin, returnTo, start: start.href, browser: browser.href, choose: choose.href };
}

/** The Desktop sign-in handoff address advertised by `GET /api/open-artifacts.auth.me` (same origin, `/auth/desktop` only), or null. */
export function desktopSignInEndpoint(origin: string, body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const raw = (body as { desktopSignInUrl?: unknown }).desktopSignInUrl;
  if (typeof raw !== 'string' || !raw) return null;
  const url = parse(raw);
  const expected = parse(origin);
  if (!url || !expected) return null;
  if (url.origin !== expected.origin || url.pathname !== '/auth/desktop' || url.search || url.hash) return null;
  return url.href;
}

/** Builds the system-browser URL for the Host's Desktop PKCE sign-in handoff (`/auth/desktop`). */
export function buildDesktopAuthUrl(
  endpoint: string,
  params: { redirectUri: string; codeChallenge: string; state: string; returnTo: string },
): string {
  const url = new URL(endpoint);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('state', params.state);
  if (params.returnTo && params.returnTo !== '/') url.searchParams.set('return_to', params.returnTo);
  return url.href;
}

/**
 * Whether a fallback sign-in popup window for `siteOrigin` may load `address` at the top level:
 * http(s) only, never this app's daemon or local frame origins, and never another address on this computer unless
 * `siteOrigin` itself is on this computer (local development/testing) or `address` is one of the connected sites.
 */
export function popupNavigationAllowed(address: string, siteOrigin: string, allowlist: OriginAllowlist): boolean {
  const url = parse(address);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return false;
  if (allowlist.allows(address)) return false;
  if (allowlist.serverOf(address)) return true;
  if (onThisComputer(address) && !onThisComputer(siteOrigin)) return false;
  return true;
}

/**
 * When a fallback sign-in popup has landed back on `siteOrigin` outside `/auth/*` (sign-in finished), returns the
 * same-origin path (`pathname + search + hash`); otherwise null.
 */
export function popupSignInDone(address: string, siteOrigin: string): string | null {
  const url = parse(address);
  const expected = parse(siteOrigin);
  if (!url || !expected || url.origin !== expected.origin) return null;
  if (url.pathname === '/auth' || url.pathname.startsWith('/auth/')) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Whether a subframe of a site's page may load this address: its own frames, or any http(s) address not this computer's pages. */
export function serverSubframeAllowed(address: string, allowlist: OriginAllowlist) {
  return ownSubframe(address) || (httpish(address) && !allowlist.allows(address));
}

/**
 * An http(s) link for the system browser, with the userinfo removed. `null` when it cannot be parsed or is not
 * http(s). `log` is the origin and the path only: a password or a query must not be written down. Loopback is not
 * refused here; a top-level navigation to it stays `external` (`decide`).
 */
export function externalTarget(input: string): { href: string; log: string } | null {
  const url = parse(input);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;
  url.username = '';
  url.password = '';
  return { href: url.href, log: `${url.origin}${url.pathname}` };
}

/** The longest link Grok Bot takes, and the longest message in one (its own limits, in 1.10.0). */
const GROK_BOT_LINK_MAX = 2048;
const GROK_BOT_TEXT_MAX = 1000;
/** What Grok Bot refuses in a link's message: control characters (line breaks too), invisible ones, half a surrogate pair. */
const GROK_BOT_REFUSED = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

/**
 * The link that opens Grok Bot with `text` in the message box of the person's primary Bot, for the person to send:
 * `grokbot://app/v1/prompt?text=…`. `null` for a message Grok Bot would drop without a word.
 */
export function grokBotLink(text: string): string | null {
  if (!text.trim() || text.length > GROK_BOT_TEXT_MAX || GROK_BOT_REFUSED.test(text)) return null;
  const href = `grokbot://app/v1/prompt?text=${encodeURIComponent(text)}`;
  return href.length <= GROK_BOT_LINK_MAX ? href : null;
}

/**
 * The only link that opens another app: one exactly as {@link grokBotLink} writes it (this scheme, host and path, `text`
 * and nothing else). `null` for any other. `log` leaves the message out.
 */
export function appLinkTarget(input: string): { href: string; log: string } | null {
  const text = parse(input)?.searchParams.get('text');
  return text && grokBotLink(text) === input ? { href: input, log: 'grokbot://app/v1/prompt' } : null;
}

/**
 * The video players a page may frame (a slide's hosted video: YouTube, Vimeo, Loom, Google Drive), as the editors
 * write their addresses: https, the provider's own host, its player's path.
 */
const VIDEO_PLAYERS: readonly { host: string; path: string }[] = [
  { host: 'www.youtube-nocookie.com', path: '/embed/' },
  { host: 'www.youtube.com', path: '/embed/' },
  { host: 'player.vimeo.com', path: '/video/' },
  { host: 'www.loom.com', path: '/embed/' },
  { host: 'drive.google.com', path: '/file/d/' },
];

/** Whether an address is a video player's (`VIDEO_PLAYERS`). */
export function videoPlayer(address: string | null | undefined) {
  const url = parse(address);
  if (!url || url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  return VIDEO_PLAYERS.some((player) => url.hostname === player.host && url.pathname.startsWith(player.path));
}

/**
 * Whether a subframe may load this address: the page's own frames, an allowed origin, or a video player. `framers`:
 * the addresses of the frames around it, nearest first; inside a video player the player's own frames are its own
 * business (as a site's page's are), so they may go anywhere on the web but this computer's own pages.
 */
export function subframeAllowed(address: string, allowlist: OriginAllowlist, framers: readonly string[] = []) {
  if (ownSubframe(address) || allowlist.allows(address) || videoPlayer(address)) return true;
  return framers.some(videoPlayer) && httpish(address) && !onThisComputer(address);
}


/** The start of an artifact's link, of the scheme or of the one before the rename (`links.ts` takes the whole link). */
const ARTIFACT_LINK_START = new RegExp(`^(?:open-artifacts|${LEGACY_SCHEME}):\\/\\/artifact\\/([^/?#]+)`);

/** `open-artifacts://artifact/<id>` (or `open-artifact://`, the scheme of before the rename), `/a/<id>` or a bare id → the id. */
export function artifactIdOf(ref: unknown) {
  const text = String(ref ?? '').trim();
  const link = ARTIFACT_LINK_START.exec(text);
  if (link) return decodeURIComponent(link[1]);
  const shell = /\/a\/([^/?#]+)/.exec(text);
  if (/^https?:\/\//.test(text) && shell) return decodeURIComponent(shell[1]);
  return /^[A-Za-z0-9_-]{1,80}$/.test(text) ? text : null;
}
