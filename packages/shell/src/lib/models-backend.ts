/**
 * Where the pages' model settings, permissions and usage live: the daemon on this computer (its Library routes), or,
 * on a site whose `sample` the viewer's key answers, this browser (`browser-models.ts`, loaded on first use). The
 * consent dialog, the AI mark and panel, the source form and Settings → Models call {@link models} and work the same
 * against either.
 */

import { OpenArtifactsError, type SampleLibraryEvent } from '@openartifactsai/protocol';
import type { SampleTransport } from '@openartifactsai/runtime';
import { ApiError, api, type LibraryApi } from './api.ts';
import type { BrowserArtifact, BrowserModels, BrowserModelsSetRequest } from './browser-models.ts';
import { SITE_KEYS, browserStorage, forgetSiteKeys, type SiteModels } from './site-models.ts';

/** What the panels ask. `modelsSet` also takes a site's "this tab only". */
export interface ModelsApi extends Pick<LibraryApi, 'modelsList' | 'modelsRemove' | 'modelsTest' | 'modelsCatalog' | 'grantsList' | 'grantsAnswer' | 'grantsRevoke' | 'usageSummary'> {
  modelsSet(request: BrowserModelsSetRequest): Promise<unknown>;
}

let site: SiteModels | null = null;
let loading: Promise<BrowserModels> | null = null;
let loaded = false;
/** What this Shell said of its artifacts before the gateway loaded. */
const noted = new Map<string, BrowserArtifact>();
/** Listeners that wait for the gateway to load. */
const listeners = new Set<(event: SampleLibraryEvent) => void>();

/** The site whose `sample` the viewer's key answers here (null: the daemon's, or none). Set once, from the boot. */
export function setSiteModels(next: SiteModels | null): void {
  site = next;
  loading = null;
  loaded = false;
}

/** Whether the gateway in this browser was loaded (something asked for a model). */
export function siteModelsLoaded(): boolean {
  return loaded;
}

/**
 * Whether this Shell has pages' models, permissions and usage to ask about, from its boot: the daemon's Shell on this
 * computer, or a site's whose `sample` the viewer's key answers (this browser's). Never a type server's own Shell
 * (`boot.typeServer`: the CLI and LAN visits, with no daemon behind it) and never a site with `sample` off: there the
 * Shell requests none of the models, grants, usage or event routes and draws none of their dialogs, and a page's
 * `sample` answers its unavailable code. Every request and subscription for these features asks this first.
 */
export function modelsServed(boot: { typeServer?: unknown; cloud?: unknown } | null | undefined, here: unknown = site): boolean {
  if (!boot || boot.typeServer) return false;
  return !boot.cloud || !!here;
}

/** Whether this Shell has the daemon's connectors to ask about: the daemon's own Shell only (no site serves them). */
export function daemonServed(boot: { typeServer?: unknown; cloud?: unknown } | null | undefined, here: unknown = site): boolean {
  return !!boot && !boot.typeServer && !boot.cloud && !here;
}

/** The site's models, or null on this computer (or a site with `sample` off). */
export function siteModels(): SiteModels | null {
  return site;
}

/** The gateway in this browser, loaded on first use. Only on a site with `sample` on. */
export function browserModels(): Promise<BrowserModels> {
  const here = site;
  if (!here) return Promise.reject(new ApiError('unsupported', 'No model service here.', 0));
  loading ??= import('./browser-models.ts').then(({ BrowserModels }) => {
    const models = new BrowserModels({ account: here.account, config: here.config, origin: here.origin, storage: browserStorage(), events: typeof window === 'undefined' ? null : window });
    models.on((event) => {
      for (const listener of [...listeners]) listener(event);
    });
    for (const artifact of noted.values()) models.noteArtifact(artifact);
    loaded = true;
    return models;
  });
  return loading;
}

/** A browser refusal as the daemon's would come: an {@link ApiError}, so callers read its code alike. */
function asApiError(error: unknown): unknown {
  if (error instanceof OpenArtifactsError) return new ApiError(error.code, error.message, 400);
  return error;
}

async function inBrowser<T>(run: (models: BrowserModels) => T | Promise<T>): Promise<T> {
  const models = await browserModels();
  try {
    return await run(models);
  } catch (error) {
    throw asApiError(error);
  }
}

let answerMedia: ModelsApi['grantsAnswer'] | null = null;

/** Route a site's media consent answers without loading either browser gateway at boot. */
export function setSiteMediaAnswer(answer: ModelsApi['grantsAnswer'] | null): void {
  answerMedia = answer;
}

/** The model routes: the daemon's, or this browser's on a site. */
export const models: ModelsApi = {
  modelsList: () => (site ? inBrowser((m) => m.modelsList()) : api.modelsList()),
  modelsSet: (request) => (site ? inBrowser((m) => m.modelsSet(request)) : api.modelsSet(request)),
  modelsRemove: (name) => (site ? inBrowser((m) => m.modelsRemove(name)) : api.modelsRemove(name)),
  modelsTest: (request) => (site ? inBrowser((m) => m.modelsTest(request)) : api.modelsTest(request)),
  // A site has no agent apps: nothing to list.
  modelsCatalog: (provider, refresh) => (site ? Promise.resolve({ provider, models: [], error: 'There are no agent apps here.' }) : api.modelsCatalog(provider, refresh)),
  grantsList: (id) => (site ? inBrowser((m) => m.grantsList(id)) : api.grantsList(id)),
  grantsAnswer: (request) => {
    // A site can serve media with `sample` turned off.
    if (answerMedia && typeof request.ask === 'string' && request.ask.startsWith('media_')) return answerMedia(request);
    return site ? inBrowser((m) => m.grantsAnswer(request)) : api.grantsAnswer(request);
  },
  grantsRevoke: (request) => (site ? inBrowser((m) => m.grantsRevoke(request)) : api.grantsRevoke(request)),
  // Nothing used a model in this browser yet: nothing to load for the AI mark.
  usageSummary: (id) => (site ? (!loaded && !storedUsage(site.account) ? Promise.resolve({ artifacts: [] }) : inBrowser((m) => m.usageSummary(id))) : api.usageSummary(id)),
};

/**
 * `grant/ask`, `grant/answered` and `sample/used` of this browser's calls (on a site; the daemon's come on its event
 * stream). Loads nothing: a listener hears events once something loaded the gateway.
 */
export function onSiteModelEvent(listener: (event: SampleLibraryEvent) => void): () => void {
  if (!site) return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tells the gateway which artifact this Shell shows (its type and title), once it is loaded. */
export function noteSiteArtifact(artifact: BrowserArtifact): void {
  if (!site) return;
  noted.set(artifact.id, artifact);
  if (loading) void loading.then((m) => m.noteArtifact(artifact), () => undefined);
}

/** Whether this browser keeps usage records of the account (read without loading the gateway). */
function storedUsage(account: string): boolean {
  try {
    return !!browserStorage()?.getItem(SITE_KEYS.usage + account);
  } catch {
    return false;
  }
}

/**
 * The transport of an artifact's calls through this browser's gateway (an editor's `sample`, a page's handed-over
 * calls). Loads the gateway on the first method called.
 */
export function siteTransport(artifact: BrowserArtifact): SampleTransport {
  let transport: Promise<SampleTransport> | null = null;
  const ready = (): Promise<SampleTransport> => (transport ??= browserModels().then((m) => m.transport(artifact)));
  const pending = new Set<(message: Parameters<Parameters<SampleTransport['onEvent']>[0]>[0]) => void>();
  let wired = false;
  const wire = (): void => {
    if (wired) return;
    wired = true;
    void ready().then((t) =>
      t.onEvent((message) => {
        for (const listener of [...pending]) listener(message);
      }),
    );
  };
  return {
    start: (call, input, modelTier, options) => {
      wire();
      return ready().then(
        (t) => t.start(call, input, modelTier, options),
        (error: unknown) => ({ t: 'error', code: 'capability_disabled', message: error instanceof Error ? error.message : String(error) }),
      );
    },
    toolResults: (call, results) => ready().then((t) => t.toolResults(call, results), () => false),
    cancel: (call) => ready().then((t) => t.cancel(call), () => undefined),
    readLimits: () => ready().then((t) => t.readLimits(), (error: unknown) => ({ error: { code: 'capability_disabled', message: error instanceof Error ? error.message : String(error) } })),
    readState: () => ready().then((t) => t.readState(), () => 'none' as const),
    onEvent: (listener) => {
      wire();
      pending.add(listener);
      return () => pending.delete(listener);
    },
  };
}

/** A media call of this browser wrote a usage record (`media-backend.ts`): the gateway, when loaded, reads them again. */
export function reloadSiteUsage(): void {
  if (loading) void loading.then((m) => m.usage.reload(), () => undefined);
}

/**
 * Signing out on a site: the account's key sources are forgotten in this browser (its permissions and usage stay), in
 * this tab's gateway too when it is loaded.
 */
export async function forgetSiteAccountKeys(account: string): Promise<void> {
  // The stored keys first: nothing after this can keep them.
  forgetSiteKeys(account);
  if (site?.account === account && loading) {
    try {
      (await loading).forgetKeys();
    } catch {
      /* not loaded */
    }
  }
}
