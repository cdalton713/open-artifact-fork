/**
 * A site's media (`cloud.media`, the host's `OA_MEDIA`): what the site says, whose sources these are and where the
 * browser keeps them. Small and loaded with every page: the gateway that makes media (`browser-media.ts`) and the
 * providers it runs (the Shell's `media-providers-<hash>.js`) are loaded only when something asks.
 *
 * The browser keeps the account's media sources (their keys included) in this origin's `localStorage` under
 * `oa.media.v1:<account>`, beside its model sources; what pages were allowed and what they made go with the account's
 * permissions and usage (`oa.grants.v1:`, `oa.usage.v1:`). A key is sent only to its source's address, from this
 * window: never to the page, the inner shell, the site's server or its plugins. Signing out forgets the sources.
 */

import { MEDIA_KINDS, type MediaKind, type SiteMediaConfig } from '@openartifactsai/protocol';
import { accountOf, browserStorage, type KeyValueStorage } from './site-models.ts';

/** The `localStorage` key of an account's media sources, before the account. */
export const SITE_MEDIA_KEY = 'oa.media.v1:';

/** A site where pages and editors make media. */
export interface SiteMedia {
  account: string;
  config: SiteMediaConfig;
  /** This page's origin (the site's app origin). */
  origin: string;
}

const ORIGIN = /^https?:\/\/[^/]+$/i;

/** `cloud.media` as the site sent it, or null when nothing makes media here (or the value is not one). */
export function siteMediaConfigOf(value: unknown): SiteMediaConfig | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<SiteMediaConfig>;
  const viewerKey = v.viewerKey === true;
  const site = v.site && typeof v.site === 'object' && typeof v.site.label === 'string' && Array.isArray(v.site.kinds) ? v.site : null;
  const kinds = site ? (site.kinds.filter((k) => MEDIA_KINDS.includes(k as MediaKind)) as MediaKind[]) : [];
  if (!viewerKey && !kinds.length) return null;
  const endpoints = viewerKey && Array.isArray(v.endpoints) ? v.endpoints.filter((e): e is string => typeof e === 'string' && ORIGIN.test(e)) : [];
  return {
    viewerKey,
    ...(endpoints.length ? { endpoints } : {}),
    ...(site && kinds.length ? { site: { ...site, label: site.label.slice(0, 80), kinds, remote: true } } : {}),
  };
}

/** The site's media from a cloud boot, or null (not a site, or nothing makes media there). */
export function siteMediaOf(cloud: { user?: { id?: unknown } | null; media?: unknown } | null | undefined, origin: string): SiteMedia | null {
  const config = cloud ? siteMediaConfigOf(cloud.media) : null;
  return config ? { account: accountOf(cloud?.user ?? null), config, origin } : null;
}

/** Forgets an account's media sources in this browser (on sign-out). Its permissions and usage stay. */
export function forgetSiteMediaKeys(account: string, storage: KeyValueStorage | null = browserStorage()): void {
  try {
    storage?.removeItem(SITE_MEDIA_KEY + account);
  } catch {
    /* nothing kept */
  }
}
