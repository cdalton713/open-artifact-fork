/**
 * Media on a site (`cloud.media`): the gateway in this browser (`browser-media.ts`), loaded on first use, with the
 * providers' browser build it runs (`__OA_MEDIA_PROVIDERS__`, loaded when a viewer's own source is first needed). The
 * consent dialog, Settings → Models' media part, the AI models panel and the page's and editor's calls go through
 * here. On a computer none of this runs: the daemon makes media.
 */

import { OpenArtifactsError, type GrantAnsweredEvent, type GrantAskEvent } from '@openartifactsai/protocol';
import type { SiteMediaRoutes } from '../home/site-library.ts';
import { ApiError } from './api.ts';
import type { BrowserMedia, MediaProvidersModule } from './browser-media.ts';
import { reloadSiteUsage, setSiteMediaAnswer } from './models-backend.ts';
import { forgetSiteMediaKeys, type SiteMedia } from './site-media.ts';
import { browserStorage } from './site-models.ts';

let site: SiteMedia | null = null;
let loading: Promise<BrowserMedia> | null = null;
const listeners = new Set<(event: GrantAskEvent | GrantAnsweredEvent) => void>();
const endings = new Set<(artifactId: string) => void>();

/** Where the build put the providers' browser build (`vite.config.ts`); not defined outside a built page. */
declare const __OA_MEDIA_PROVIDERS__: string | undefined;

/** Loads the providers' browser build: a module of the Shell's own assets, on this origin. */
export function loadMediaProviders(): Promise<MediaProvidersModule> {
  const url = typeof __OA_MEDIA_PROVIDERS__ === 'string' ? __OA_MEDIA_PROVIDERS__ : null;
  if (!url) return Promise.reject(new Error('this page was built without the media providers'));
  return import(/* @vite-ignore */ url) as Promise<MediaProvidersModule>;
}

/** The site's media (null: a computer, or nothing makes media on this site). Set once, from the boot. */
export function setSiteMedia(next: SiteMedia | null): void {
  site = next;
  loading = null;
  setSiteMediaAnswer(next ? (request) => inMedia((media) => media.grantsAnswer(request)) : null);
}

/** The site's media, or null. */
export function siteMedia(): SiteMedia | null {
  return site;
}

/** The gateway in this browser, loaded on first use. Only on a site that makes media. */
export function browserMedia(): Promise<BrowserMedia> {
  const here = site;
  if (!here) return Promise.reject(new ApiError('unsupported', 'No media service here.', 0));
  loading ??= import('./browser-media.ts').then(
    ({ BrowserMedia }) =>
      new BrowserMedia({
        account: here.account,
        config: here.config,
        origin: here.origin,
        storage: browserStorage(),
        events: typeof window === 'undefined' ? null : window,
        providers: loadMediaProviders,
        emit: (event) => {
          for (const listener of [...listeners]) listener(event);
        },
        ended: (artifactId) => {
          reloadSiteUsage();
          for (const listener of [...endings]) listener(artifactId);
        },
      }),
  );
  return loading;
}

/** A refusal of the gateway as the settings view shows it: the message, with the code. */
async function inMedia<T>(run: (media: BrowserMedia) => T | Promise<T>): Promise<T> {
  const media = await browserMedia();
  try {
    return await run(media);
  } catch (error) {
    if (error instanceof OpenArtifactsError) throw new ApiError(error.code, error.message, 400);
    throw error;
  }
}

/** Settings → Models' media part and Usage on a site: this browser's media sources (`siteSettings`'s `media`). */
export const siteMediaRoutes: SiteMediaRoutes = {
  mediaList: () => inMedia((m) => m.mediaList()),
  mediaSet: (request) => inMedia((m) => m.mediaSet(request)),
  mediaRemove: (name) => inMedia((m) => m.mediaRemove(name)),
  mediaTest: (request) => inMedia((m) => m.mediaTest(request)),
  mediaDescribe: (request) => inMedia((m) => m.mediaDescribe(request)),
  usageSummary: (artifactId) => inMedia((m) => m.usageSummary(artifactId)),
};

/** `grant/ask` and `grant/answered` of this browser's media calls. Loads nothing. */
export function onSiteMediaEvent(listener: (event: GrantAskEvent | GrantAnsweredEvent) => void): () => void {
  if (!site) return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A media call of this browser ended (its usage was recorded). */
export function onSiteMediaEnded(listener: (artifactId: string) => void): () => void {
  endings.add(listener);
  return () => endings.delete(listener);
}

/** Signing out: the account's media sources are forgotten in this browser, in this tab's gateway too. */
export async function forgetSiteAccountMediaKeys(account: string): Promise<void> {
  forgetSiteMediaKeys(account);
  if (site?.account === account && loading) {
    try {
      (await loading).forgetKeys();
    } catch {
      /* not loaded */
    }
  }
}
