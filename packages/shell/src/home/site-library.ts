/**
 * A site's home page lists the library with the library page (`@openartifactsai/library-page`, as the daemon's own
 * home page, DSH and Desktop do), in its Artifacts tab: {@link siteApi} is the page's routes over the site's Library
 * API (artifacts with the person's role and the folder each is in; the folders, shared ones among them, for a person
 * who is signed in), {@link siteHost} what the page asks of the home page (opening an artifact, a folder's link, its
 * Share dialog), and {@link siteWords} the page's words where a site says something else (the trash).
 *
 * Nothing here touches the DOM when imported, so the tests run it in Node.
 */
import type { PageApi, PageHost } from '@openartifactsai/library-page';
import { deleteAnswer, folderList, pageView, RouteError, type PageArtifact, type PageFolder } from '@openartifactsai/library-page/library';
import { en, zh, fill, type Key } from '@openartifactsai/library-page/words';
import { LIBRARY_ROUTES, type ArtifactView, type FolderView, type HomeToHost, type LibraryEvent } from '@openartifactsai/protocol';
import type { MessageKey } from '../lib/i18n.ts';
import type { HomeHost } from './host.ts';
import { pathOfFolder } from './folder-address.ts';
import { libraryCall, routeUrl } from './library/page.ts';
import { forHost } from './model.ts';

/**
 * An artifact of the site's list in the page's shape. A site keeps no "last opened": the page's Opened (its sort, the
 * time a card says) is when it last changed, as the site's list always said.
 */
export function siteArtifact(a: Partial<ArtifactView>): PageArtifact {
  return pageView({ ...a, openedAt: a.openedAt ?? a.contentAt ?? a.updatedAt ?? a.createdAt ?? null }, '');
}

/** The library events the page reads its list again for: the artifacts, and the folders. */
export const SITE_LIST_EVENTS: ReadonlySet<LibraryEvent['type']> = new Set(['artifacts/changed', 'folders/changed']);

/** What {@link siteApi} needs; replaceable in tests. */
export interface SiteApiOptions {
  fetcher?: typeof fetch;
  /** The app that frames the home page (null: none): the list keeps what its hello asks for. */
  app?: () => Pick<HomeHost, 'library'> | null;
  /** The person is signed in: the site keeps folders for them (`GET folders` answers 401 to anyone else). */
  folders: boolean;
  /** The site's library events (`subscribeLibraryEvents`); returns a stop. None: the list is read on its own only. */
  events?: (onEvent: (event: LibraryEvent) => void) => () => void;
}

/** The folder a `folders.create` or `folders.update` answers, in the page's shape. */
function folderOf(answer: { folder?: FolderView }): PageFolder {
  const folder = folderList({ folders: answer.folder ? [answer.folder] : [] }).folders[0];
  if (!folder) throw new RouteError('The site answered no folder.');
  return folder;
}

/**
 * The page's routes over the site's Library API (same-origin, JSON). A site makes no artifact from the home page (it
 * has its Upload), takes no thumbnail and opens nothing in a session: an artifact opens at its Shell's address. A
 * refusal throws a `RouteError` with the site's code, and with the error body's `preview` for a move that changes who
 * can open something (`move_preview_required`, `move_preview_stale`).
 */
export function siteApi(options: SiteApiOptions): PageApi {
  const fetcher = options.fetcher ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const get = <T>(name: string, query?: Record<string, string>) => libraryCall<T>(fetcher, name, query ? { query } : undefined);
  const post = <T>(name: string, body: unknown) => libraryCall<T>(fetcher, name, { body });
  /** The last list, by id: what opening one says to an app that shows artifacts. */
  let listed = new Map<string, PageArtifact>();
  return {
    async list() {
      const answer = await get<{ artifacts?: ArtifactView[] }>(LIBRARY_ROUTES.artifacts);
      // No type tiles: a site's home page makes nothing of a type (its Upload brings artifacts in).
      const artifacts = forHost(answer.artifacts ?? [], options.app?.()?.library ?? null).map(siteArtifact);
      listed = new Map(artifacts.map((a) => [a.id, a]));
      return { artifacts, types: [] };
    },
    async open(id) {
      const artifact = listed.get(id);
      return { url: `/a/${encodeURIComponent(id)}`, sessionId: '', title: artifact?.title ?? '' };
    },
    preview: async () => null,
    update: async (id, patch) => siteArtifact(await post<ArtifactView>(LIBRARY_ROUTES.update, { id, ...patch })),
    // To the trash: Undo (and Trash) brings it back.
    remove: async (id) => deleteAnswer(await post<{ deleted?: string; folderKept?: string }>(LIBRARY_ROUTES.delete, { id }), id),
    restore: async (trash) => siteArtifact(await post<ArtifactView>(LIBRARY_ROUTES.restore, { id: trash })),
    saveThumbnail: async () => null,
    thumbnailUrl: (id, version) => routeUrl(LIBRARY_ROUTES.thumbnail, { id, v: version }),
    ...(options.folders
      ? {
          folders: {
            list: async () => folderList(await get<{ folders?: FolderView[] }>(LIBRARY_ROUTES.folders)),
            create: async (name, parentId) => folderOf(await post<{ folder?: FolderView }>(LIBRARY_ROUTES.foldersCreate, { name, parentId })),
            update: async (id, patch, etag) => folderOf(await post<{ folder?: FolderView }>(LIBRARY_ROUTES.foldersUpdate, { id, ...patch, ...(etag ? { etag } : {}) })),
            async remove(id, removeOptions) {
              await post(LIBRARY_ROUTES.foldersDelete, { id, ...(removeOptions?.etag ? { etag: removeOptions.etag } : {}), ...(removeOptions?.contents ? { contents: removeOptions.contents } : {}) });
            },
            async move(what, to, from, moveOptions) {
              await post(LIBRARY_ROUTES.foldersMove, {
                kind: what.kind,
                id: what.id,
                to,
                ...(from !== undefined ? { from } : {}),
                ...(moveOptions?.confirm ? { confirm: moveOptions.confirm } : {}),
              });
            },
          },
        }
      : {}),
    events(onEvent) {
      if (!options.events) return null;
      return options.events((event) => {
        if (SITE_LIST_EVENTS.has(event.type)) onEvent();
      });
    },
  };
}

/** What {@link siteHost} needs from the home page; replaceable in tests. */
export interface SiteHostEnv {
  /** The site's own address (`HomeBoot.cloud.appOrigin`): a folder's link is on it. */
  appOrigin: string;
  /** The app that frames the home page now (null: none). */
  app(): HomeHost | null;
  /** Sends the app a message (the home page's `toHost`). */
  toApp(message: HomeToHost): void;
  /** Goes to an address in the page's own place. */
  navigate(url: string): void;
  copy(text: string): Promise<void>;
  visible(): boolean;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** An artifact's type, from the page's list ('' when it is not there). */
  typeOf(id: string): string;
  /** Opens the folder's Share dialog; none: the person has no folders here (signed out). */
  shareFolder?(folder: PageFolder): void;
}

/**
 * The page's {@link PageHost} on a site: it starts no session and makes no artifact here (the home page's Upload
 * does), so the page's New offers folders only. An artifact opens in the app that frames the home page when it shows
 * artifacts, else at its Shell's address in the page's place. A folder's link is its page on the site (`/f/<id>`).
 */
export function siteHost(env: SiteHostEnv): PageHost {
  return {
    canCreate: () => false,
    create: () => {},
    folderLink: (id) => `${env.appOrigin}${pathOfFolder(id)}`,
    ...(env.shareFolder ? { shareFolder: (folder: PageFolder) => env.shareFolder!(folder) } : {}),
    away: () => false,
    pendingWindow: () => null,
    async show(answer) {
      const app = env.app();
      const id = /\/a\/([^/?#]+)/.exec(answer.url)?.[1];
      if (app?.caps.artifacts && id) {
        const artifact = decodeURIComponent(id);
        env.toApp({ openArtifacts: 'open_artifact', url: new URL(answer.url, env.appOrigin).href, id: artifact, title: answer.title, type: env.typeOf(artifact) });
      } else env.navigate(answer.url);
      return { sessionGone: false };
    },
    copy: (text) => env.copy(text),
    visible: () => env.visible(),
    storage: env.storage,
  };
}

/** The library page's words a site says otherwise, and the home page's words it says them with. */
export const SITE_WORDS: Readonly<Partial<Record<Key, MessageKey>>> = Object.freeze({
  // Deleting moves it to the site's trash (restored from Trash, or Undo).
  'action.delete': 'moveToTrash',
  'delete.title': 'siteTrashTitle',
  'delete.moves': 'siteTrashBody',
  'delete.confirm': 'moveToTrash',
  'toast.deleted': 'movedToTrash',
  'empty.body': 'noArtifactsCloud',
});

/**
 * The library page's translator on a site: its own words in the page's language (`chinese`), the ones in
 * {@link SITE_WORDS} in the home page's (`home`).
 */
export function siteWords(chinese: boolean, home: (key: MessageKey, vars?: Record<string, string>) => string): (key: string, params?: Record<string, string>) => string {
  const words = (chinese ? zh : en) as Record<string, string | undefined>;
  return (key, params) => {
    const site = (SITE_WORDS as Record<string, MessageKey | undefined>)[key];
    if (site) return home(site, params);
    const text = words[key];
    return text === undefined ? key : fill(text, params);
  };
}
