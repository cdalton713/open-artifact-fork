/**
 * A site's library in its home page's Artifacts tab: the library page (`@openartifactsai/library-page`'s
 * `ArtifactsPage`, as on the daemon's own home page) on the site's Library API (site-library.ts), drawn in the home
 * page's look and kept in step with the address (`/f/<id>` is a folder's page). A person who is signed in has folders
 * (with the shared ones, and a folder's Share dialog); anyone else sees the list only.
 */

import { ArtifactsPage, createPageStore, EMPTY_SESSIONS, EnvProvider, injectStyles, PAGE_CSS, StoreProvider, translator, type PageEnv, type PageFolder } from '@openartifactsai/library-page';
import { useSyncExternalStore } from 'react';
import { subscribeLibraryEvents } from '../../lib/api.ts';
import { copyText } from '../../lib/format.ts';
import { locale, t as homeWords } from '../../lib/i18n.ts';
import { pathFolderAddress, syncFolderAddress } from '../folder-address.ts';
import { homeBoot, toHost } from '../host.ts';
import { siteApi, siteHost, siteWords } from '../site-library.ts';
import { useHome } from '../store.ts';

const t = translator(siteWords(locale === 'zh-CN', homeWords));
const signedIn = !!homeBoot.cloud?.user;

let storage: Storage | null = null;
try {
  storage = typeof localStorage === 'undefined' ? null : localStorage;
} catch {
  // Storage blocked: the layout choice lasts the visit.
}

const api = siteApi({
  folders: signedIn,
  app: () => useHome.getState().host,
  events: (onEvent) => subscribeLibraryEvents(onEvent),
});

/** The site's library page's store: one for the page's life, so a tab change keeps where the person was. */
export const siteStore = createPageStore({
  api,
  t,
  host: siteHost({
    appOrigin: homeBoot.cloud?.appOrigin || location.origin,
    app: () => useHome.getState().host,
    toApp: toHost,
    navigate: (url) => location.assign(url),
    copy: copyText,
    visible: () => document.visibilityState === 'visible',
    storage,
    typeOf: (id) => siteStore.getState().artifacts.find((a) => a.id === id)?.type ?? '',
    ...(signedIn ? { shareFolder: (folder: PageFolder) => useHome.getState().setSharingFolder({ id: folder.id, name: folder.name, ...(folder.role ? { role: folder.role } : {}) }) } : {}),
  }),
});

const env: PageEnv = { t, api, sessions: EMPTY_SESSIONS };

/**
 * The page's tokens from the home page's own (light and dark follow it; cards, menus and dialogs on its surface, the
 * page itself on its canvas), and the page drawn in the tab: it grows with its content in the home page's scroll
 * instead of filling the window, its heading's title gives way to the tab's name, and its notice stays at the bottom
 * of the window.
 */
const SITE_CSS = `
.oa-site{--oa-page-text-primary:var(--open-artifacts-fg);--oa-page-text-secondary:var(--open-artifacts-fg-muted);--oa-page-text-tertiary:var(--open-artifacts-fg-muted);--oa-page-text-caption:var(--open-artifacts-fg-subtle);--oa-page-bg:var(--open-artifacts-surface);--oa-page-hover-bg:var(--open-artifacts-hover);--oa-page-accent:var(--open-artifacts-accent);--oa-page-danger:var(--open-artifacts-danger);--oa-page-success:var(--open-artifacts-success);--oa-page-warning:var(--open-artifacts-warning);--oa-page-border-strong:var(--open-artifacts-line-strong);--oa-page-border:var(--open-artifacts-line);--oa-page-border-floating:var(--open-artifacts-line-strong);--oa-page-skeleton-bg:var(--open-artifacts-surface-2);--oa-page-focus-ring-width:2px;--oa-page-focus-ring-color:var(--open-artifacts-accent);--oa-page-top-clearance:0px}
.oa-site .oa-page{height:auto;overflow:visible;background:transparent}
.oa-site .oa-scroll{overflow:visible;scrollbar-gutter:auto}
.oa-site .oa-content{max-width:none;padding:0 0 24px}
.oa-site .oa-heading{padding-top:0;margin-bottom:16px}
.oa-site .oa-heading:not(.oa-folder-heading){justify-content:flex-end}
.oa-site .oa-heading:not(.oa-folder-heading) .oa-title{display:none}
.oa-site .oa-heading h1{font-size:22px;line-height:30px}
.oa-site .oa-toast{position:fixed}
`;

injectStyles('open-artifacts-site/library.css', PAGE_CSS + SITE_CSS);

const dark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
const subscribeTheme = (listener: () => void): (() => void) => {
  dark?.addEventListener('change', listener);
  return () => dark?.removeEventListener('change', listener);
};
const readTheme = (): 'light' | 'dark' => (dark?.matches ? 'dark' : 'light');

/**
 * Starts what the page keeps up while it is open: the folder in the address (`/f/<id>`, the boot's folder first), the
 * Artifacts tab when the address names a folder, and the list read again when the app that frames the page asks for
 * other artifacts. Returns a stop.
 */
export function startSiteLibrary(): () => void {
  const stops: (() => void)[] = [];
  if (signedIn) {
    const boot = homeBoot.folderPage?.id;
    if (boot) siteStore.getState().openFolder(boot);
    stops.push(syncFolderAddress(siteStore, pathFolderAddress(window)));
    // A folder's page is in the Artifacts tab (Back to `/f/<id>` from the Trash, say).
    stops.push(
      siteStore.subscribe((state, previous) => {
        if (state.folder !== null && state.folder !== previous.folder && useHome.getState().cloudTab !== 'artifacts') useHome.getState().setCloudTab('artifacts');
      }),
    );
  }
  stops.push(
    useHome.subscribe((state, previous) => {
      if (JSON.stringify(state.host?.library ?? null) !== JSON.stringify(previous.host?.library ?? null)) void siteStore.getState().reload();
    }),
  );
  return () => {
    for (const stop of stops) stop();
  };
}

/** The library page in the Artifacts tab. */
export function SiteLibrary() {
  const theme = useSyncExternalStore(subscribeTheme, readTheme, readTheme);
  return (
    <div className="oa-site" data-site-library="">
      <EnvProvider env={env}>
        <StoreProvider store={siteStore}>
          <ArtifactsPage canCreate={false} createSession={false} theme={theme} />
        </StoreProvider>
      </EnvProvider>
    </div>
  );
}
