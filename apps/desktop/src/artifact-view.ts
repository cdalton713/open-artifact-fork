import type { Harness } from '@openartifactsai/harness-kit';
import type { EmbedArtifactOptions, EmbedSavedState, EmbedTransport, HostTheme } from '@openartifactsai/harness-kit/embed';
import type { Session, WebContents, WebFrameMain } from 'electron';
import { NOT_LENT, type DeviceGate } from './devices.ts';
import type { OriginAllowlist, SiteSignIn } from './navigation.ts';
import type { Log } from './types.ts';
export interface NavigationOptions {
  allowlist: OriginAllowlist;
  id: () => string;
  live: () => boolean;
  onOther: (id: string) => void;
  onHome: () => void;
  onServer: (url: string, origin: string) => void;
  onSwitched: () => void;
  external: (url: string) => void;
  discard: () => boolean;
  onStayed: () => void;
  label: () => string;
  onLoaded: (title: string) => void;
  onGone: (reason: string) => void;
  log: Log;
}
export interface SiteNavigationOptions {
  allowlist: OriginAllowlist;
  live: () => boolean;
  onLocal: (id: string, work?: string) => void;
  onHome: () => void;
  external: (url: string) => void;
  /** External site sign-in redirect: sign `SERVER_PARTITION` in (browser PKCE handoff or fallback popup). */
  onSignIn?: (signIn: SiteSignIn, options: { manual: boolean; onSignedIn: (returnTo?: string) => void }) => void;
  onLoaded: () => void;
  onFailed: (description: string | number, address: string) => void;
  onGone: (reason: string) => void;
  log: Log;
}
/**
 * One artifact's view, as both windows make it: the desktop app's tabs (`tabs.ts`) and the single-artifact window of
 * an artifact installed as an app (`artifact-window.ts`). What is here is the same for both, so the two never drift:
 *
 * - the partitions and their permissions (`guardSession`): clipboard writes and full screen from an allowed origin, and
 *   the devices the person allowed an artifact (`devices.ts`);
 * - a page's HTML full screen (`followHtmlFullScreen`): the view covers the whole window while it lasts;
 * - the view itself (`makeView`): sandboxed, context-isolated, no Node, no preload, its own partition;
 * - asking the daemon for a view of the artifact (`requestView`: `harness.view(link)`, a one-time ticket, an address
 *   the allowlist lets in) and talking to its Shell through the daemon (`connectShell`: `embedArtifact` with a
 *   transport, `toolbar` and `switcher` on: the host has its own close and its own way between artifacts);
 * - the guards of a view's navigation (`guardArtifactNavigation`, `guardSiteNavigation`), with what is the caller's
 *   (another artifact's Shell, the daemon's home page, a published artifact's redirect to its site) left to callbacks.
 *   The decisions themselves are `navigation.ts`'s.
 *
 * Electron only through the objects the caller passes (a view's `webContents`, a session) and `WebContentsView`.
 */
import { embedArtifact } from '@openartifactsai/harness-kit/embed';
import { WORK_HERE_PARAMS } from '@openartifactsai/protocol';
import { WebContentsView, nativeTheme } from 'electron';
import { decide, decideServer, httpish, serverSubframeAllowed, siteSignIn, subframeAllowed, worksLocal } from './navigation.ts';

/** The views' own storage: nothing the window keeps (or a page sets) is shared with it. */
export const PARTITION = 'persist:open-artifacts-pages';
/** The sites' pages (published artifacts, a site's home page): a partition of their own, apart from the local pages'. */
export const SERVER_PARTITION = 'persist:open-artifacts-servers';
/**
 * The permissions a page gets without being asked about (and only on an allowed origin): writing to the clipboard, and
 * full screen (a deck's Present → Full screen, a motion piece's player): refused, `requestFullscreen()` never settles
 * and the page stays in the window. Everything else is refused but a device the person allowed (`devices.ts`).
 */
const PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen']);

/** The look the Shell is told (`host_hello`'s theme): the one Chromium draws with. */
export const themeOf = (): HostTheme => ({ scheme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light' });

/** Whether a view holds work that is not saved, as its Shell said (`saved`: null when it said nothing: not counted). */
export const unsavedOf = (tab: { saved?: EmbedSavedState | null } | null | undefined) =>
  !!tab?.saved && (tab.saved.leaveLosesWork === true || tab.saved.state === 'unsaved' || tab.saved.state === 'saving');

/**
 * The channel to a page's Shell: `open` (also when the Shell came back to its view after the daemon started again: the
 * page goes on and saves), `away` (the connection to the daemon dropped, and the Shell is not heard of yet), `ended` (it
 * cannot come back: another release, a daemon that does not know the view). `null`: none yet, or the page is gone.
 */
export type Channel = 'open' | 'away' | 'ended' | null;

/** What a page that asked to stay says of its saving, until its Shell is heard again. */
export const STAYED: EmbedSavedState = { state: 'unsaved', leaveLosesWork: true };

/** The status of a page kept for its unsaved work once the connection is back: only one that cannot go on asks for Reload. */
export const keptStatus = (channel: Channel | undefined) => (channel === 'open' ? 'ready' : channel === 'away' ? 'reconnecting' : 'stale');

/** `open-artifacts://artifact/<id>`. */
export const artifactLink = (id: string) => `open-artifacts://artifact/${id}`;

/**
 * Permissions for every page in a partition: clipboard writes and full screen from an origin `allows` lets in; with
 * `devices` (the partition of this computer's artifacts), also a device the person allowed the artifact that asks.
 */
export function guardSession(ses: Session, allows: (origin: string) => boolean, log: Log, devices?: DeviceGate) {
  const allowed = (permission: string, origin: string | undefined) => PERMISSIONS.has(permission) && !!origin && allows(origin);
  /** The address of a view, or '' for one that is gone. */
  const viewOf = (contents: WebContents | null) => (contents && !contents.isDestroyed() ? contents.getURL() : '');
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const from = details?.requestingUrl;
    const refuse = () => {
      log(`permission denied: ${permission} for ${from ?? '?'}`);
      callback(false);
    };
    if (allowed(permission, from)) return callback(true);
    if (!devices || !from || !allows(from)) return refuse();
    const mediaTypes = details && 'mediaTypes' in details ? details.mediaTypes : undefined;
    void devices.request(permission, { requestingUrl: from, mediaTypes }, viewOf(contents)).then((ok) => (ok ? callback(true) : refuse()), refuse);
  });
  ses.setPermissionCheckHandler((contents, permission, origin, details) => {
    if (allowed(permission, origin)) return true;
    const from = details?.requestingUrl ?? origin;
    return !!devices && allows(from) && devices.check(permission, { requestingUrl: from, mediaType: details?.mediaType }, viewOf(contents));
  });
  ses.setDevicePermissionHandler(() => false);
  if (!devices) return;
  // A view's page, which holds the Shell and every frame under it, says what the app does not lend.
  ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'], types: ['mainFrame'] }, (details, callback) => {
    callback(allows(details.url) ? { responseHeaders: { ...details.responseHeaders, 'Permissions-Policy': [NOT_LENT] } } : {});
  });
}

/**
 * A page's HTML full screen (`requestFullscreen`): Electron takes the window to full screen, but a `WebContentsView`
 * keeps the bounds its host gave it (under the tab bar, beside the sidebar), so the host lays it over the whole window
 * while `on`. `exitHtmlFullScreen` takes a page out of it (the window left full screen, another tab came forward).
 */
export function followHtmlFullScreen(contents: WebContents, onChange: (on: boolean) => void) {
  contents.on('enter-html-full-screen', () => onChange(true));
  contents.on('leave-html-full-screen', () => onChange(false));
}

/** Ends a page's HTML full screen, whichever of its frames asked for it. */
export function exitHtmlFullScreen(contents: WebContents) {
  if (contents.isDestroyed()) return;
  void contents.executeJavaScript('document.fullscreenElement ? document.exitFullscreen().then(() => true) : false', true).catch(() => false);
}

/**
 * A sandboxed view with no Node and no preload, in `partition`. `testMode`: its pages keep drawing while hidden, and a
 * page's full screen leaves the window as it is.
 */
export function makeView(partition: string, { testMode = false } = {}) {
  return new WebContentsView({
    webPreferences: {
      partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      // A test window is never shown: keep its pages drawing and their timers running.
      backgroundThrottling: !testMode,
      // ... nor taken to full screen by a page's: that would take a Space of the person's screen.
      disableHtmlFullscreenWindowResize: testMode,
    },
  });
}

/**
 * The daemon's view of artifact `id` (`view.open`): `{ view, embedUrl, title, … }`. Throws when the daemon gave no
 * ticket (the harness must say `embed: 'view'`) or an address the allowlist does not let in.
 */
export async function requestView(harness: Harness, allowlist: OriginAllowlist, id: string) {
  const request = await harness.view(artifactLink(id));
  if (!request.view) throw new Error('the daemon gave no view ticket (caps.open.embed must be "view")');
  if (!httpish(request.embedUrl) || !allowlist.allows(request.embedUrl)) throw new Error(`the page address is not allowed: ${request.embedUrl}`);
  return { ...request, view: request.view, embedUrl: request.embedUrl };
}

/**
 * The address a view loads: the Shell's, at the place it last showed (`place`: a fragment), when there is one. It says
 * that this app follows a site's page back to a local copy (`WORK_HERE_PARAMS`). `work`: the daemon's page that makes
 * the artifact a local copy first; the key the site's page gave, or `null` when the person chose it in this app.
 */
export function viewTarget(embedUrl: string, place: string | null, work?: string | null) {
  const url = new URL(embedUrl);
  url.searchParams.set(WORK_HERE_PARAMS.here, '1');
  if (work !== undefined) {
    url.searchParams.set(WORK_HERE_PARAMS.work, 'local');
    if (work !== null) url.searchParams.set(WORK_HERE_PARAMS.key, work);
  }
  if (place) url.hash = place;
  return url.href;
}

/** How long a site's page may go on saving before its view gives way to the page here. */
export const SAVE_MS = 15_000;
/** Between two tries to let a page go that asked to stay. */
const LET_GO_MS = 500;

/**
 * Closes a page once nothing typed in it is lost: one that asks to stay (`beforeunload`: it is still saving) is asked
 * again until `ms` are over. Resolves whether it closed; one that did not is as it was.
 */
export async function letGo(contents: WebContents, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; ; ) {
    if (contents.isDestroyed()) return true;
    const closed = await new Promise<boolean>((resolve) => {
      const done = (gone: boolean) => {
        contents.off('destroyed', left);
        contents.off('will-prevent-unload', stays);
        resolve(gone);
      };
      const left = () => done(true);
      const stays = () => done(false);
      contents.on('destroyed', left);
      contents.on('will-prevent-unload', stays);
      contents.close({ waitForBeforeUnload: true });
    });
    if (closed) return true;
    if (Date.now() >= end) return false;
    await new Promise((resolve) => setTimeout(resolve, LET_GO_MS));
  }
}

/** Host messages to one view's Shell, through the daemon: the view's ticket names it. */
export function shellTransport(harness: Harness, ticket: string): EmbedTransport {
  return {
    send: (command) => harness.shellCommand(ticket, command),
    onEvent: (listener) => harness.on('shell', (event) => event.view === ticket && listener(event.event)),
  };
}

/**
 * The channel to a view's Shell (`embedArtifact` over the daemon): `harness`, `ticket` and `url` from `requestView`;
 * `harnessName`: the harness the Shell is told the host is; the callbacks are `embedArtifact`'s. The host draws its
 * own close (`toolbar`) and has its own way between artifacts (`switcher`: no "Switch artifact", no "All artifacts").
 */
export function connectShell({
  harness,
  ticket,
  url,
  harnessName,
  ...callbacks
}: { harness: Harness; ticket: string; url: string; harnessName: string } & Omit<EmbedArtifactOptions, 'url' | 'harness'>) {
  return embedArtifact(shellTransport(harness, ticket), {
    url,
    harness: harnessName,
    toolbar: true,
    switcher: true,
    theme: themeOf(),
    ...callbacks,
  });
}

/** The addresses of the frames around `frame`, nearest first (none when Electron gives no frame). */
function framersOf(frame: WebFrameMain | null | undefined) {
  const framers: string[] = [];
  try {
    for (let parent = frame?.parent; parent; parent = parent.parent) framers.push(parent.url);
  } catch {
    // A frame already gone: what was read stands.
  }
  return framers;
}

/**
 * A subframe goes only where `allowed` lets it: when it starts (`will-frame-navigate`) and at each server redirect on
 * the way (`will-redirect`), so an allowed address cannot answer 302 with one that is not. `allowed` also hears the
 * addresses of the frames around it, nearest first.
 */
export function guardSubframes(contents: WebContents, allowed: (url: string, framers: string[]) => boolean, log: Log) {
  const check = (event: Electron.Event & { url?: string; isMainFrame?: boolean; frame?: WebFrameMain | null }, legacyUrl?: string) => {
    if (event.isMainFrame !== false) return;
    const url = event.url ?? legacyUrl ?? '';
    if (allowed(url, framersOf(event.frame))) return;
    event.preventDefault();
    log(`blocked frame navigation to ${url}`);
  };
  contents.on('will-frame-navigate', (event) => check(event));
  contents.on('will-redirect', (event, legacyUrl) => check(event, legacyUrl));
}

/**
 * The guards of a view of an artifact's local Shell (see `navigation.ts`, `decide`). New windows are never opened.
 *
 * `contents`: the view's; `allowlist`; `id()`: the artifact it shows; `live()`: the view is still the one shown
 * (a redirect of one let go is ignored); `onOther(id)`: another artifact's Shell; `onHome()`: the daemon's home page;
 * `onServer(url, origin)`: the daemon redirected it to the artifact's site (`allowlist.serverOf`); `onSwitched()`: the
 * daemon's page that makes it a local copy leads to the artifact; `external(url)`;
 * `discard()`: a page with unsaved work that asks to stay is let go (the person asked to load it again); `onStayed()`:
 * it was not, and stays; `label`: how the log names the view; `onLoaded(title)`, `onGone(reason)`; `log(line)`.
 */
export function guardArtifactNavigation(
  contents: WebContents,
  { allowlist, id, live, onOther, onHome, onServer, onSwitched, external, discard, onStayed, label, onLoaded, onGone, log }: NavigationOptions,
) {
  const onTop = (event: Electron.Event & { url?: string }, legacyUrl: string) => {
    const url = event.url ?? legacyUrl;
    const verdict = decide(url, { allowlist, current: id() });
    if (verdict.action === 'allow') {
      // The daemon's page is done with the switch, or the person gave it up: the artifact, with a ticket of its own.
      if (!worksLocal(contents.getURL()) || worksLocal(url)) return;
      event.preventDefault();
      if (live()) onSwitched();
      return;
    }
    event.preventDefault();
    if (verdict.action === 'open-tab') onOther(verdict.id);
    else if (verdict.action === 'home') onHome();
    else if (verdict.action === 'external') external(verdict.url);
    else log(`blocked navigation to ${url}`);
  };
  contents.on('will-navigate', onTop);
  contents.on('will-redirect', (event, legacyUrl) => {
    if (event.isMainFrame === false) return;
    // The daemon's redirect of a published artifact to its site: the caller's.
    const url = event.url ?? legacyUrl;
    const origin = allowlist.serverOf(url);
    if (origin && live()) {
      event.preventDefault();
      onServer(url, origin);
      return;
    }
    onTop(event, legacyUrl);
  });
  guardSubframes(contents, (url, framers) => subframeAllowed(url, allowlist, framers), log);
  contents.setWindowOpenHandler(({ url }) => {
    // An address this view is allowed to show stays in the app (a new window is never opened). Anything else is the
    // one external-link exit, which refuses what is not http(s).
    if (allowlist.allows(url)) log(`blocked new window for ${url}`);
    else external(url);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  // A page with unsaved work asks to stay (`beforeunload`): it stays, unless the person asked to load it again.
  contents.on('will-prevent-unload', (event) => {
    if (!discard()) {
      onStayed();
      return log(`${label()}: the page kept itself (unsaved work)`);
    }
    event.preventDefault();
    log(`${label()}: unsaved work let go for the reload asked for`);
  });
  contents.on('did-finish-load', () => onLoaded(contents.getTitle()));
  contents.on('render-process-gone', (_event, details) => onGone(details.reason));
}

/**
 * The guards of a view of a site's page (see `navigation.ts`, `decideServer`). New windows are never opened.
 * `onLocal(id, work)`: this computer's Shell of an artifact, `work` when it is to be a local copy first (the key); `onHome()`; `external(url)`; `log(line)`; the load callbacks
 * `onLoaded()`, `onFailed(description, address)`, `onGone(reason)` (only for loads of `live()` views).
 */
export function guardSiteNavigation(
  contents: WebContents,
  { allowlist, live, onLocal, onHome, external, onSignIn, onLoaded, onFailed, onGone, log }: SiteNavigationOptions,
) {
  // With one sign-in method the site can redirect through /start before the first page commits.
  // Follow only that main-frame redirect chain. A click or a new load starts another chain.
  let signIn: SiteSignIn | null = null;
  let loadingChoices = false;
  contents.on('did-start-navigation', (event) => {
    if (event.isMainFrame) signIn = siteSignIn(event.url, allowlist);
  });
  const onTop = (event: Electron.Event, url: string, redirect: boolean) => {
    const verdict = decideServer(url, { allowlist });
    if (verdict.action === 'allow') {
      if (redirect) signIn = siteSignIn(url, allowlist, signIn);
      return;
    }
    event.preventDefault();
    if (verdict.action === 'open-tab') onLocal(verdict.id, verdict.work);
    else if (verdict.action === 'home') onHome();
    else if (verdict.action === 'external') {
      if (!live()) return;
      if (!redirect || !signIn || !allowlist.serverOf(signIn.browser)) return external(verdict.url);
      if (loadingChoices) return; // A site ignoring choose=1 must not start another round.
      const pending = signIn;
      const hadPage = !!contents.getURL();
      if (onSignIn) {
        onSignIn(pending, {
          manual: hadPage,
          onSignedIn: (target) => {
            if (!live() || contents.isDestroyed()) return;
            const fallback =
              target && target.startsWith('/') && !target.startsWith('//') && !/[\\\u0000-\u001f\u007f]/.test(target)
                ? target
                : '/';
            const path = pending.returnTo !== '/' ? pending.returnTo : fallback;
            void contents.loadURL(new URL(path, pending.origin).href).catch(() => {});
          },
        });
      } else {
        external(pending.browser);
      }
      if (hadPage) return onLoaded();
      // The first navigation was cancelled. Show the site's sign-in choices instead of an empty tab.
      loadingChoices = true;
      void contents.loadURL(pending.choose)
        .catch(() => {}) // did-fail-load reports a failed page.
        .finally(() => { loadingChoices = false; });
    } else log(`blocked navigation to ${url}`);
  };
  contents.on('will-navigate', (event) => onTop(event, event.url, false));
  contents.on('will-redirect', (event) => {
    if (event.isMainFrame) onTop(event, event.url, true);
  });
  guardSubframes(contents, (url) => serverSubframeAllowed(url, allowlist), log);
  contents.setWindowOpenHandler(({ url }) => {
    external(url);
    return { action: 'deny' };
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('did-finish-load', () => {
    if (live()) onLoaded();
  });
  contents.on('did-fail-load', (_event, code, description, address, isMainFrame) => {
    // -3: aborted (a navigation this app stopped, or the next one started).
    if (!isMainFrame || code === -3 || !live()) return;
    onFailed(description || code, address);
  });
  contents.on('render-process-gone', (_event, details) => onGone(details.reason));
}
