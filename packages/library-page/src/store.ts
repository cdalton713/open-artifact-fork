/**
 * The page's state: the library list, what the person filters by, what is selected (an open menu or dialog), the
 * notice at the foot of the page, and the live updates that keep the list current. One store per mounted plugin
 * (`createPageStore`), handed to the components through {@link StoreProvider}.
 *
 * Everything that needs the app (opening a session, starting one, the clipboard, taking a thumbnail) comes in as
 * {@link PageHost}, so the store runs, and is tested, without a host.
 */
import { createContext, createElement, useContext, type ReactNode } from 'react';
import { useStore as useZustand } from 'zustand';
import { createStore, type StoreApi } from 'zustand/vanilla';
import type { PageApi, PendingWindow } from './api.ts';
import { NO_FILTERS, type Filters } from './filters.ts';
import type { Translate } from './i18n.ts';
import { importFailure, sharedLinkIn } from './import-link.ts';
import type { ImportedArtifact, OpenAnswer, PageArtifact, TypeTile } from './library/routes.ts';
import type { CollectionsLibraryEvent, CollectionView } from '@openartifactsai/protocol';

/** Where the list stands. */
export type LoadStatus = 'loading' | 'ready' | 'error';
/** Cards or rows. */
export type Layout = 'grid' | 'list';

/** A notice at the foot of the page: a link copied, a delete with its undo, or what went wrong. */
export interface Toast {
  id: number;
  message: string;
  kind: 'info' | 'error';
  /** The trash entry Undo puts back. */
  undo?: string;
}

/** The dialog open over the page, for one artifact. */
export interface DialogState {
  /** `collect`: Add to collection… */
  kind: 'rename' | 'delete' | 'collect';
  id: string;
}

/**
 * The dialog that imports an artifact from its link: the link as typed, why the last try failed, and once a copy that
 * left something out is made, the copy and what it left out.
 */
export interface ImportDialogState {
  link: string;
  /** The page's words for the last failure, while the dialog stayed open; '' before any. */
  error: string;
  /**
   * The copy made, while the dialog says what it left out (the daemon's sentences) before the person opens it: on the
   * daemon's own page opening goes to the copy's page, where no notice would be seen. Left out until then.
   */
  done?: { artifact: PageArtifact; notes: readonly string[] };
}

/** What the store holds. */
export interface PageState {
  status: LoadStatus;
  artifacts: PageArtifact[];
  /** The types a new session can make one of. */
  types: TypeTile[];
  error: string;
  /** The artifact being opened. */
  opening: string | null;
  toast: Toast | null;
  filters: Filters;
  query: string;
  layout: Layout;
  /** The artifact whose actions menu is open. */
  menuFor: string | null;
  dialog: DialogState | null;
  /** The import-from-a-link dialog, while it is open. */
  importDialog: ImportDialogState | null;
  /** A copy from a link is being made. It goes on when the dialog closes; one at a time. */
  importing: boolean;
  /** The library's events are coming in. */
  live: boolean;
  /** Counts the host's asks to put the keyboard in the search box ({@link PageActions.focusSearch}); 0 before any. */
  searchFocus: number;
  /**
   * The settings section on screen, by id; null: the library. `''` until the page names the first section (an
   * {@link PageActions.openSettings} without one).
   */
  settings: string | null;
  /** Counts the library's events, 0 before any: the settings sections read their routes again when it moves. */
  changes: number;
  /**
   * The Collections tab, when it is on screen: `''` the grid of collections, else one collection's id; null: not on
   * screen. The settings view and the Collections tab are never both open.
   */
  collection: string | null;
  /** The person's collections as the daemon's `collections` route last answered (the page reads it); null before any. */
  collectionList: CollectionView[] | null;
  /** Why the collections could not be read the last time ('' when they could). */
  collectionsError: string;
  /** Counts the asks to read the collections again ({@link PageActions.askCollections}); the page reads them when it moves. */
  collectionsAsked: number;
  /**
   * The last collections event of the library's events (`collections/changed`, `collections/progress`), with a count
   * that moves with each: a collection's page reads it again, or takes the progress of a send; null before any.
   */
  collectionEvent: { seq: number; event: CollectionsLibraryEvent } | null;
}


/** A collections event of the library's events, read with care (an older daemon sends none). */
export function collectionEventOf(event: unknown): CollectionsLibraryEvent | null {
  if (!event || typeof event !== 'object') return null;
  const e = event as { type?: unknown; id?: unknown; site?: unknown; progress?: unknown; removed?: unknown };
  if (typeof e.id !== 'string') return null;
  if (e.type === 'collections/changed') return { type: 'collections/changed', id: e.id, ...(e.removed === true ? { removed: true as const } : {}) };
  if (e.type === 'collections/progress' && typeof e.site === 'string' && e.progress && typeof e.progress === 'object')
    return { type: 'collections/progress', id: e.id, site: e.site, progress: e.progress as Extract<CollectionsLibraryEvent, { type: 'collections/progress' }>['progress'] };
  return null;
}

/** What the store does. */
export interface PageActions {
  reload(): Promise<void>;
  setFilters(patch: Partial<Filters>): void;
  clearFilters(): void;
  setQuery(query: string): void;
  /** Shows the search box and puts the keyboard in it: for a host's own search entry (the page draws it at once). */
  focusSearch(): void;
  setLayout(layout: Layout): void;
  setMenuFor(id: string | null): void;
  openDialog(dialog: DialogState): void;
  closeDialog(): void;
  showToast(message: string, kind?: Toast['kind'], undo?: string): void;
  dismissToast(): void;
  /** Opens an artifact's page in its session's Browser; `panel` opens one of the Shell's panels on it (`share`). */
  open(artifact: PageArtifact, panel?: 'share'): Promise<void>;
  /** Opens an artifact at the Shell's share panel. */
  share(artifact: PageArtifact): Promise<void>;
  /** A new session: empty, or one to make an artifact of a type (the host's {@link PageHost.create}). */
  create(typeId?: string): void;
  pin(artifact: PageArtifact, pinned: boolean): Promise<void>;
  rename(artifact: PageArtifact, title: string): Promise<void>;
  copyLink(artifact: PageArtifact): Promise<void>;
  remove(artifact: PageArtifact): Promise<void>;
  undo(trash: string): Promise<void>;
  /** Follow the library's events; the returned function stops. */
  watchEvents(): () => void;
  /** Take the thumbnails the list lacks while the page is on screen; the returned function stops. */
  watchThumbnails(): () => void;
  /** Shows the settings view at a section (by id); without one, at the first. */
  openSettings(section?: string): void;
  /** Back to the library. */
  closeSettings(): void;
  /** Shows the Collections tab: one collection by id, without one the grid. */
  openCollections(id?: string): void;
  /** Back to the library from the Collections tab. */
  closeCollections(): void;
  /** Keeps the collections the page read (`collections`), for the tab, the library's marks and a host's own lists. */
  setCollectionList(list: CollectionView[] | null, error?: string): void;
  /** Asks the page to read the collections again (after a change, or a host's own reason). */
  askCollections(): void;
  /**
   * Opens the import-from-a-link dialog: with the link being copied while a copy runs, else with `link` (a link pasted
   * or dropped on the page), else empty. Needs the host's `PageApi.importLink`.
   */
  openImport(link?: string): void;
  setImportLink(link: string): void;
  /** Closes the dialog; a copy under way goes on, and says how it went in a notice. */
  closeImport(): void;
  /**
   * Makes a copy from the dialog's link. Done: the dialog closes, the list reloads, the copy opens as a card opens it,
   * and a notice says so. Done, but the copy left something out: the list reloads and the dialog stays, saying what
   * (its `done`), until the person opens the copy ({@link PageActions.openImported}) or closes it; when the dialog was
   * closed meanwhile the copy opens and the notice says what. Failed: the dialog says why, or a notice does when the
   * dialog was closed.
   */
  importLink(): Promise<void>;
  /** Opens the copy the dialog says is made (its `done`) as a card opens it, and closes the dialog. */
  openImported(): Promise<void>;
}

/** The store's whole shape. */
export type PageStore = PageState & PageActions;

/** What the store needs from the app. */
export interface PageHost {
  /** The app can start a session from here. */
  canCreate(): boolean;
  /** Starts a session: empty, or one to make an artifact of `type`. */
  create(type?: { id: string; title: string }): void;
  /** The app is open on another device. */
  away(): boolean;
  /** A window opened now, for an address that comes later. */
  pendingWindow(): PendingWindow | null;
  /** Shows an opened artifact: in its session's Browser, else a window. `sessionGone` when its session cannot be shown. */
  show(answer: OpenAnswer, pending: PendingWindow | null): Promise<{ sessionGone: boolean }>;
  copy(text: string): Promise<void>;
  /** Takes a thumbnail of a page; undefined where the app cannot (no desktop Browser). */
  capture?: (url: string, type: string, signal: AbortSignal) => Promise<Uint8Array>;
  /** The page is on screen (a hidden window draws nothing to take a picture of). */
  visible(): boolean;
  /** Where the layout choice is kept between visits. */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

/** What {@link createPageStore} takes. */
export interface PageStoreOptions {
  api: PageApi;
  host: PageHost;
  t: Translate;
  /** How long the list waits after a library event before it reloads, ms. */
  eventDelayMs?: number;
}

const LAYOUT_KEY = 'open-artifacts.view';

/** A URL with one search parameter set; the URL as it is when it does not parse. */
function withParam(url: string, name: string, value: string): string {
  try {
    const at = new URL(url);
    at.searchParams.set(name, value);
    return at.href;
  } catch {
    return url;
  }
}

function readLayout(storage: PageHost['storage']): Layout {
  try {
    return storage?.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

/** The page's store. */
export function createPageStore({ api, host, t, eventDelayMs = 300 }: PageStoreOptions): StoreApi<PageStore> {
  let toastId = 0;
  let loading: Promise<void> | null = null;
  /** Thumbnails tried in this run of the app, whether they worked or not: a page that gives no picture is not tried again and again. */
  const tried = new Set<string>();
  let watching: AbortController | null = null;
  let taking = false;
  /** The link being copied. */
  let copying = '';

  return createStore<PageStore>()((set, get) => {
    const patch = (id: string, change: Partial<PageArtifact>) =>
      set({ artifacts: get().artifacts.map((a) => (a.id === id ? { ...a, ...change } : a)) });
    const failed = (error: unknown) => get().showToast(t('action.failed', { message: (error as Error).message }), 'error');
    /** Whether the artifact's type is installed; says so when it is not. */
    const openable = (a: PageArtifact) => {
      if (a.openable) return true;
      get().showToast(t('open.typeMissing', { type: a.typeTitle || a.type }), 'error');
      return false;
    };

    const pump = () => {
      const capture = host.capture;
      if (taking || watching === null || capture === undefined) return;
      const signal = watching.signal;
      taking = true;
      void (async () => {
        try {
          for (;;) {
            if (signal.aborted || !host.visible()) return;
            const next = get().artifacts.find((a) => !a.picked && a.thumbnail !== a.updatedAt && a.openable && !tried.has(`${a.id}\u0000${a.updatedAt}`));
            if (next === undefined) return;
            tried.add(`${next.id}\u0000${next.updatedAt}`);
            try {
              const url = await api.preview(next.id);
              if (typeof url !== 'string') throw new Error('no address');
              const jpeg = await capture(url, next.type, signal);
              const saved = await api.saveThumbnail(next.id, next.updatedAt, jpeg);
              patch(next.id, { thumbnail: saved ?? next.updatedAt });
            } catch (error) {
              if (!signal.aborted) console.warn(`Open Artifacts page: no thumbnail for ${next.root}:`, error);
            }
          }
        } finally {
          taking = false;
        }
      })();
    };

    return {
      status: 'loading',
      artifacts: [],
      types: [],
      error: '',
      opening: null,
      toast: null,
      filters: NO_FILTERS,
      query: '',
      layout: readLayout(host.storage),
      menuFor: null,
      dialog: null,
      importDialog: null,
      importing: false,
      live: false,
      searchFocus: 0,
      settings: null,
      changes: 0,
      collection: null,
      collectionList: null,
      collectionsError: '',
      collectionsAsked: 0,
      collectionEvent: null,

      reload() {
        if (loading) return loading;
        if (get().artifacts.length === 0) set({ status: 'loading' });
        loading = (async () => {
          try {
            const { artifacts, types } = await api.list();
            set({ status: 'ready', artifacts, types, error: '' });
            pump();
          } catch (error) {
            set({ status: 'error', error: (error as Error).message });
          }
        })().finally(() => {
          loading = null;
        });
        return loading;
      },

      setFilters: (change) => set({ filters: { ...get().filters, ...change } }),
      clearFilters: () => set({ filters: { ...NO_FILTERS, sort: get().filters.sort } }),
      setQuery: (query) => set({ query }),
      focusSearch: () => set({ searchFocus: get().searchFocus + 1 }),
      setLayout(layout) {
        set({ layout });
        try {
          host.storage?.setItem(LAYOUT_KEY, layout);
        } catch {
          // Storage refused: the choice lasts this visit.
        }
      },
      setMenuFor: (menuFor) => set({ menuFor }),
      openDialog: (dialog) => set({ dialog, menuFor: null }),
      closeDialog: () => set({ dialog: null }),
      showToast: (message, kind = 'info', undo) => set({ toast: { id: ++toastId, message, kind, ...(undo ? { undo } : {}) } }),
      dismissToast: () => set({ toast: null }),

      async open(artifact, panel) {
        if (get().opening !== null || !openable(artifact)) return;
        // On another device the page opens in a window of its own: opened now, while the click counts, as starting
        // the page can take longer than a browser lets a page wait to open one.
        const away = host.away();
        const pending = away ? host.pendingWindow() : null;
        if (away && pending === null) return get().showToast(t('open.blocked'), 'error');
        set({ opening: artifact.id, toast: null });
        try {
          const opened = await api.open(artifact.id);
          const answer = panel ? { ...opened, url: withParam(opened.url, 'panel', panel) } : opened;
          const { sessionGone } = await host.show({ ...answer, sessionId: answer.sessionId || artifact.sessionId }, pending);
          set({ opening: null });
          // One of another harness (or of none) has no session of the host's to go back to: only a session gone is news.
          if (sessionGone && (answer.sessionId || artifact.sessionId)) get().showToast(t('open.noSession'));
          void get().reload();
        } catch (error) {
          pending?.close();
          set({ opening: null });
          get().showToast(t('open.failed', { message: (error as Error).message }), 'error');
        }
      },

      share: (artifact) => get().open(artifact, 'share'),

      create(typeId) {
        if (!host.canCreate()) return;
        if (typeId === undefined) return host.create();
        host.create({ id: typeId, title: get().types.find((type) => type.id === typeId)?.title || typeId });
      },

      async pin(artifact, pinned) {
        if (!openable(artifact)) return;
        patch(artifact.id, { pinned });
        try {
          await api.update(artifact.id, { pinned });
        } catch (error) {
          patch(artifact.id, { pinned: artifact.pinned });
          failed(error);
        }
      },

      async rename(artifact, title) {
        const next = title.trim();
        if (!next || next === artifact.title || !openable(artifact)) return;
        patch(artifact.id, { title: next });
        try {
          const saved = await api.update(artifact.id, { title: next });
          if (saved && typeof saved.id === 'string' && saved.id) patch(artifact.id, saved);
        } catch (error) {
          patch(artifact.id, { title: artifact.title });
          failed(error);
        }
      },

      async copyLink(artifact) {
        if (!openable(artifact)) return;
        // From another device there is no link to copy: the Shell's address is this computer's loopback.
        if (host.away()) return get().showToast(t('toast.copyRemote'));
        try {
          await host.copy(artifact.viewUrl);
          get().showToast(t('toast.copied'));
        } catch (error) {
          failed(error);
        }
      },

      async remove(artifact) {
        try {
          const { trash, path } = await api.remove(artifact.id);
          set({ artifacts: get().artifacts.filter((a) => a.id !== artifact.id), dialog: null });
          get().showToast(t(path ? 'toast.removed' : 'toast.deleted', { title: artifact.title }), 'info', trash);
        } catch (error) {
          failed(error);
        }
      },

      async undo(trash) {
        set({ toast: null });
        try {
          await api.restore(trash);
          await get().reload();
        } catch (error) {
          failed(error);
        }
      },

      watchEvents() {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const stop = api.events(
          (event) => {
            // A collection's: its page and the list read it again; the artifacts are not read for it.
            const collection = collectionEventOf(event);
            if (collection) {
              set({ collectionEvent: { seq: (get().collectionEvent?.seq ?? 0) + 1, event: collection }, ...(get().live ? {} : { live: true }) });
              if (collection.type === 'collections/changed') get().askCollections();
              return;
            }
            set({ changes: get().changes + 1, ...(get().live ? {} : { live: true }) });
            clearTimeout(timer);
            timer = setTimeout(() => void get().reload(), eventDelayMs);
          },
          () => set({ live: false }),
        );
        return () => {
          clearTimeout(timer);
          stop?.();
          set({ live: false });
        };
      },

      openSettings: (section) => set({ settings: section ?? '', collection: null, menuFor: null, dialog: null, importDialog: null }),
      closeSettings: () => set({ settings: null }),
      openCollections: (id) => set({ collection: id ?? '', settings: null, menuFor: null, dialog: null, importDialog: null }),
      closeCollections: () => set({ collection: null }),
      setCollectionList: (list, error = '') => set(list === null ? { collectionsError: error } : { collectionList: list, collectionsError: '' }),
      askCollections: () => set({ collectionsAsked: get().collectionsAsked + 1 }),

      openImport(link) {
        if (typeof api.importLink !== 'function') return;
        // While a copy runs the dialog shows that one, its input off: another link waits until it is done. A dialog
        // that said a copy was made starts again.
        set({ importDialog: { link: get().importing ? copying : (link ?? ''), error: '' }, menuFor: null, dialog: null });
      },
      setImportLink(link) {
        // A new link is a new import: the failure and a copy made before are put away.
        if (get().importDialog !== null) set({ importDialog: { link, error: '' } });
      },
      closeImport: () => set({ importDialog: null }),

      async importLink() {
        const link = sharedLinkIn(get().importDialog?.link);
        if (get().importing || link === null || typeof api.importLink !== 'function' || get().importDialog?.done) return;
        copying = link;
        set({ importing: true, importDialog: { ...get().importDialog!, error: '' } });
        let made: ImportedArtifact;
        try {
          made = await api.importLink(link);
        } catch (error) {
          const words = importFailure(error, t, link);
          const open = get().importDialog;
          set({ importing: false, ...(open !== null ? { importDialog: { ...open, error: words } } : {}) });
          if (open === null) get().showToast(words, 'error');
          return;
        }
        const { notes: left = [], ...artifact } = made;
        const open = get().importDialog;
        if (left.length && open !== null) {
          // The dialog says what the copy left out before the copy opens: on the daemon's own page opening leaves the
          // page, and a notice after it would never be seen.
          set({ importing: false, importDialog: { link: open.link, error: '', done: { artifact, notes: left } } });
          await get().reload();
          return;
        }
        set({ importing: false, importDialog: null });
        await get().reload();
        const copy = get().artifacts.find((a) => a.id === artifact.id) ?? artifact;
        await get().open(copy);
        // Opening clears the notice, and says itself when it could not.
        if (get().toast === null) {
          get().showToast(left.length ? t('importLink.doneNotesToast', { title: copy.title, notes: left.join(' ') }) : t('importLink.done', { title: copy.title }));
        }
      },

      async openImported() {
        const done = get().importDialog?.done;
        if (done === undefined) return;
        set({ importDialog: null });
        await get().open(get().artifacts.find((a) => a.id === done.artifact.id) ?? done.artifact);
      },

      watchThumbnails() {
        const controller = new AbortController();
        watching = controller;
        pump();
        return () => {
          controller.abort(new Error('the page closed'));
          if (watching === controller) watching = null;
        };
      },
    };
  });
}

const StoreContext = createContext<StoreApi<PageStore> | null>(null);

/** Hands a page store to the components below. */
export function StoreProvider({ store, children }: { store: StoreApi<PageStore>; children: ReactNode }) {
  return createElement(StoreContext.Provider, { value: store }, children);
}

/** A slice of the page store. */
export function usePage<T>(select: (state: PageStore) => T): T {
  const store = useContext(StoreContext);
  if (store === null) throw new Error('usePage needs a StoreProvider');
  return useZustand(store, select);
}
