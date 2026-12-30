/**
 * A site's home page is the library page (`@openartifactsai/library-page`, as on the daemon's own home page, DSH and
 * Desktop): {@link siteApi} is the page's routes over the site's Library API (artifacts with the person's role and the
 * folder each is in; the folders, shared ones among them, for a person who is signed in), {@link siteHost} what the
 * page asks of the site (opening an artifact, a folder's link, its Share dialog), {@link siteWords} the page's words
 * where a site says something else (its name, the trash), and {@link siteSettings} with {@link siteSections} the
 * Settings tab of a person who is signed in (the site's types, the models of this browser, the trash).
 *
 * Nothing here touches the DOM when imported, so the tests run it in Node.
 */
import type { CardAction, PageApi, PageHost, SettingsApi } from '@openartifactsai/library-page';
import { deleteAnswer, folderList, pageView, RouteError, type PageArtifact, type PageFolder, type SettingsRoute } from '@openartifactsai/library-page/library';
import type { Key } from '@openartifactsai/library-page/words';
import { LIBRARY_ROUTES, type ArtifactView, type FolderView, type HomeToHost, type LibraryEvent } from '@openartifactsai/protocol';
import type { MediaDescribeRequest, MediaDescribeResult, MediaListResponse, MediaSetRequest, MediaTestRequest, MediaTestResult, UsageSummaryResponse } from '@openartifactsai/protocol';
import { loadInChoice } from '../lib/host-language.ts';
import { libraryText, type Locale, type MessageKey } from '../lib/i18n.ts';
import { appLanguage, chosenLanguage, keepLanguage } from '../lib/language.ts';
import type { ModelsApi } from '../lib/models-backend.ts';
import type { HomeHost } from './host.ts';
import { pathOfFolder } from './folder-address.ts';
import { libraryCall, routeUrl } from './library/page.ts';
import { forHost } from './model.ts';

/**
 * An artifact of the site's list in the page's shape. A site keeps no "last opened": the page's Opened (its sort, the
 * time a card says) is when it last changed, as the site's list always said.
 */
export function siteArtifact(a: Partial<ArtifactView>): PageArtifact {
  const page = pageView({ ...a, openedAt: a.openedAt ?? a.contentAt ?? a.updatedAt ?? a.createdAt ?? null }, '');
  // A site's shared flag refers to this site. Only a daemon's older shared flag meant the LAN.
  if (!page.shares) page.shares = a.shared ? [{ site: 'web', sync: 'live', url: null }] : [];
  return page;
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
  /**
   * The site's library events (`subscribeLibraryEvents`); returns a stop. `onOpen`: they came through, for the first time
   * or again. None: the list is read on its own only.
   */
  events?: (onEvent: (event: LibraryEvent) => void, onOpen: () => void) => () => void;
}

/** The folder a `folders.create` or `folders.update` answers, in the page's shape. */
function folderOf(answer: { folder?: FolderView }): PageFolder {
  const folder = folderList({ folders: answer.folder ? [answer.folder] : [] }).folders[0];
  if (!folder) throw new RouteError('The site answered no folder.');
  return folder;
}

/**
 * The page's routes over the site's Library API (same-origin, JSON). A site makes no artifact from the home page (it
 * has its Upload), takes no picture of one (a card shows what its page names) and opens nothing in a session: an
 * artifact opens at its Shell's address. A refusal throws a `RouteError` with the site's code, and with the error
 * body's `preview` for a move that changes who can open something (`move_preview_required`, `move_preview_stale`).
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
    designDefault: async (id, on) => void (await post(LIBRARY_ROUTES.designSystemsDefault, { id, level: 'you', on })),
    saveThumbnail: async () => null,
    thumbnailUrl: (id, version, scheme) => routeUrl(LIBRARY_ROUTES.thumbnail, { id, v: version, ...(scheme ? { scheme } : {}) }),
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
      return options.events(
        (event) => {
          if (SITE_LIST_EVENTS.has(event.type)) onEvent();
        },
        // What changed after the list was read and before the events came through was told to nobody.
        () => onEvent(),
      );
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
    async show(answer, _pending, from) {
      const app = env.app();
      const id = /\/a\/([^/?#]+)/.exec(answer.url)?.[1];
      if (app?.caps.artifacts && id) {
        const artifact = decodeURIComponent(id);
        env.toApp({ openArtifacts: 'open_artifact', url: new URL(answer.url, env.appOrigin).href, id: artifact, title: answer.title, type: env.typeOf(artifact) });
      } else if (from && id && !app) {
        // The reading view keeps the folder's tree. The card's Share action can request its panel here too.
        const at = new URL(answer.url, env.appOrigin);
        env.navigate(`${pathOfFolder(from)}/${id}${at.search}${at.hash}`);
      } else env.navigate(answer.url);
      return { sessionGone: false };
    },
    copy: (text) => env.copy(text),
    visible: () => env.visible(),
    storage: env.storage,
  };
}

/** What {@link keepCopyAction} needs; replaceable in tests. */
export interface KeepCopyEnv {
  /** The site's own address (`https://<host>`). */
  appOrigin: string;
  t: (key: MessageKey, vars?: Record<string, string>) => string;
  copy(text: string): Promise<void>;
  say(message: string, kind?: 'info' | 'error'): void;
}

/**
 * "Keep a copy on your computer" on the card of somebody else's artifact that the person may edit: a copy there syncs
 * with this site. A site's page reaches no computer, so it copies the artifact's address and says where to paste it.
 */
export function keepCopyAction({ appOrigin, t, copy, say }: KeepCopyEnv): CardAction {
  return {
    id: 'keep-copy',
    label: t('keepCopy'),
    // A laptop.
    icon: 'M4 3.5h8a1 1 0 0 1 1 1v5.25H3V4.5a1 1 0 0 1 1-1ZM1.75 12.25h12.5',
    for: (artifact) => artifact.role === 'editor',
    run: (artifact) =>
      void copy(`${appOrigin}/a/${artifact.id}`).then(
        () => say(t('keepCopySaid', { title: artifact.title })),
        (error: unknown) => say(error instanceof Error ? error.message : String(error), 'error'),
      ),
  };
}

/** The library page's words a site says otherwise, and the home page's words it says them with. */
export const SITE_WORDS: Readonly<Partial<Record<Key, MessageKey>>> = Object.freeze({
  // Deleting moves it to the site's trash (restored from Trash, or Undo).
  'action.delete': 'moveToTrash',
  'site.web': 'siteHere',
  'action.copy': 'copyAddress',
  'delete.title': 'siteTrashTitle',
  'delete.moves': 'siteTrashBody',
  'delete.confirm': 'moveToTrash',
  'toast.deleted': 'movedToTrash',
  'pick.deleteTitle': 'siteTrashManyTitle',
  'pick.deleteMoves': 'siteTrashManyBody',
  'pick.deleted': 'movedManyToTrash',
  'pick.deletedSome': 'movedSomeToTrash',
  'empty.body': 'noArtifactsCloud',
});

/**
 * The library page's translator on a site: its own words in the page's language, the ones in
 * {@link SITE_WORDS} in the home page's (`home`), and the site's name (`brand`, its plugins') as the page's title.
 */
export function siteWords(
  locale: Locale,
  home: (key: MessageKey, vars?: Record<string, string>) => string,
  brand?: string,
): (key: string, params?: Record<string, string>) => string {
  return (key, params) => {
    if (key === 'title' && brand) return brand;
    const site = (SITE_WORDS as Record<string, MessageKey | undefined>)[key];
    return site ? home(site, params) : libraryText(locale, key, params);
  };
}

/** The model routes the settings view reaches on a site: this browser's (`models-backend.ts`'s `models`). */
export type SiteModelRoutes = Pick<ModelsApi, 'modelsList' | 'modelsSet' | 'modelsRemove' | 'modelsTest' | 'grantsList' | 'grantsRevoke' | 'usageSummary'>;

/** The media routes the settings view reaches on a site whose pages make media: this browser's (`media-backend.ts`). */
export interface SiteMediaRoutes {
  mediaList(): Promise<MediaListResponse>;
  mediaSet(request: MediaSetRequest & { tabOnly?: boolean }): Promise<MediaListResponse>;
  mediaRemove(name: string): Promise<MediaListResponse>;
  mediaTest(request: MediaTestRequest): Promise<MediaTestResult>;
  mediaDescribe(request: MediaDescribeRequest): Promise<MediaDescribeResult>;
  usageSummary(artifactId?: string): Promise<UsageSummaryResponse>;
}

/**
 * The settings view's routes on a site. With `models` (a site whose `sample` the viewer's own key answers) the
 * Models, Access & limits and Usage sections read and write this browser's keys, permissions and usage through them,
 * and say the keys are kept here (`browserKeys`). With `media` (a site whose pages make media) Settings → Models'
 * media part reads and writes this browser's media sources (`browserMedia`; the media part alone, and Usage from it,
 * without `models`). A site lists no types of this computer: `types` answers none, so a type's allowance is named by
 * its id. Every other route is refused: no section that calls one is shown on a site.
 */
export function siteSettings(models: SiteModelRoutes | null, endpoints?: readonly string[], media: SiteMediaRoutes | null = null): SettingsApi {
  const refuse = (route: string) => Promise.reject(new Error(`${route} is not offered on a site.`));
  // The choice of language is this browser's: every page of the site reads it there.
  const language: NonNullable<SettingsApi['language']> = {
    current: chosenLanguage(),
    async choose(choice) {
      keepLanguage(choice);
      loadInChoice();
    },
  };
  return {
    // As on the daemon's page: none while an app says its own.
    get language() {
      return appLanguage() === null ? language : undefined;
    },
    ...(models || media ? { browserKeys: endpoints?.length ? { endpoints } : {} } : {}),
    ...(media ? { browserMedia: models ? {} : { only: true } } : {}),
    call<T>(route: SettingsRoute, init?: { query?: Record<string, string>; body?: unknown }): Promise<T> {
      const body = (init?.body ?? {}) as Record<string, unknown>;
      const id = init?.query?.id;
      const forMedia = media ? siteMediaAnswer(media, route, body, id, !models) : null;
      if (forMedia) return forMedia as Promise<T>;
      if (!models) return refuse(route);
      const answer = ((): Promise<unknown> | null => {
        switch (route) {
          case 'models.list':
            return models.modelsList();
          case 'models.set':
            return models.modelsSet(body as Parameters<SiteModelRoutes['modelsSet']>[0]);
          case 'models.remove':
            return models.modelsRemove(typeof body.name === 'string' ? body.name : '');
          case 'models.test':
            return models.modelsTest(body as unknown as Parameters<SiteModelRoutes['modelsTest']>[0]);
          case 'grants.list':
            return models.grantsList(id);
          case 'grants.revoke':
            return models.grantsRevoke(body as unknown as Parameters<SiteModelRoutes['grantsRevoke']>[0]);
          case 'usage.summary':
            return models.usageSummary(id);
          case 'types':
            return Promise.resolve({ types: [] });
          default:
            return null;
        }
      })();
      return (answer ?? refuse(route)) as Promise<T>;
    },
  };
}

/** A `media.*` route (and, with no model routes here, `usage.summary`) answered by this browser's media; null: not one. */
function siteMediaAnswer(media: SiteMediaRoutes, route: SettingsRoute, body: Record<string, unknown>, id: string | undefined, alone: boolean): Promise<unknown> | null {
  switch (route) {
    case 'media.list':
      return media.mediaList();
    case 'media.set':
      return media.mediaSet(body as unknown as Parameters<SiteMediaRoutes['mediaSet']>[0]);
    case 'media.remove':
      return media.mediaRemove(typeof body.name === 'string' ? body.name : '');
    case 'media.test':
      return media.mediaTest(body as unknown as MediaTestRequest);
    case 'media.describe':
      return media.mediaDescribe(body as unknown as MediaDescribeRequest);
    case 'usage.summary':
      return alone ? media.usageSummary(id) : null;
    default:
      return null;
  }
}

/** What decides a site's Settings sections for the person: signed in, a type list is available, `sample` is the viewer's. */
export interface SiteFacts {
  signedIn: boolean;
  siteAdmin?: boolean;
  types: boolean;
  models: boolean;
  /** The site's pages make media (`cloud.media`): Models (its media part) and Usage, without `models`. */
  media?: boolean;
}

/** A section of a site's Settings: the shared ones on this browser's models, and the site's own (types, member sessions, trash). */
export type SiteSection = 'types' | 'models' | 'access' | 'usage' | 'default-folder' | 'member-sessions' | 'language' | 'trash';

/**
 * A site's Settings sections, in order: Types (the published catalog or a read-only list), Models, Access & limits and Usage (a site whose
 * pages ask the viewer's own key), Default folder, Member sessions (admins only), Language (kept in this browser), and
 * Trash. Visitors have no Settings.
 */
export function siteSections(facts: SiteFacts): SiteSection[] {
  if (!facts.signedIn) return [];
  const sections: SiteSection[] = [];
  if (facts.types) sections.push('types');
  if (facts.models) sections.push('models', 'access', 'usage');
  else if (facts.media) sections.push('models', 'usage');
  sections.push('default-folder');
  if (facts.siteAdmin) sections.push('member-sessions');
  return [...sections, 'language', 'trash'];
}

/**
 * The settings address an older home page address names: `#types` and `#trash` were its tabs (a type's page and a
 * trashed artifact's page still link there), now `#settings/types` and `#settings/trash`; null for any other hash
 * (`#models` the settings read themselves).
 */
export function siteSettingsHash(hash: string): string | null {
  return hash === '#types' ? '#settings/types' : hash === '#trash' ? '#settings/trash' : null;
}
