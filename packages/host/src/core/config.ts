/**
 * The host's configuration from environment variables.
 *
 * `parseConfig` reads a plain record (Node passes `process.env`, Workers pass
 * `env`) and throws a {@link ConfigError} naming the variable at fault.
 *
 * | Variable | Default |
 * |---|---|
 * | `OA_APP_ORIGIN` | `http://localhost:4900` |
 * | `OA_CONTENT_ORIGIN` | `http://{id}.content.localhost:4900` |
 * | `OA_SIGNING_KEYS` | required: comma-separated, each at least 32 characters; the first signs |
 * | `OA_AUTH` | `[{"kind":"owner-key"}]` (JSON array of `AuthConfig`; `[]`: no built-in sign-in, plugins only) |
 * | `OA_ACCOUNT_LINKING` | `email` (`email`, `off`): link only when both the identity and an active account verified the address |
 * | `OA_OWNERS` | none (comma-separated emails) |
 * | `OA_SIGNUP` | `invite` (`owners-only`, `invite`, `domain:<name>`, `open`) |
 * | `OA_LINK_MAX_ROLE` | `editor` |
 * | `OA_PUBLIC_ACCESS` | `true` |
 * | `OA_SITE_NAME` | the app origin's host: the name a client shows for the site (at most 80 characters), also its pages' titles |
 * | `OA_SITE_ICON` | none: an https address of a picture for it, also its pages' icon and `/favicon.ico` |
 * | `OA_OWNER_KEY` | none: the owner-key sign-in secret, at least 24 characters (without it the host generates one) |
 * | `OA_OWNER_NAME` | none: the name the owner-key user starts with (`Owner`) |
 * | `OA_ALLOW_HTTP` | `false`: `true` allows plain http for any host name, not only this computer and a private network |
 * | `OA_CONTENT_SAME_SITE` | `false`: `true` lets the content origin be on the app origin's registrable domain (one domain for both) |
 * | `OA_SAME_SITE_PAGES` | `false`: `true` runs page artifacts with `OA_CONTENT_SAME_SITE` too (without it they always run) |
 * | `OA_FRAME_ANCESTORS` | empty: comma-separated portal origins allowed to frame individual artifacts |
 * | `OA_TYPES_PUBLISH` | `admins` (`off`, `admins`, `members`): who may publish artifact types to the site; always `off` with `OA_CONTENT_SAME_SITE` |
 * | `OA_GUESTS` | `true`: `false` lets a share link in only for people signed in (no guests by name; existing guests get nothing) |
 * | `OA_GROUP_FOLDERS` | JSON map of sign-in groups to suggested default folders. A person must save their own choice. |
 * | `OA_SHARE_PEOPLE` | `email,domain,group`: the kinds of people an artifact may be shared with by name (empty or `none`: nobody by name; existing shares of a kind that is off give nothing) |
 *
 * For tests only: `OA_TEST_PAGE_TTL_SECONDS`, a shorter life (1 s up to the default 12 h) for a page's address.
 *
 * The content origin is on another site than the app origin (another registrable domain) unless
 * `OA_CONTENT_SAME_SITE` is on. That mode is weaker, and how is written down in `docs/hosting.md` ("One domain for
 * both"): browsers send the app's `SameSite=Lax` cookies on requests an artifact page makes, and a page may set cookies
 * for the shared parent domain. Even then the hosts stay apart: the app's host is never a content host, nor under one.
 * Page artifacts are off in that mode until whoever runs the site turns them on with `OA_SAME_SITE_PAGES`
 * ({@link runsPages}); published types stay off ({@link runsPublishedTypes}).
 *
 * Plain http is accepted for `OA_APP_ORIGIN` and `OA_CONTENT_ORIGIN` on this computer and on a private network, judged
 * by the name as written (`isPrivateNetworkHostName`: private addresses, `.local`, `.lan`, `.home.arpa`, `.internal`,
 * one-word names, nip.io/sslip.io names that spell a private address); anything else needs https or `OA_ALLOW_HTTP`.
 * Over http the session cookie drops its `__Host-` prefix and `Secure` flag, which browsers only keep over https.
 */

import { FOLDER_ID, isHttpsOrigin, isPrivateNetworkHostName, PRIVATE_NETWORK_HTTP_RULE, TYPES_PUBLISH_POLICIES, type TypesPublishPolicy } from '@openartifactsai/protocol';
import { PAGE_TOKEN_TTL_SECONDS } from './page-token.ts';
import type { AccountLinking, AuthConfig, HostConfig, SharePeopleKind, ShareRole, SignupPolicy, SiteMediaSetting, SiteSampleSetting } from './types.ts';
import { OIDC_PROVIDER_ID, parseGroupSubject } from './auth/groups.ts';
import { MAX_LABEL_SUFFIX } from './page-host.ts';

export const DEFAULT_APP_ORIGIN = 'http://localhost:4900';
export const DEFAULT_CONTENT_ORIGIN = 'http://{id}.content.localhost:4900';
/** The shortest signing key accepted. */
export const MIN_SIGNING_KEY_LENGTH = 32;
/** The shortest owner key accepted (`OA_OWNER_KEY`). */
export const MIN_OWNER_KEY_LENGTH = 24;

/** A configuration mistake; `variable` is the environment variable at fault. */
export class ConfigError extends Error {
  readonly variable: string;
  constructor(variable: string, message: string) {
    super(`${variable}: ${message}`);
    this.name = 'ConfigError';
    this.variable = variable;
  }
}

/** The host configuration from environment variables. */
export function parseConfig(env: Record<string, string | undefined>): HostConfig {
  const value = (name: string): string | undefined => {
    const v = env[name]?.trim();
    return v ? v : undefined;
  };

  const allowHttp = parseBoolean('OA_ALLOW_HTTP', value('OA_ALLOW_HTTP') ?? 'false');
  const appOrigin = parseOrigin('OA_APP_ORIGIN', value('OA_APP_ORIGIN') ?? DEFAULT_APP_ORIGIN, allowHttp);
  const contentOrigin = parseContentOrigin(value('OA_CONTENT_ORIGIN') ?? DEFAULT_CONTENT_ORIGIN, allowHttp);
  const contentSameSite = parseBoolean('OA_CONTENT_SAME_SITE', value('OA_CONTENT_SAME_SITE') ?? 'false');
  const sameSitePages = parseBoolean('OA_SAME_SITE_PAGES', value('OA_SAME_SITE_PAGES') ?? 'false');
  const hostProblem = contentHostProblem(appOrigin, contentOrigin);
  if (hostProblem) throw new ConfigError('OA_CONTENT_ORIGIN', hostProblem);
  if (!contentSameSite && siteOf(new URL(appOrigin)) === siteOf(new URL(contentOrigin.replace('{id}', 'art-0000000000')))) {
    throw new ConfigError(
      'OA_CONTENT_ORIGIN',
      `must be a different site from OA_APP_ORIGIN (${appOrigin}), so that artifact pages cannot reach the session cookie: use another registrable domain. ` +
        `With only one domain, OA_CONTENT_SAME_SITE=true allows it, at a cost: read "One domain for both" in docs/hosting.md first.`,
    );
  }

  const keysText = value('OA_SIGNING_KEYS');
  if (!keysText) throw new ConfigError('OA_SIGNING_KEYS', `is required: one or more random secrets of at least ${MIN_SIGNING_KEY_LENGTH} characters, comma-separated (the first signs).`);
  const signingKeys = keysText.split(',').map((key) => key.trim()).filter(Boolean);
  if (signingKeys.length === 0) throw new ConfigError('OA_SIGNING_KEYS', 'lists no key.');
  if (signingKeys.some((key) => key.length < MIN_SIGNING_KEY_LENGTH)) throw new ConfigError('OA_SIGNING_KEYS', `every key must be at least ${MIN_SIGNING_KEY_LENGTH} characters.`);

  const auth = parseAuth(value('OA_AUTH'));
  const accountLinking = parseAccountLinking(value('OA_ACCOUNT_LINKING'));
  const owners = (value('OA_OWNERS') ?? '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean);
  for (const email of owners) if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new ConfigError('OA_OWNERS', `"${email}" is not an email address.`);

  const signup = parseSignup(value('OA_SIGNUP') ?? 'invite');
  const linkMaxRole = value('OA_LINK_MAX_ROLE') ?? 'editor';
  if (!isShareRole(linkMaxRole)) throw new ConfigError('OA_LINK_MAX_ROLE', `must be editor, commenter or viewer, not "${linkMaxRole}".`);
  const publicAccess = parseBoolean('OA_PUBLIC_ACCESS', value('OA_PUBLIC_ACCESS') ?? 'true');
  const guests = parseBoolean('OA_GUESTS', value('OA_GUESTS') ?? 'true');
  const sharePeople = parseSharePeople(env.OA_SHARE_PEOPLE);
  const groupFolders = parseGroupFolders(value('OA_GROUP_FOLDERS'));

  const ownerKey = value('OA_OWNER_KEY');
  if (ownerKey !== undefined && ownerKey.length < MIN_OWNER_KEY_LENGTH) throw new ConfigError('OA_OWNER_KEY', `must be at least ${MIN_OWNER_KEY_LENGTH} characters (leave it unset and the host generates one).`);
  const ownerName = value('OA_OWNER_NAME');
  const siteName = parseSiteName(value('OA_SITE_NAME'));
  const siteIcon = parseSiteIcon(value('OA_SITE_ICON'));
  const typesPublish = parseTypesPublish(value('OA_TYPES_PUBLISH'), contentSameSite);
  const sample = parseSample(value('OA_SAMPLE'), value('OA_SAMPLE_ENDPOINTS'), allowHttp);
  const media = parseMedia(value('OA_MEDIA'), value('OA_MEDIA_ENDPOINTS'), allowHttp);
  const pageCdnOrigins = parsePageCdnOrigins(value('OA_PAGE_CDN_ORIGINS'));
  const frameAncestors = parseFrameAncestors(env.OA_FRAME_ANCESTORS, contentOrigin);
  const pageTtl = value('OA_TEST_PAGE_TTL_SECONDS');
  const pageTtlSeconds = pageTtl === undefined ? undefined : Number(pageTtl);
  if (pageTtlSeconds !== undefined && (!Number.isInteger(pageTtlSeconds) || pageTtlSeconds < 1 || pageTtlSeconds > PAGE_TOKEN_TTL_SECONDS)) {
    throw new ConfigError('OA_TEST_PAGE_TTL_SECONDS', `must be a whole number of seconds from 1 to ${PAGE_TOKEN_TTL_SECONDS}.`);
  }

  return {
    appOrigin,
    contentOrigin,
    signingKeys,
    auth,
    accountLinking,
    owners,
    signup,
    linkMaxRole,
    publicAccess,
    guests,
    sharePeople,
    ...(groupFolders ? { groupFolders } : {}),
    typesPublish,
    sample,
    media,
    ...(siteName !== undefined ? { siteName } : {}),
    ...(siteIcon !== undefined ? { siteIcon } : {}),
    ...(ownerKey !== undefined ? { ownerKey } : {}),
    ...(ownerName !== undefined ? { ownerName } : {}),
    ...(contentSameSite ? { contentSameSite: true } : {}),
    // Without one domain for both there is nothing to opt in to: pages run.
    ...(contentSameSite && sameSitePages ? { sameSitePages: true } : {}),
    ...(pageCdnOrigins.length ? { pageCdnOrigins } : {}),
    ...(frameAncestors.length ? { frameAncestors } : {}),
    ...(pageTtlSeconds !== undefined ? { pageTtlSeconds } : {}),
  };
}

/**
 * Whether the site runs page artifacts, as far as its settings go (a build without the page type runs none either): on
 * two sites always; with one domain for both only when `OA_SAME_SITE_PAGES` turns them on, whose risks
 * `docs/hosting.md` ("Page artifacts on one domain") leaves to whoever runs the site.
 */
export function runsPages(config: Pick<HostConfig, 'contentSameSite' | 'sameSitePages'>): boolean {
  return !config.contentSameSite || config.sameSitePages === true;
}

/** What the start-up lines say of pages on one domain (`OA_SAME_SITE_PAGES`): who must be trusted, and more on http. */
export function sameSitePagesNotice(appOrigin: string): string {
  const read = 'read "Page artifacts on one domain" in docs/hosting.md';
  return appOrigin.startsWith('https:')
    ? `  note:    pages run on the app's own domain (OA_SAME_SITE_PAGES): let only people you trust write them; ${read}`
    : `  warning: pages run on the app's own domain over plain http (OA_SAME_SITE_PAGES): a hostile page can sign a visitor in to an account that is not theirs. Use https, or a second name for the artifacts; ${read}`;
}

/** Whether the site may keep types people publish to it, and run them: never with one domain for both. */
export function runsPublishedTypes(config: Pick<HostConfig, 'contentSameSite'>): boolean {
  return !config.contentSameSite;
}

function parseGroupFolders(text: string | undefined): Record<string, string> | undefined {
  if (!text) return undefined;
  const invalid = () => new ConfigError('OA_GROUP_FOLDERS', 'expected a JSON object mapping sign-in groups to folder IDs, for example {"plugin:teams:design":"fld_0123456789"}.');
  let mappings: unknown;
  try {
    mappings = JSON.parse(text);
  } catch {
    throw invalid();
  }
  if (!mappings || typeof mappings !== 'object' || Array.isArray(mappings)) throw invalid();
  for (const [group, folder] of Object.entries(mappings)) {
    if (!parseGroupSubject(group) || typeof folder !== 'string' || !FOLDER_ID.test(folder)) throw invalid();
  }
  return mappings as Record<string, string>;
}

/** Every kind of people an artifact may be shared with by name, in the order the discovery document lists them. */
export const SHARE_PEOPLE_KINDS: readonly SharePeopleKind[] = ['email', 'domain', 'group'];

/**
 * `OA_SHARE_PEOPLE`: a comma list of `email`, `domain` and `group`. Unset: all three. Set but empty, or `none`: none
 * (nobody can be named). Listed once each, in {@link SHARE_PEOPLE_KINDS}' order; any other word is a configuration
 * error naming the variable.
 */
export function parseSharePeople(text: string | undefined): SharePeopleKind[] {
  if (text === undefined) return [...SHARE_PEOPLE_KINDS];
  const words = text.split(',').map((word) => word.trim().toLowerCase()).filter(Boolean);
  if (words.length === 0 || (words.length === 1 && words[0] === 'none')) return [];
  for (const word of words) {
    if (!(SHARE_PEOPLE_KINDS as readonly string[]).includes(word)) {
      throw new ConfigError('OA_SHARE_PEOPLE', `lists email, domain and group, separated by commas (or is none), not "${word}".`);
    }
  }
  return SHARE_PEOPLE_KINDS.filter((kind) => words.includes(kind));
}

/** The longest `OA_SITE_NAME`: what a client keeps of a site's name. */
export const MAX_SITE_NAME_LENGTH = 80;

/** `OA_SITE_NAME`: one line of at most {@link MAX_SITE_NAME_LENGTH} characters, no control characters. */
function parseSiteName(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new ConfigError('OA_SITE_NAME', 'must be one line of text.');
  if (text.length > MAX_SITE_NAME_LENGTH) throw new ConfigError('OA_SITE_NAME', `must be at most ${MAX_SITE_NAME_LENGTH} characters.`);
  return text;
}

/** `OA_SITE_ICON`: an https address (a picture, on any host), without a sign-in in it. */
function parseSiteIcon(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ConfigError('OA_SITE_ICON', `"${text}" is not a URL.`);
  }
  if (url.protocol !== 'https:' || url.username || url.password) throw new ConfigError('OA_SITE_ICON', `must be an https address of a picture (https://example.com/icon.png), not ${text}`);
  return url.href;
}

/**
 * `OA_PAGE_CDN_ORIGINS`: https origins, separated by commas or spaces (`https://cdn.jsdelivr.net`), normalised to
 * lower case and listed once. A path, a wildcard or plain http is a configuration error naming the variable.
 */
export function parsePageCdnOrigins(text: string | undefined): string[] {
  const out: string[] = [];
  for (const item of (text ?? '').split(/[\s,]+/).filter(Boolean)) {
    const origin = item.replace(/\/+$/, '');
    if (!isHttpsOrigin(origin)) throw new ConfigError('OA_PAGE_CDN_ORIGINS', `takes https origins separated by commas (https://cdn.jsdelivr.net), not "${item}".`);
    if (!out.includes(origin.toLowerCase())) out.push(origin.toLowerCase());
  }
  return out;
}

/**
 * Why the app's host name cannot sit beside these content hosts, or null when it can: it must not be a content host
 * itself nor a name under one (`x.art-abc.example.com`), because an artifact page could then set cookies the app reads
 * as its own and would be the app's own site. Cookies ignore ports, so the names are compared without them. (A content
 * host under the app's host, `art-abc.nas.lan` beside `nas.lan`, is the usual one-domain layout and is fine.)
 */
function contentHostProblem(appOrigin: string, contentOrigin: string): string | null {
  const app = new URL(appOrigin).hostname.toLowerCase();
  // What follows `{id}`: `.example.com`, or `-oa.example.com` with a label suffix.
  const suffix = new URL(contentOrigin.replace('{id}', 'oa-id-placeholder')).hostname.toLowerCase().slice('oa-id-placeholder'.length);
  if (!app.endsWith(suffix)) return null;
  const label = app.slice(0, app.length - suffix.length).split('.').at(-1) ?? '';
  if (!label.startsWith('art-')) return null;
  return `the app's host name (${app}) is, or is under, an artifact's content host (${label}${suffix}): an artifact page could set the app's cookies. Give the app a host name that is not art-…${suffix} nor under one.`;
}

function isShareRole(value: string): value is ShareRole {
  return value === 'editor' || value === 'commenter' || value === 'viewer';
}

function parseBoolean(variable: string, text: string): boolean {
  const lower = text.toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(lower)) return true;
  if (['false', '0', 'no', 'off'].includes(lower)) return false;
  throw new ConfigError(variable, `must be true or false, not "${text}".`);
}

function parseSignup(text: string): SignupPolicy {
  if (text === 'owners-only' || text === 'invite' || text === 'open') return text;
  if (text.startsWith('domain:')) {
    const domain = text.slice('domain:'.length).trim().toLowerCase();
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return `domain:${domain}`;
  }
  throw new ConfigError('OA_SIGNUP', `must be owners-only, invite, open or domain:<name>, not "${text}".`);
}

/** A list of origins for CSP, never source expressions or arbitrary URL text. */
function parseFrameAncestors(text: string | undefined, contentOrigin: string): string[] {
  if (!text?.trim()) return [];
  const variable = 'OA_FRAME_ANCESTORS';
  const origins = new Set<string>();
  for (const [index, raw] of text.split(',').entries()) {
    const item = raw.trim();
    // URL would silently strip control characters, normalise paths and accept wildcards in a host.
    if (/[\x00-\x1f\x7f]/.test(raw) || !/^https?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d+)?\/?$/i.test(item)) {
      throw new ConfigError(variable, `entry ${index + 1} must be a single origin such as https://portal.example.com (separate origins with commas).`);
    }
    const origin = parseOrigin(variable, item, true);
    const url = new URL(origin);
    if (url.protocol !== 'https:' && !isLocalHost(url.hostname)) {
      throw new ConfigError(variable, 'requires https except for a localhost portal.');
    }
    if (contentHostProblem(origin, contentOrigin)) {
      throw new ConfigError(variable, 'a portal cannot be an artifact content or page host, or a name under one.');
    }
    origins.add(origin);
  }
  return [...origins];
}

/** Whether a host name is one https is not required for (local development). */
function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1';
}

/** A checked origin, normalised (`https://Example.com/` → `https://example.com`); `allowHttp`: http for any name. */
function parseOrigin(variable: string, text: string, allowHttp = false): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ConfigError(variable, `"${text}" is not a URL.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ConfigError(variable, `must be http(s), not ${url.protocol}`);
  if (url.protocol === 'http:' && !allowHttp && !isPrivateNetworkHostName(url.hostname)) {
    throw new ConfigError(
      variable,
      `must use https (${PRIVATE_NETWORK_HTTP_RULE}; OA_ALLOW_HTTP=true allows any): ${text}`,
    );
  }
  if (url.username || url.password || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw new ConfigError(variable, `must be an origin only (scheme, host and port), not ${text}`);
  }
  return url.origin;
}

/** Why the content origin needs `{id}` as a host label, and the two ways to get one on a LAN. */
const ID_LABEL_HELP =
  'every artifact is served from its own host name, so pages of different artifacts cannot read each other. That needs a wildcard name: ' +
  'a wildcard DNS record (*.oa-content.lan pointing at the host, then http://{id}.oa-content.lan:4900), ' +
  'or nip.io, which answers any name spelling an address (http://{id}.192-168-1-20.nip.io:4900 for 192.168.1.20). ' +
  'A bare address such as http://192.168.1.20:4900 cannot be the content origin.';

function parseContentOrigin(text: string, allowHttp = false): string {
  const variable = 'OA_CONTENT_ORIGIN';
  const count = text.split('{id}').length - 1;
  if (count !== 1) throw new ConfigError(variable, `must contain {id} exactly once, where the artifact's host label goes (${text}): ${ID_LABEL_HELP}`);
  // `{id}` starts the first label; a fixed suffix may follow it there (`{id}-oa`), dash-separated letters and digits.
  const match = /^(https?:\/\/)\{id\}((?:-[a-z0-9]+)*)\.([^/]+)\/?$/i.exec(text);
  if (!match) {
    throw new ConfigError(
      variable,
      `{id} must start the first label of the host name, e.g. https://{id}.content.example.net, or https://{id}-oa.example.com with a fixed suffix of letters and digits after a dash (${text}): ${ID_LABEL_HELP}`,
    );
  }
  if (match[2]!.length > MAX_LABEL_SUFFIX) {
    throw new ConfigError(
      variable,
      `the text after {id} in the first label (${match[2]}) may be at most ${MAX_LABEL_SUFFIX} characters: a page artifact's host name puts ${63 - MAX_LABEL_SUFFIX} characters before it in a label of at most 63 (${text}).`,
    );
  }
  const sample = parseOrigin(variable, text.replace('{id}', 'art-0000000000'), allowHttp);
  return sample.replace('art-0000000000', '{id}');
}

/** Second-level labels under which registrations sit one level deeper (`example.co.uk`). */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'ac', 'gov', 'edu', 'ne', 'or', 'go']);

/** Suffixes of two labels under which every name is its own site (they are on the Public Suffix List, or reserved for homes). */
const TWO_LABEL_SUFFIXES = new Set(['nip.io', 'sslip.io', 'home.arpa']);

/**
 * An approximation of a URL's site (scheme + registrable domain) without the
 * Public Suffix List: the last two labels, or three under a two-letter
 * country code with a common second level (`co.uk`, `com.au`). IPs and
 * `localhost` are their own site.
 */
function siteOf(url: URL): string {
  const host = url.hostname.toLowerCase();
  if (/^[\d.]+$/.test(host) || host.startsWith('[')) return `${url.protocol}//${host}`;
  const labels = host.split('.');
  let take = 2;
  if (labels.length >= 3 && labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!)) take = 3;
  if (labels.length >= 3 && TWO_LABEL_SUFFIXES.has(labels.slice(-2).join('.'))) take = 3;
  return `${url.protocol}//${labels.slice(-take).join('.')}`;
}

/** `OA_ACCOUNT_LINKING`: `email` (the default) or `off`. */
function parseAccountLinking(text: string | undefined): AccountLinking {
  const v = (text ?? 'email').toLowerCase();
  if (v === 'email' || v === 'off') return v;
  throw new ConfigError('OA_ACCOUNT_LINKING', `must be email or off, not "${text}".`);
}

/**
 * `OA_AUTH`: a JSON array of sign-in methods. `[]` is no built-in method at all: people then sign in only through
 * plugins, which the platform checks once the plugins are loaded ({@link signInMethodsProblem}).
 */
function parseAuth(text: string | undefined): AuthConfig[] {
  const variable = 'OA_AUTH';
  if (!text) return [{ kind: 'owner-key' }];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ConfigError(variable, 'is not JSON (expected an array such as [{"kind":"owner-key"}]).');
  }
  if (!Array.isArray(value)) throw new ConfigError(variable, 'must be a JSON array of sign-in methods ([] for none: sign-in through plugins only).');
  const ids = new Set<string>();
  return value.map((entry: unknown, index): AuthConfig => {
    const where = `entry ${index}`;
    if (typeof entry !== 'object' || entry === null) throw new ConfigError(variable, `${where} is not an object.`);
    const e = entry as Record<string, unknown>;
    const str = (key: string, required: boolean): string | undefined => {
      const v = e[key];
      if (v === undefined && !required) return undefined;
      if (typeof v !== 'string' || !v) throw new ConfigError(variable, `${where} (${String(e.kind)}) needs "${key}" as a non-empty string.`);
      return v;
    };
    let out: AuthConfig;
    switch (e.kind) {
      case 'owner-key':
        out = { kind: 'owner-key' };
        break;
      case 'github':
        out = { kind: 'github', clientId: str('clientId', true)!, clientSecret: str('clientSecret', true)! };
        break;
      case 'oidc': {
        const issuer = str('issuer', true)!;
        try {
          if (new URL(issuer).protocol !== 'https:' && !isLocalHost(new URL(issuer).hostname)) throw new Error('http');
        } catch {
          throw new ConfigError(variable, `${where} (oidc) needs "issuer" as an https URL, not ${issuer}`);
        }
        const scopes = e.scopes;
        if (scopes !== undefined && (!Array.isArray(scopes) || scopes.some((s) => typeof s !== 'string'))) throw new ConfigError(variable, `${where} (oidc) "scopes" must be an array of strings.`);
        const id = str('id', true)!;
        if (!OIDC_PROVIDER_ID.test(id)) throw new ConfigError(variable, `${where} (oidc) "id" must be lower-case letters, digits, - and _: ${id}`);
        const clientSecret = str('clientSecret', false);
        out = {
          kind: 'oidc',
          id,
          name: str('name', true)!,
          issuer,
          clientId: str('clientId', true)!,
          ...(clientSecret !== undefined ? { clientSecret } : {}),
          ...(scopes !== undefined ? { scopes: scopes as string[] } : {}),
        };
        break;
      }
      case 'cloudflare-access': {
        const raw = str('teamDomain', true)!;
        let team: URL;
        try {
          team = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
        } catch {
          throw new ConfigError(variable, `${where} (cloudflare-access) needs "teamDomain" as https://<team>.cloudflareaccess.com, not ${raw}`);
        }
        if (team.protocol !== 'https:' || team.pathname.replace(/\/+$/, '') !== '' || team.search || team.username || team.password) {
          throw new ConfigError(variable, `${where} (cloudflare-access) needs "teamDomain" as https://<team>.cloudflareaccess.com, not ${raw}`);
        }
        out = { kind: 'cloudflare-access', teamDomain: team.origin, aud: str('aud', true)! };
        break;
      }
      default:
        throw new ConfigError(variable, `${where} has an unknown kind ${JSON.stringify(e.kind)} (owner-key, oidc, github or cloudflare-access).`);
    }
    const key = out.kind === 'oidc' ? `oidc:${out.id}` : out.kind;
    if (ids.has(key)) throw new ConfigError(variable, `${where} repeats ${key}.`);
    ids.add(key);
    return out;
  });
}

/**
 * Why the site has no way to sign in, or null when it has one (a sentence for a {@link ConfigError} on `OA_AUTH`): with `OA_AUTH=[]` (no built-in method) at least one
 * running plugin must offer `auth.signIn` or `auth.authenticate`. Asked once the plugins are loaded: the Node host
 * refuses to start on it, and the app handler answers every request with it (a Worker reports it there).
 */
export function signInMethodsProblem(config: Pick<HostConfig, 'auth'>, plugins: { hasSignIn?: boolean; hasAuthenticate?: boolean } | null | undefined): string | null {
  if (config.auth.length > 0) return null;
  if (plugins?.hasSignIn || plugins?.hasAuthenticate) return null;
  return 'is [] (no built-in sign-in), but no plugin that runs offers auth.signIn or auth.authenticate, so nobody could sign in. List such a plugin in the plugin list (OA_PLUGINS), or give OA_AUTH a sign-in method.';
}

/**
 * `OA_TYPES_PUBLISH`: who may publish artifact types to the site. With one domain for both (`OA_CONTENT_SAME_SITE`) no
 * published type runs, `OA_SAME_SITE_PAGES` or not, so publishing is `off` there whatever the variable says (the
 * `types.import` route says why).
 */
function parseTypesPublish(raw: string | undefined, sameSite: boolean): TypesPublishPolicy {
  const v = raw?.toLowerCase();
  if (v !== undefined && !(TYPES_PUBLISH_POLICIES as readonly string[]).includes(v)) {
    throw new ConfigError('OA_TYPES_PUBLISH', `must be off, admins or members, not "${raw}".`);
  }
  if (sameSite) return 'off';
  return (v as TypesPublishPolicy | undefined) ?? 'admins';
}

/**
 * `OA_SAMPLE` (`viewer-key`, the default, or `off`) and `OA_SAMPLE_ENDPOINTS` (comma-separated origins a viewer may
 * enter as a model endpoint; http only for a private network name, or any with OA_ALLOW_HTTP).
 */
function parseSample(mode: string | undefined, endpoints: string | undefined, allowHttp: boolean): SiteSampleSetting {
  const m = (mode ?? 'viewer-key').toLowerCase();
  if (m !== 'viewer-key' && m !== 'off') throw new ConfigError('OA_SAMPLE', `must be viewer-key or off, not "${mode}".`);
  if (m === 'off') return { mode: 'off' };
  if (endpoints === undefined) return { mode: 'viewer-key' };
  const list = [...new Set(endpoints.split(',').map((e) => e.trim()).filter(Boolean).map((e) => parseOrigin('OA_SAMPLE_ENDPOINTS', e.replace(/\/+$/, ''), allowHttp)))];
  if (!list.length) throw new ConfigError('OA_SAMPLE_ENDPOINTS', 'lists no origin (leave it unset for any https origin).');
  return { mode: 'viewer-key', endpoints: list };
}

/**
 * `OA_MEDIA` (`viewer-key`, the default, or `off`) and `OA_MEDIA_ENDPOINTS` (comma-separated origins a viewer's media
 * source may be at; http only for a private network name, or any with OA_ALLOW_HTTP).
 */
function parseMedia(mode: string | undefined, endpoints: string | undefined, allowHttp: boolean): SiteMediaSetting {
  const m = (mode ?? 'viewer-key').toLowerCase();
  if (m !== 'viewer-key' && m !== 'off') throw new ConfigError('OA_MEDIA', `must be viewer-key or off, not "${mode}".`);
  if (m === 'off') return { mode: 'off' };
  if (endpoints === undefined) return { mode: 'viewer-key' };
  const list = [...new Set(endpoints.split(',').map((e) => e.trim()).filter(Boolean).map((e) => parseOrigin('OA_MEDIA_ENDPOINTS', e.replace(/\/+$/, ''), allowHttp)))];
  if (!list.length) throw new ConfigError('OA_MEDIA_ENDPOINTS', 'lists no origin (leave it unset for any https origin).');
  return { mode: 'viewer-key', endpoints: list };
}

/**
 * The startup line that says how `media` is made (`media: viewer key (any https endpoint)`), and the kinds the site's
 * own source (a host plugin) makes, which come first.
 */
export function mediaSummary(media: SiteMediaSetting | undefined, plugin?: { label: string; kinds: readonly string[] } | null): string {
  const own = plugin?.kinds.length ? `; ${plugin.kinds.join(', ')} by ${plugin.label} (the site's own source)` : '';
  if (media?.mode === 'off') return `media: off for viewers' keys (OA_MEDIA=off)${own}`;
  return `${media?.endpoints?.length ? `media: viewer key (${media.endpoints.join(', ')})` : 'media: viewer key (any https endpoint)'}${own}`;
}

/** The startup line that says how `sample` is answered (`models: viewer key (any https endpoint)`). */
export function sampleSummary(sample: SiteSampleSetting | undefined): string {
  if (sample?.mode === 'off') return 'models: off (OA_SAMPLE=off)';
  return sample?.endpoints?.length ? `models: viewer key (${sample.endpoints.join(', ')})` : 'models: viewer key (any https endpoint)';
}
