import type { PageArtifact, PageFolder } from '@openartifactsai/library-page';
import type { ArtifactAction, ArtifactMenu, DialogProps, InstallApp, WindowProps, WordsProps } from './types.ts';
// The sidebar: the window's controls (room for the macOS window buttons, collapse, back, forward), New, Search, the
// library, Templates (the library page's Templates view), the pinned folders and artifacts, the artifacts changed last,
// and at the bottom Agent plugins (the home tab's page of that name, with a dot while something there can be updated)
// above Settings. Its lists are the home page's store: they follow every change the page sees (made, renamed, pinned,
// moved, deleted), at once.
import { ArtifactsIcon, TypeIcon, folderLabel, typeStyle, usePage } from '@openartifactsai/library-page';
import { compareFolders } from '@openartifactsai/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AgentsIcon, BackIcon, ChevronIcon, FolderIcon, ForwardIcon, PlusIcon, SearchIcon, SettingsIcon, SidebarIcon, TemplatesIcon } from './icons.tsx';
import { SidebarUpdateButton } from './AppUpdate.tsx';

/**
 * How many of the artifacts changed last the sidebar lists: in practice all of them (the lists scroll under New,
 * Search, Library and Templates); the cap only keeps a very large library's sidebar light.
 */
export const RECENT_MAX = 500;

const latest = (key: 'openedAt' | 'updatedAt') => (a: PageArtifact, b: PageArtifact) => (b[key] || '').localeCompare(a[key] || '');

/** The window's controls: collapse or expand the sidebar, back, forward. Also at the tab bar's start when collapsed. */
export function WindowControls({ t, state, platform }: WindowProps) {
  const desktop = window.desktop;
  const collapsed = !!state.sidebarCollapsed;
  return (
    <div className="window-controls">
      {platform === 'darwin' && <span className="traffic-room" aria-hidden="true" />}
      <button
        type="button"
        className="icon-button"
        data-testid="toggle-sidebar"
        aria-label={t(collapsed ? 'sidebar.expand' : 'sidebar.collapse')}
        title={t(collapsed ? 'sidebar.expand' : 'sidebar.collapse')}
        aria-expanded={!collapsed}
        onClick={() => void desktop.setSidebarCollapsed(!collapsed)}
      >
        <SidebarIcon />
      </button>
      <button
        type="button"
        className="icon-button"
        data-testid="back"
        aria-label={t('nav.back')}
        title={t('nav.back')}
        disabled={!state.canBack}
        onClick={() => void desktop.back()}
      >
        <BackIcon />
      </button>
      <button
        type="button"
        className="icon-button"
        data-testid="forward"
        aria-label={t('nav.forward')}
        title={t('nav.forward')}
        disabled={!state.canForward}
        onClick={() => void desktop.forward()}
      >
        <ForwardIcon />
      </button>
    </div>
  );
}

/** The width of the sidebar's right-click menu (CSS `.row-menu`); it stays inside the sidebar, off the artifact's view. */
const MENU_WIDTH = 200;

/**
 * A row's right-click menu: Open, Show in Finder, Move files to…, Install as App… (an artifact's view would be drawn
 * over a menu past the sidebar).
 */
function RowMenu({ t, menu, onClose, artifactDo, onInstallApp }: DialogProps & { menu: ArtifactMenu; artifactDo: ArtifactAction; onInstallApp: InstallApp }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('button')?.focus();
    const away = (event: MouseEvent) => {
      if (!box.current?.contains(event.target instanceof Node ? event.target : null)) onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', away, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', away, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);
  const item = (testid: string, label: string, run: () => void) => (
    <button
      type="button"
      role="menuitem"
      className="row-menu-item"
      data-testid={testid}
      onClick={() => {
        onClose();
        run();
      }}
    >
      {label}
    </button>
  );
  const sidebar = box.current?.parentElement?.getBoundingClientRect();
  const left = Math.max(4, Math.min(menu.x, (sidebar?.width ?? 240) - MENU_WIDTH - 4));
  const top = Math.max(4, Math.min(menu.y, window.innerHeight - 160));
  return (
    <div
      ref={box}
      className="row-menu"
      role="menu"
      aria-label={t('row.menu', { title: menu.title })}
      data-testid="row-menu"
      data-artifact={menu.id}
      style={{ left, top }}
    >
      {item('row-open', t('row.open'), () => void window.desktop.open(menu.id))}
      <div className="row-menu-rule" role="separator" />
      {item('row-reveal', t('card.reveal'), () => artifactDo('reveal', menu.id))}
      {item('row-move', t('card.move'), () => artifactDo('move', menu.id))}
      {onInstallApp && (
        <>
          <div className="row-menu-rule" role="separator" />
          {item('row-install-app', t('menu.installApp'), () => onInstallApp(menu.id, menu.title))}
        </>
      )}
    </div>
  );
}

function ArtifactRow({ artifact, current, t, onMenu }: WordsProps & { artifact: PageArtifact; current: boolean; onMenu(menu: ArtifactMenu): void }) {
  const title = artifact.title || t('nav.untitled');
  return (
    <li>
      <button
        type="button"
        className="nav-row artifact-row"
        data-artifact={artifact.id}
        aria-current={current ? 'page' : undefined}
        // The project it was made for, on a second line: two of one title are told apart.
        title={artifact.project ? `${title}\n${artifact.project}` : title}
        data-project={artifact.project || undefined}
        style={typeStyle(artifact.type)}
        onClick={() => void window.desktop.open(artifact.id)}
        onContextMenu={(event) => {
          event.preventDefault();
          onMenu({ id: artifact.id, title, x: event.clientX, y: event.clientY });
        }}
      >
        <span className="type-glyph">
          <TypeIcon type={artifact.type} size={16} />
        </span>
        <span className="row-title">{title}</span>
      </button>
    </li>
  );
}

/**
 * A pinned library folder: opens the library at it. Its path (the folders it is in) is its tooltip, so two of one
 * name are told apart. No menu: the folder's own is the library page's.
 */
function FolderRow({ folder, current, t, onOpen }: WordsProps & { folder: PageFolder; current: boolean; onOpen(id: string): void }) {
  const name = folderLabel(folder, t);
  const where = folder.path.map((step) => step.name || t('folder.untitled')).join(' / ');
  return (
    <li>
      <button
        type="button"
        className="nav-row folder-row"
        data-folder={folder.id}
        aria-current={current ? 'page' : undefined}
        title={where ? `${name}\n${where}` : name}
        onClick={() => onOpen(folder.id)}
      >
        <span className="folder-glyph">
          <FolderIcon />
        </span>
        <span className="row-title">{name}</span>
      </button>
    </li>
  );
}

export function Sidebar({
  t,
  state,
  platform,
  onNew,
  onSearch,
  onSettings,
  atAgents,
  onAgents,
  onLibrary,
  onTemplates,
  agentsDot,
  appUpdates,
  onUpdate,
  artifactDo,
  onInstallApp,
  onOpenFolder,
}: WindowProps & { onNew(): void; onSearch(): void; onSettings(): void; atAgents: boolean; onAgents(): void; onLibrary(): void; onTemplates(): void; agentsDot: boolean; appUpdates: import('../../src/app-update.ts').AppUpdateView | null;
  onUpdate(): void; artifactDo: ArtifactAction; onInstallApp: InstallApp; onOpenFolder(id: string): void }) {
  const artifacts = usePage((s) => s.artifacts);
  const folders = usePage((s) => s.folders);
  const folderOnScreen = usePage((s) => s.folder);
  const [pinnedOpen, setPinnedOpen] = useState(true);
  const [menu, setMenu] = useState<ArtifactMenu | null>(null);
  const closeMenu = useMemo(() => () => setMenu(null), []);
  const pinned = useMemo(() => artifacts.filter((a) => a.pinned).sort(latest('openedAt')), [artifacts]);
  // Pinned folders first, by name, as the library page puts them; a folder unpinned or deleted leaves with the list.
  const locale = state.look.locale === 'zh' ? 'zh-CN' : 'en';
  const pinnedFolders = useMemo(() => folders.filter((f) => f.pinned).sort((a, b) => compareFolders(a, b, locale)), [folders, locale]);
  const recent = useMemo(
    () =>
      artifacts
        .filter((a) => !a.pinned)
        .sort(latest('updatedAt'))
        .slice(0, RECENT_MAX),
    [artifacts],
  );
  // The home tab shows the library, the settings view, the gallery or the Agent plugins page (`atAgents`): one of the
  // rows is the page in front.
  const inSettings = usePage((s) => s.settings !== null);
  const inTemplates = usePage((s) => s.gallery !== null);
  const closeSettings = usePage((s) => s.closeSettings);
  const closeGallery = usePage((s) => s.closeGallery);
  const openFolder = usePage((s) => s.openFolder);
  const onHome = state.current === 'home';
  const atLibrary = onHome && !inSettings && !inTemplates && !atAgents;
  // The library's row is the page in front unless a pinned folder's row is (the library at that folder).
  const atPinnedFolder = atLibrary && pinnedFolders.some((f) => f.id === folderOnScreen);
  return (
    <nav className="sidebar" aria-label={t('sidebar.label')} data-testid="sidebar">
      <div className="sidebar-top drag">
        <WindowControls t={t} state={state} platform={platform} />
      </div>
      <button type="button" className="nav-row" data-testid="nav-new" onClick={onNew}>
        <PlusIcon />
        {t('nav.new')}
      </button>
      <button type="button" className="nav-row" data-testid="nav-search" onClick={onSearch}>
        <SearchIcon />
        {t('nav.search')}
      </button>
      <button
        type="button"
        className="nav-row"
        data-testid="nav-library"
        aria-current={atLibrary && !atPinnedFolder ? 'page' : undefined}
        onClick={() => {
          // Already in front at a folder: the library's top level. From another tab or page: the library as it was left.
          if (atLibrary) openFolder(null);
          onLibrary();
          closeSettings();
          closeGallery();
          void window.desktop.select('home');
        }}
      >
        <ArtifactsIcon size={16} />
        {t('nav.library')}
      </button>
      <button type="button" className="nav-row" data-testid="nav-templates" aria-current={onHome && inTemplates && !atAgents ? 'page' : undefined} onClick={onTemplates}>
        <TemplatesIcon />
        {t('nav.templates')}
      </button>
      <div className="sidebar-lists">
        {pinned.length + pinnedFolders.length > 0 && (
          <section className="nav-section" data-testid="pinned" aria-label={t('nav.pinned')}>
            <button type="button" className="section-head" aria-expanded={pinnedOpen} onClick={() => setPinnedOpen(!pinnedOpen)}>
              {t('nav.pinned')}
              <ChevronIcon open={pinnedOpen} />
            </button>
            {pinnedOpen && (
              <ul>
                {pinnedFolders.map((f) => (
                  <FolderRow key={f.id} folder={f} current={atLibrary && folderOnScreen === f.id} t={t} onOpen={onOpenFolder} />
                ))}
                {pinned.map((a) => (
                  <ArtifactRow key={a.id} artifact={a} current={state.current === a.id} t={t} onMenu={setMenu} />
                ))}
              </ul>
            )}
          </section>
        )}
        {recent.length > 0 && (
          <section className="nav-section" data-testid="recent" aria-label={t('nav.recent')}>
            <span className="section-head">{t('nav.recent')}</span>
            <ul>
              {recent.map((a) => (
                <ArtifactRow key={a.id} artifact={a} current={state.current === a.id} t={t} onMenu={setMenu} />
              ))}
            </ul>
          </section>
        )}
      </div>
      <div className="sidebar-bottom">
        <button type="button" className="nav-row" data-testid="nav-agents" aria-current={onHome && atAgents ? 'page' : undefined} onClick={onAgents}>
          <AgentsIcon />
          {t('nav.agents')}
          {agentsDot && <span className="nav-dot" data-testid="agents-dot" role="img" aria-label={t('agents.dot')} title={t('agents.dot')} />}
        </button>
        <div className="sidebar-bottom-row">
          <button type="button" className="nav-row" data-testid="nav-settings" aria-current={onHome && inSettings && !atAgents ? 'page' : undefined} onClick={onSettings}>
            <SettingsIcon />
            {t('nav.settings')}
          </button>
          <SidebarUpdateButton t={t} view={appUpdates} onOpen={onUpdate} />
        </div>
      </div>
      {menu && <RowMenu t={t} menu={menu} onClose={closeMenu} artifactDo={artifactDo} onInstallApp={onInstallApp} />}
    </nav>
  );
}
