/**
 * A site's `sample` with the viewer's own key: what the site says (`cloud.sample`), whose keys these are, where the
 * browser keeps them, and which endpoints a viewer may enter. Small and loaded with every page: the gateway that runs
 * the calls (`browser-models.ts`) is loaded only when something asks for a model.
 *
 * The browser keeps, in this origin's `localStorage`, one entry each per account (the signed-in user's id, else
 * `anon`): the key sources (`oa.models.v1:<account>`), the permissions (`oa.grants.v1:<account>`) and the usage
 * records (`oa.usage.v1:<account>`). A key is sent only to the endpoint the viewer entered, from this window: never to
 * the page, the inner shell or the site's server. Signing out forgets the account's key sources.
 */

import type { SiteSampleConfig } from '@openartifactsai/protocol';

/** The `localStorage` keys, before the account. */
export const SITE_KEYS = Object.freeze({ models: 'oa.models.v1:', grants: 'oa.grants.v1:', usage: 'oa.usage.v1:' });

/** The account of a visitor who is not signed in. */
export const ANON_ACCOUNT = 'anon';

/** A site whose `sample` the viewer's key answers. */
export interface SiteModels {
  account: string;
  config: SiteSampleConfig;
  /** This page's origin (the site's app origin). */
  origin: string;
}

/** The storage this needs (`localStorage`, or a fake in tests). */
export type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** `cloud.sample` as the site sent it, or null when `sample` is off here (or the value is not one). */
export function siteSampleOf(value: unknown): SiteSampleConfig | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<SiteSampleConfig>;
  if (v.mode !== 'viewer-key') return null;
  const endpoints = Array.isArray(v.endpoints) ? v.endpoints.filter((e): e is string => typeof e === 'string' && /^https?:\/\/[^/]+$/i.test(e)) : null;
  return endpoints?.length ? { mode: 'viewer-key', endpoints } : { mode: 'viewer-key' };
}

/** Whose keys: the signed-in user's id, else {@link ANON_ACCOUNT}. */
export function accountOf(user: { id?: unknown } | null | undefined): string {
  return user && typeof user.id === 'string' && user.id ? user.id : ANON_ACCOUNT;
}

/** The site's models from a cloud boot, or null (not a site, or `sample` off). */
export function siteModelsOf(cloud: { user?: { id?: unknown } | null; sample?: unknown } | null | undefined, origin: string): SiteModels | null {
  const config = cloud ? siteSampleOf(cloud.sample) : null;
  return config ? { account: accountOf(cloud?.user ?? null), config, origin } : null;
}

/** This window's `localStorage`, or null where it cannot be read (a private window, blocked site data). */
export function browserStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Forgets an account's key sources in this browser (on sign-out). Its permissions and usage stay. */
export function forgetSiteKeys(account: string, storage: KeyValueStorage | null = browserStorage()): void {
  try {
    storage?.removeItem(SITE_KEYS.models + account);
  } catch {
    /* nothing kept */
  }
}

/** A loopback host name (`localhost`, `127.0.0.1`, `[::1]`). */
export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

/** A host on this computer or a private network: loopback, a private IPv4 or IPv6 range, or a `.local` name. */
export function isPrivateHost(host: string): boolean {
  if (isLoopbackHost(host)) return true;
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan')) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a === 0;
  }
  return /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h);
}

/** Why an endpoint cannot be used on this site, or null. */
export type EndpointProblem = 'endpoint_not_allowed' | 'endpoint_needs_https' | 'endpoint_bad';

/**
 * Whether a viewer may enter `baseUrl` here. With `OA_SAMPLE_ENDPOINTS`, its origin must be one of them; otherwise it
 * must be `https:`, or `http:` on this computer (`localhost`), or any `http:` when the site itself is `http:` (the
 * site's Content-Security-Policy allows the same, and nothing else).
 */
export function siteEndpointProblem(baseUrl: string, config: SiteSampleConfig, siteOrigin: string): EndpointProblem | null {
  let url: URL;
  try {
    url = new URL(baseUrl.trim());
  } catch {
    return 'endpoint_bad';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'endpoint_bad';
  if (config.endpoints?.length) return config.endpoints.includes(url.origin) ? null : 'endpoint_not_allowed';
  if (url.protocol === 'https:') return null;
  if (isLoopbackHost(url.hostname)) return null;
  return siteOrigin.startsWith('http:') ? null : 'endpoint_needs_https';
}

/**
 * Why the browser could not reach an endpoint, as far as it can be told (a fetch that fails says nothing more):
 * `private` when a public site asked an address on this computer or its network (browsers block that unless the
 * endpoint allows it), else `blocked` (it refused this site's origin, CORS, or the host could not be reached).
 */
export function reachProblemOf(endpoint: string, siteOrigin: string): 'private' | 'blocked' {
  try {
    const target = new URL(endpoint).hostname;
    const site = new URL(siteOrigin).hostname;
    return isPrivateHost(target) && !isPrivateHost(site) ? 'private' : 'blocked';
  } catch {
    return 'blocked';
  }
}
