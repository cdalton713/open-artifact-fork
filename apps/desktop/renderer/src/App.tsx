import type { PageArtifact } from '@openartifactsai/library-page';
import type { DesktopState } from '../../src/contracts.ts';
import type { TabSnapshot } from '../../src/tabs.ts';
import { errorInfo } from '../../src/errors.ts';
// The window's page: the sidebar, the tab bar, and the home page (the shared `ArtifactsPage`). The home page stays
// mounted while an artifact's tab is in front (its view covers this part of the window), so its list keeps following
// the library and the sidebar keeps showing it. The home tab shows the Agent plugins page in its place while that is open.
import { AddSiteDialog, ArtifactsPage, EMPTY_SESSIONS, EnvProvider, StoreProvider, createPageStore, type AddSiteDone } from '@openartifactsai/library-page';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AgentAppsPage, agentsUpdates, useAgents } from './AgentApps.tsx';
import { InstallAppDialog } from './InstallAppDialog.tsx';
import { NewDialog } from './NewDialog.tsx';
import { ServicePanel, ServiceStatus } from './ServicePanel.tsx';
import { settingsSections, useServers } from './SettingsSections.tsx';
import { openSite, SiteButton, SitePanel, sitesChanged, useSites } from './SiteSwitcher.tsx';
import { updatesWithApp } from '../../src/app-update.ts';
import { AppUpdateDialog, useAppUpdates } from './AppUpdate.tsx';
import { Sidebar } from './Sidebar.tsx';
import { TabBar } from './TabBar.tsx';
import { MissingFolder, UnsavedDialog } from './Unsaved.tsx';
import { createArtifact, pageApi, pageHost, setTypeWords, settingsApi, typeGroups } from './host.ts';
import { appUpdates as pageAppUpdates, runtimeUpdates, useRuntime, useService } from './service.ts';
import { typeName, wordsFor } from './words.ts';

/** The cards' icons for Show in Finder (a folder) and Move files to… (a folder with an arrow), 16×16 paths. */
export const FOLDER_ICON = 'M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7.5Z';
/** The cards' icon for Install as App… (an app's square with an arrow into it), 16×16 paths. */
export const APP_ICON = 'M3.5 3.5h9v9h-9zM8 5.5v4M6.25 7.75 8 9.5l1.75-1.75';
export const MOVE_ICON = 'M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7.5ZM6 9h4.5M9 7.5 10.5 9 9 10.5';

export function App({ initial }: { initial: DesktopState }) {
  const [state, setState] = useState(initial);
  // The new-artifact dialog, with the library folder what it makes is filed in (null: the top level).
  const [newDialog, setNewDialog] = useState<{ into: string | null } | null>(null);
  const dialogOpen = newDialog !== null;
  const [searchWanted, setSearchWanted] = useState(0);
  const [importWanted, setImportWanted] = useState(0);
  const [folderWanted, setFolderWanted] = useState(0);
  // The service panel (`{ ask }`: opened with a question asked).
  const [servicePanel, setServicePanel] = useState<{ ask: 'restart' | 'stop' | null } | null>(null);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  // The site switcher's panel (the default site), and the add-site dialog (from the panel or File ▸ Add Site…).
  const [sitesOpen, setSitesOpen] = useState(false);
  const [addingSite, setAddingSite] = useState(false);
  // "Install as app" of one artifact (`{ id, title }`), and a tab's right-click menu (`{ id, title, x, y }`).
  const [installFor, setInstallFor] = useState<{ id: string; title: string } | null>(null);
  /** A tab's menu, or the list of tabs that do not fit, is open. */
  const [tabPopup, setTabPopup] = useState(false);
  const servers = useServers();
  const sites = useSites(settingsApi);
  const service = useService();
  const runtime = useRuntime();
  const appUpdates = useAppUpdates();
  // Agent plugins (kept here: the sidebar's row has a dot while a plugin or a copy of the skill can be updated), and
  // whether its page is the home tab's (in place of the library and the settings view).
  const agents = useAgents();
  const [agentsDialog, setAgentsDialog] = useState(false);
  const [atAgents, setAtAgents] = useState(false);
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;
  const appUpdatesRef = useRef(appUpdates);
  appUpdatesRef.current = appUpdates;
  const updateListeners = useRef(new Set<() => void>());
  useEffect(() => {
    for (const listener of updateListeners.current) listener();
  }, [runtime, appUpdates]);
  const stateRef = useRef(initial);
  stateRef.current = state;
  const { locale, theme, platform } = state.look;

  // The words of this system too: File Explorer on Windows where macOS says the Finder.
  const t = useMemo(() => wordsFor(locale, platform), [locale, platform]);
  // Before the store's first list: the type names the shared page has no word for are the app's.
  setTypeWords((id, title) => typeName(t, id, title));
  const store = useMemo(
    () =>
      createPageStore({
        api: pageApi,
        host: pageHost({
          openDialog: (into) => setNewDialog({ into }),
          failed: (message) => store.getState().showToast(t('create.failed', { message }), 'error'),
          // Taken off screen, so a tab in front does not matter: an artifact that has none gets its thumbnail all the same.
          visible: () => !!stateRef.current.thumbnails,
        }),
        t,
      }),
    // One store for the window's life; the words are its language's, which does not change while it runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  /** The app update's window; a click also starts the download, or looks for a newer one than the release ready to install. */
  const openUpdate = useCallback(() => {
    setUpdatesOpen(true);
    const update = appUpdatesRef.current;
    if (update && ['available', 'error'].includes(update.phase)) void window.desktop.updates.do('download');
    else if (update?.phase === 'ready' && update.autoCheck) void window.desktop.updates.do('check');
  }, []);
  // One offer, never two. Where the app updates itself (the runtime is a part of it) it is the sidebar's button, and the
  // library only has a dot on its version. Elsewhere it is the runtime's, at the top of the library (the shared page's
  // update panel); "Restart now" is the service's restart, asked first as in the service panel. Until it is known which,
  // nothing is drawn.
  const withApp = updatesWithApp(appUpdates);
  const ownOffer = appUpdates === null || withApp;
  const updates = useMemo(() => {
    const subscribe = (listener: () => void) => {
      updateListeners.current.add(listener);
      return () => void updateListeners.current.delete(listener);
    };
    return ownOffer
      ? pageAppUpdates({ get: () => appUpdatesRef.current, subscribe, t, open: openUpdate })
      : runtimeUpdates({ get: () => runtimeRef.current, subscribe, t, restart: () => setServicePanel({ ask: 'restart' }) });
  }, [t, ownOffer, openUpdate]);
  // The release notes (the main process says whose): read again (a new reader) when another runtime runs.
  const running = runtime?.running ?? null;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const changelog = useMemo(() => (upcoming: boolean) => window.desktop.changelog(upcoming), [running]);
  const env = useMemo(() => ({ t, api: pageApi, sessions: EMPTY_SESSIONS, updates, changelog, settings: settingsApi, openSite, sitesChanged }), [t, updates, changelog]);
  // The sites again when the service comes back (or goes): the button names the default site.
  const readSites = sites.read;
  useEffect(() => {
    void readSites();
  }, [state.service, readSites]);
  // And when the panel opens.
  useEffect(() => {
    if (sitesOpen) void readSites();
  }, [sitesOpen, readSites]);

  useEffect(() => window.desktop.onState(setState), []);
  /** An artifact's title, from the page's store (the newest), else its tab's. */
  const titleOfId = (id: string) =>
    store.getState().artifacts.find((a) => a.id === id)?.title || stateRef.current.tabs.find((tab) => tab.id === id)?.title || id;

  // Settings: the home page's settings view, at `section`, with the home tab brought to the front and the keyboard
  // back on this page (an artifact's view may have had it).
  const openSettings = useCallback(
    (section = 'general') => {
      setAtAgents(false);
      store.getState().openSettings(section);
      void window.desktop.select('home').then(() => window.desktop.focus());
    },
    [store],
  );
  // Agent plugins: its page on the home tab in place of the library, the settings view or the gallery (which give way,
  // so the home tab shows the library after it), brought to the front, with the keyboard back on this page.
  const openAgents = useCallback(() => {
    store.getState().closeSettings();
    store.getState().closeGallery();
    setAtAgents(true);
    void window.desktop.select('home').then(() => window.desktop.focus());
  }, [store]);
  // Templates: the library page's Templates view (its gallery) on the home tab, brought to the front, with the keyboard
  // back on this page; the Agent plugins page and the settings view give way.
  const openTemplates = useCallback(() => {
    setAtAgents(false);
    store.getState().openGallery();
    void window.desktop.select('home').then(() => window.desktop.focus());
  }, [store]);
  // Another tab in front leaves the page: the home tab shows the library or the settings view again.
  useEffect(() => {
    if (state.current !== 'home') setAtAgents(false);
  }, [state.current]);
  // So does the library page opening its settings view, its gallery or another folder by itself.
  useEffect(
    () =>
      store.subscribe((now, before) => {
        if ((now.settings !== null && now.settings !== before.settings) || (now.gallery !== null && now.gallery !== before.gallery) || now.folder !== before.folder)
          setAtAgents(false);
      }),
    [store],
  );
  // An install link (`open-artifacts://install?entry=…`): the home tab's gallery at the entry, its details
  // open. Nothing installs until the person clicks Install there.
  const openGalleryEntry = useCallback(
    (entry: string, install: boolean) => {
      setAtAgents(false);
      store.getState().openGallery(entry, { install });
      void window.desktop.select('home').then(() => window.desktop.focus());
    },
    [store],
  );

  // Import from link (the menu bar's, the tab bar's +): the library comes to the front (out of the settings view too),
  // the keyboard comes back to this page, then the page's own dialog opens over it, its input taking the keyboard (a
  // hidden home page's input could not).
  const importLink = useCallback(() => {
    setAtAgents(false);
    store.getState().closeSettings();
    store.getState().closeGallery();
    void window.desktop.select('home');
    setImportWanted((n) => n + 1);
  }, [store]);
  useEffect(() => {
    if (!importWanted || state.current !== 'home') return;
    void window.desktop.focus().then(() => store.getState().openImport());
    setImportWanted(0);
  }, [importWanted, state.current, store]);

  // The library at a folder (null: its top level), from back and forward: one that is gone since shows the top level.
  // The settings view gives way only when the folder changes, so back to the library from a tab finds it as it was.
  // The Agent plugins page, which back and forward do not keep, always gives way.
  const showFolder = useCallback(
    (id: string | null) => {
      setAtAgents(false);
      const page = store.getState();
      const known = id === null || !page.foldersRead || page.folders.some((folder) => folder.id === id);
      const to = known ? id : null;
      if (to === page.folder) return;
      page.closeSettings();
      page.closeGallery();
      page.openFolder(to);
    },
    [store],
  );
  // A pinned folder in the sidebar: the library comes to the front (out of the settings view too) at that folder.
  const openFolder = useCallback(
    (id: string) => {
      setAtAgents(false);
      store.getState().closeSettings();
      store.getState().closeGallery();
      store.getState().openFolder(id);
      void window.desktop.select('home');
    },
    [store],
  );
  // The folder the library shows is part of the home tab's entry in back and forward: the main process is told.
  useEffect(() => {
    void window.desktop.setHomeFolder(store.getState().folder);
    return store.subscribe((now, before) => {
      if (now.folder !== before.folder) void window.desktop.setHomeFolder(now.folder);
    });
  }, [store]);

  // New folder (the tab bar's + menu): the library comes to the front (out of the settings view too), then the page's
  // own dialog opens over it, making the folder where the library is (a folder's page, or the top level).
  const newFolder = useCallback(() => {
    setAtAgents(false);
    store.getState().closeSettings();
    store.getState().closeGallery();
    void window.desktop.select('home');
    setFolderWanted((n) => n + 1);
  }, [store]);
  useEffect(() => {
    if (!folderWanted || state.current !== 'home') return;
    void window.desktop.focus().then(() => store.getState().openFolderDialog({ kind: 'new', parentId: store.getState().folder }));
    setFolderWanted(0);
  }, [folderWanted, state.current, store]);
  // What the menu bar asks of this page.
  useEffect(
    () =>
      window.desktop.onCommand(({ name, arg }) => {
        if (name === 'settings') openSettings(typeof arg?.section === 'string' && arg.section ? arg.section : 'general');
        else if (name === 'agents') openAgents();
        else if (name === 'new-dialog') setNewDialog({ into: null });
        else if (name === 'import-link') importLink();
        else if (name === 'service') setServicePanel({ ask: null });
        else if (name === 'servers') setSitesOpen(true);
        else if (name === 'add-site') setAddingSite(true);
        else if (name === 'install-app' && typeof arg?.id === 'string') setInstallFor({ id: arg.id, title: titleOfId(arg.id) });
        else if (name === 'toast' && typeof arg?.message === 'string') store.getState().showToast(arg.message, arg.kind === 'error' ? 'error' : 'info');
        else if (name === 'open-folder' && arg && (arg.id === null || typeof arg.id === 'string')) showFolder(arg.id);
        else if (name === 'gallery' && typeof arg?.entry === 'string') openGalleryEntry(arg.entry, arg.install === true);
      }),
    [store, openSettings, openAgents, importLink, showFolder, openGalleryEntry],
  );

  // Show in Finder and Move files to… in each card's More menu (and the sidebar's right-click menu): the main
  // process's. Move files to… moves the artifact's folder on disk; the page's own Move to files it in a library folder.
  const artifactDo = useCallback(
    (act: 'reveal' | 'move' | 'relocate', id: string) =>
      void window.desktop.artifactDo(act, id).then((out) => {
        if (out && out.ok === false) store.getState().showToast(t('action.failed', { message: out.error }), 'error');
      }),
    [store, t],
  );
  const cardActions = useMemo(
    () => [
      { id: 'reveal', label: t('card.reveal'), icon: FOLDER_ICON, run: (artifact: PageArtifact) => artifactDo('reveal', artifact.id) },
      { id: 'move', label: t('card.move'), icon: MOVE_ICON, run: (artifact: PageArtifact) => artifactDo('move', artifact.id) },
      // An artifact becomes an app of its own only on macOS.
      ...(platform === 'darwin'
        ? [
            {
              id: 'install-app',
              label: t('menu.installApp'),
              icon: APP_ICON,
              run: (artifact: PageArtifact) => setInstallFor({ id: artifact.id, title: artifact.title || artifact.id }),
            },
          ]
        : []),
    ],
    [t, artifactDo, platform],
  );

  // The look and the language on the root, for the CSS.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.platform = platform;
    root.lang = locale === 'zh' ? 'zh-CN' : 'en';
  }, [theme, platform, locale]);
  // The page's zoom, for what stands beside something the system draws (the macOS window buttons).
  useEffect(() => document.documentElement.style.setProperty('--page-zoom', String(state.zoom)), [state.zoom]);

  // The window's title follows the tab in front.
  useEffect(() => {
    const tab = state.tabs.find((x) => x.id === state.current);
    const title = tab ? store.getState().artifacts.find((a) => a.id === tab.id)?.title || tab.title : '';
    document.title = title ? `${title} — Open Artifacts` : 'Open Artifacts';
  }, [state, store]);

  // Thumbnails can be taken again once the window is on screen: the list's reload starts them.
  const thumbnails = !!state.thumbnails;
  useEffect(() => {
    if (thumbnails) void store.getState().reload();
  }, [thumbnails, store]);

  // A dialog is drawn over the artifact's view: the view is hidden while one is open (the main process's question
  // about unsaved work too).
  // A tab's menu and the list of tabs that do not fit too: they drop below the tab bar, where the view is.
  // The settings view and the Agent plugins page are the home tab's pages, not dialogs: they need no overlay.
  const overlay = dialogOpen || !!servicePanel || updatesOpen || sitesOpen || addingSite || !!state.ask || !!installFor || tabPopup || agentsDialog;
  useEffect(() => {
    void window.desktop.setOverlay(overlay);
  }, [overlay]);

  // Search: the library comes to the front (out of the settings view too), the keyboard comes back to this page, then
  // the search field takes it.
  const onSearch = useCallback(() => {
    setAtAgents(false);
    store.getState().closeSettings();
    store.getState().closeGallery();
    void window.desktop.select('home');
    setSearchWanted((n) => n + 1);
  }, [store]);
  useEffect(() => {
    if (!searchWanted || state.current !== 'home') return;
    void window.desktop.focus().then(() => store.getState().focusSearch());
    setSearchWanted(0);
  }, [searchWanted, state.current, store]);

  const openDialog = useCallback(() => setNewDialog({ into: null }), []);
  // A type picked from the tab bar's + menu: made with no name, then opened in its tab (as the dialog does).
  const createOfType = useCallback(
    (type: string) =>
      void createArtifact(type).catch((failure: unknown) => store.getState().showToast(t('create.failed', { message: errorInfo(failure).message }), 'error')),
    [store, t],
  );
  const titleOf = (tab: TabSnapshot) => store.getState().artifacts.find((a) => a.id === tab.id)?.title || tab.title || tab.id;
  const installOnMac = useCallback((id: string, title: string) => setInstallFor({ id, title }), []);
  const installApp = platform === 'darwin' ? installOnMac : null;
  // The tabs with work not saved, named in the service panel's restart and stop questions.
  const unsavedNames = state.tabs.filter((tab) => tab.unsaved).map(titleOf);
  const front = state.tabs.find((tab) => tab.id === state.current);
  const frontArtifact = front ? store.getState().artifacts.find((a) => a.id === front.id) : null;
  const groups = useMemo(() => typeGroups(t), [t]);
  const onService = useCallback(() => setServicePanel({ ask: null }), []);
  const onSharing = useCallback(() => openSettings('sharing'), [openSettings]);
  const sections = useMemo(
    () => settingsSections({ t, settings: state.settings, service, runtime, appUpdates, servers, sites: sites.view, onService, onSharing }),
    [t, state.settings, service, runtime, appUpdates, servers, sites.view, onService, onSharing],
  );
  // The add dialog's end, said as Settings → Sharing says it.
  const siteAdded = useCallback(
    (done: AddSiteDone) => {
      setAddingSite(false);
      const name = sites.view?.sites.find((site) => site.id === done.site)?.name ?? done.site;
      const page = store.getState();
      if (done.defaultError !== undefined) page.showToast(t(done.kind === 'added' ? 'sharingAddedNoDefault' : 'sharingSignedInNoDefault', { name, error: done.defaultError }), 'error');
      else if (done.madeDefault) page.showToast(t(done.kind === 'added' ? 'sharingAddedDefault' : 'sharingSignedInDefault', { name }));
      else page.showToast(done.kind === 'added' ? t('sharingAdded', { name }) : t('sharingSignedIn'));
    },
    [sites.view, store, t],
  );
  const collapsed = !!state.sidebarCollapsed;

  return (
    <EnvProvider env={env}>
      <StoreProvider store={store}>
        <div className="window" data-sidebar={collapsed ? 'collapsed' : 'open'}>
          {!collapsed && (
            <Sidebar
              t={t}
              state={state}
              platform={platform}
              onNew={openDialog}
              onSearch={onSearch}
              onSettings={() => openSettings('general')}
              atAgents={atAgents}
              onAgents={openAgents}
              onLibrary={() => setAtAgents(false)}
              onTemplates={openTemplates}
              agentsDot={agentsUpdates(agents) > 0}
              appUpdates={appUpdates}
              onUpdate={openUpdate}
              artifactDo={artifactDo}
              onInstallApp={installApp}
              onOpenFolder={openFolder}
            />
          )}
          <div className="main">
            <TabBar
              t={t}
              state={state}
              platform={platform}
              onCreate={createOfType}
              onImport={importLink}
              onNewFolder={newFolder}
              onInstallApp={installApp}
              onPopupChange={setTabPopup}
            />
            <main className="content" data-testid="home" hidden={state.current !== 'home' || atAgents}>
              <ArtifactsPage
                canCreate
                theme={theme}
                platform={platform}
                searchButton={false}
                // The page's own New (its types, New folder, Import from link): what it makes goes where the library
                // is, a folder's page or the top level. The sidebar and the tab bar have theirs too.
                createSession={false}
                typeGroups={groups}
                headingTools={
                  <>
                    <SiteButton t={t} view={sites.view} onOpen={() => setSitesOpen(true)} />
                    <ServiceStatus t={t} service={service} onOpen={onService} />
                  </>
                }
                cardActions={cardActions}
                settingsSections={sections}
                pinToSidebar
                gallery
              />
            </main>
            {atAgents && (
              <main className="content" data-testid="agents" hidden={state.current !== 'home'}>
                <AgentAppsPage
                  t={t}
                  agents={agents}
                  theme={theme}
                  platform={platform}
                  tools={<ServiceStatus t={t} service={service} onOpen={onService} />}
                  onDialog={setAgentsDialog}
                />
              </main>
            )}
            {front?.status === 'missing' && (
              <main className="content" data-testid="missing">
                <MissingFolder t={t} tab={front} title={titleOf(front)} type={frontArtifact?.type ?? front.type} />
              </main>
            )}
          </div>
        </div>
        {newDialog && <NewDialog t={t} into={newDialog.into} onClose={() => setNewDialog(null)} />}
        {installFor && <InstallAppDialog key={installFor.id} t={t} artifact={installFor} onClose={() => setInstallFor(null)} />}
        {updatesOpen && <AppUpdateDialog t={t} view={appUpdates} onClose={() => setUpdatesOpen(false)} />}
        {((sitesOpen && !servicePanel) || addingSite) && (
          // The library page's look (its tokens, light or dark) for the approval box and the add dialog drawn here.
          <div className="oa-page site-layer" data-theme={theme} data-platform={platform}>
            {sitesOpen && !servicePanel && (
              <SitePanel
                t={t}
                api={settingsApi}
                view={sites.view}
                readError={sites.error}
                onClose={() => setSitesOpen(false)}
                onAdd={() => setAddingSite(true)}
                onManage={onSharing}
                onChanged={sitesChanged}
              />
            )}
            {addingSite && <AddSiteDialog t={t} onClose={() => setAddingSite(false)} onDone={siteAdded} onChanged={sitesChanged} />}
          </div>
        )}
        {servicePanel && (
          <ServicePanel t={t} service={service} runtime={runtime} withApp={withApp} ask={servicePanel.ask} unsaved={unsavedNames} onClose={() => setServicePanel(null)} />
        )}
        {state.ask && <UnsavedDialog key={state.ask.id} t={t} ask={state.ask} />}
      </StoreProvider>
    </EnvProvider>
  );
}
