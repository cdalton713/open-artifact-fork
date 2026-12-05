/**
 * Collections: several artifacts under one name, and under one link when shared.
 *
 * A collection is kept by the daemon (`<home>/collections.json`), not in any artifact's folder: an ordered list of
 * artifacts with optional sections. It can be made from a project or a session's artifacts ({@link CollectionSource}),
 * and it can be shared to a site that offers collections (`SyncCaps.collections`, `sites.ts`): one link opens it, and
 * people move between its artifacts there.
 *
 * - An artifact can be in several collections, and can be shared on its own as well. Its own link shows nothing of the
 *   collections it is in, nor of their other artifacts.
 * - An artifact with `hidden` stays in the collection here and is left out of every shared copy of it.
 * - A new artifact of the collection's source is only suggested ({@link CollectionFollow} `suggest`, the default): it
 *   goes to the web when the person adds it. `auto` adds it by itself; only the person turns that on.
 * - Sharing a collection, stopping it and `follow` are the person's decisions, as sharing an artifact is: refused
 *   inside an agent's session. An agent may make and change a collection that is shared nowhere; what it adds to a
 *   shared one waits in {@link CollectionRecord.pending} for the person.
 *
 * This file holds the record, what a client sees of a collection ({@link CollectionView}), the daemon's routes
 * ({@link COLLECTIONS_ROUTES}) and the share service's wire shapes for collections ({@link WebCollection}).
 */

import type { OpenArtifactsErrorCode } from './errors.ts';
import type { WebShareErrorDetail } from './share.ts';
import type { ShareTargetSummary, SyncMode } from './sites.ts';
import type { GeneralAccess, ShareRequest, ShareRole, ShareView } from './type-server.ts';

/** What a collection shows of one of its artifacts. */
export interface CollectionArtifact {
  id: string;
  title: string;
  /** Type id. */
  type: string;
  updatedAt: string;
  /** Where it is shared on its own or through any collection (`ArtifactView.shares`). */
  shares: ShareTargetSummary[];
}

/** A collection's id: `col_` and 12 characters of `[a-z0-9]`. */
export const COLLECTION_ID = /^col_[a-z0-9]{12}$/;

/** The most artifacts one collection holds. */
export const COLLECTION_MAX_ITEMS = 500;

/** The most sections one collection has, and the longest title, description and section name (characters). */
export const COLLECTION_MAX_SECTIONS = 50;
export const COLLECTION_TITLE_MAX = 200;
export const COLLECTION_DESCRIPTION_MAX = 2000;
export const COLLECTION_SECTION_MAX = 200;

/**
 * One artifact of a collection. The array's order is the order shown: the artifacts before the first section, then
 * each section's in the order of {@link CollectionRecord.sections} (the daemon keeps the list grouped so, and answers
 * it so).
 */
export interface CollectionItem {
  /** The artifact's id. */
  artifact: string;
  /** One of {@link CollectionRecord.sections}; absent: before the first section. */
  section?: string;
  /** Kept here, left out of every shared copy. */
  hidden?: boolean;
  added_at: string;
}

/** Where a collection's artifacts come from by themselves: a project's (its folder, absolute) or one session's. */
export type CollectionSource = { kind: 'project'; project: string } | { kind: 'session'; harness: string; session: string };

/**
 * What happens when the source has an artifact the collection does not: nothing (`off`), it is listed as waiting to be
 * added (`suggest`), or it is added, and uploaded where the collection is shared (`auto`).
 */
export type CollectionFollow = 'off' | 'suggest' | 'auto';

export const COLLECTION_FOLLOWS: readonly CollectionFollow[] = ['off', 'suggest', 'auto'];

/** A collection shared on one site. */
export interface CollectionShare {
  /** The collection's id at the site. */
  id: string;
  /** Its link (`<share origin>/c/<id>`; a live site: `<app origin>/c/<id>`). */
  url: string;
  /** The site's API origin it was shared to (a live site: its Link endpoint). */
  endpoint: string;
  /**
   * `live`: the site's own collection, made through the Link (`link.collections`): its members are live artifacts of
   * the site, and who may open it is the collection's own sharing there. Absent: `snapshot`.
   */
  sync?: SyncMode;
  /** New revisions of its artifacts go up by themselves. */
  auto: boolean;
  /** People may make a copy of each artifact. */
  allow_copy: boolean;
  /** When the list was last sent (the site's time). */
  updated_at: string;
  /**
   * The artifacts that are on the site as members of it, artifact id → share id (a live site: the artifact's id
   * there): what the list sent last had. An artifact shared only through collections has no page of its own there
   * (`visibility: 'collection'`).
   */
  members: Record<string, string>;
  /** What the last send had, kept by the daemon to tell whether the shared copy is behind; not in a {@link CollectionView}. */
  sent?: CollectionSent;
}

/** What the last send of a collection to a site had (the daemon's record, {@link CollectionShare.sent}). */
export interface CollectionSent {
  title: string;
  description: string;
  sections: string[];
  /** The member that stands for it on the site (its id there), or `null`. */
  cover: string | null;
  /** In order: each member's id on the site and its section (`null`: before the first section). */
  items: Array<[string, string | null]>;
}

/**
 * A collection's share on one site as a client sees it ({@link CollectionView.shares}): the record without
 * {@link CollectionShare.sent}, and whether the shared copy is behind the collection here.
 */
export interface CollectionSiteShare extends Omit<CollectionShare, 'sent'> {
  /**
   * An update (`collections.share` with `update: true`) would change what people see: the list of members, their
   * sections and order, the collection's title, description, sections or cover differ from what was sent (hidden
   * artifacts and ones that cannot go there left out), or a member has a revision here newer than the one people see.
   * Changing `follow`, or anything that is not shared (a hidden artifact, a cover that is not a member there), does not
   * set it. Always set by the daemon; absent from an older one.
   */
  behind?: boolean;
  /**
   * With `behind`: what is behind. `list`: the list, or the title, description, sections or cover. `members`: the
   * artifacts whose revision people see is older than the folder here (snapshots only: a live member syncs by itself).
   */
  behindBy?: { list: boolean; members: string[] };
}

/** A collection as the daemon keeps it. */
export interface CollectionRecord {
  id: string;
  title: string;
  description?: string;
  /** The artifact whose picture stands for the collection; absent: the first one. */
  cover?: string;
  /** Section titles, in order. */
  sections?: string[];
  items: CollectionItem[];
  source?: CollectionSource;
  follow: CollectionFollow;
  /** Artifacts an agent asked to add while the collection was shared, and source artifacts the person passed over (`dismissed`). */
  pending?: string[];
  dismissed?: string[];
  /** Where it is shared, by site (`sites.ts`). */
  shares: Record<string, CollectionShare>;
  /** A share that ended without this computer stopping it, by site: kept until it is shared there again ({@link CollectionView.ended}). */
  ended?: Record<string, CollectionEnded>;
  createdAt: string;
  updatedAt: string;
}

/** How a collection's share on a site ended without this computer stopping it. */
export interface CollectionEnded {
  status: 'revoked' | 'removed' | 'gone';
  /** The link that no longer opens. */
  url: string;
  /** Why the service took it down (`removed` only). */
  reason?: string;
  /** When this computer found out (ISO). */
  at: string;
}

/** `<home>/collections.json`. */
export interface CollectionsFile {
  version: 1;
  collections: CollectionRecord[];
}

/** One artifact of a collection as a client shows it. */
export interface CollectionItemView extends CollectionItem {
  /** The artifact, or `null` when it is gone (deleted, or in the trash): shown as missing, left out of shared copies. */
  summary: CollectionArtifact | null;
  /** Per site the collection is shared on: whether this artifact is there as a member, and why not when it is not. */
  shared?: Record<string, CollectionMemberState>;
}

/** Where one artifact stands in one shared copy of a collection. */
export interface CollectionMemberState {
  /** `on`: in the shared list. `waiting`: not sent yet (added since). `left_out`: hidden, missing, or it cannot be shared (`reason`). */
  state: 'on' | 'waiting' | 'left_out';
  /** Its address inside the collection (`<collection link>/<share id>`), when `on`. */
  url?: string;
  /** It also has a link of its own on that site. */
  ownLink?: boolean;
  /** The folder changed since the revision people see. */
  behind?: boolean;
  reason?: { code: CollectionLeftOutCode; message: string };
}

/**
 * Why a suggested artifact is suggested: an agent asked to add it to the collection while it was shared (`agent`), or
 * it is a new artifact of the collection's source under `follow: suggest` (`project` or `session`, the source's kind).
 */
export type CollectionSuggestionSource = 'agent' | CollectionSource['kind'];

/** One artifact waiting to be added to a collection. */
export interface CollectionSuggestion extends CollectionArtifact {
  /** Where it comes from; always set by the daemon, absent from an older one. */
  source?: CollectionSuggestionSource;
}

/** A collection as a client sees it. */
export interface CollectionView extends Omit<CollectionRecord, 'items' | 'pending' | 'dismissed' | 'shares'> {
  /** In the order shown (grouped by section, {@link CollectionItem}). */
  items: CollectionItemView[];
  /** Where it is shared, by site. */
  shares: Record<string, CollectionSiteShare>;
  /**
   * Artifacts waiting to be added: those an agent asked for first, then the source's new ones under `suggest`. The
   * person adds them or passes them over.
   */
  suggested: CollectionSuggestion[];
  /** A share that ended without this computer stopping it (stopped elsewhere, taken down), by site. */
  ended?: Record<string, CollectionEnded>;
}

/** `POST collections.create`. */
export interface CollectionCreateRequest {
  title: string;
  description?: string;
  /** The artifacts to start with, in order. With `source` and none named: every artifact of the source. */
  artifacts?: string[];
  source?: CollectionSource;
  /** `suggest` when unset. `auto` is the person's to set: refused inside an agent's session. */
  follow?: CollectionFollow;
}

/** `POST collections.update`. */
export interface CollectionUpdateRequest {
  id: string;
  title?: string;
  description?: string;
  /** An artifact of the collection, or `null` for the first one. */
  cover?: string | null;
  sections?: string[];
  /**
   * Renames one section in place: its artifacts stay in it, under the new title. Not with `sections` in the same call;
   * `to` must not be another section's title.
   */
  renameSection?: { from: string; to: string };
  follow?: CollectionFollow;
}

/** `POST collections.items`: exactly one of the four. */
export interface CollectionItemsRequest {
  id: string;
  /** The complete list, in order (reordering, sections, hiding). */
  items?: Array<Pick<CollectionItem, 'artifact' | 'section' | 'hidden'>>;
  /** Append these artifacts (also takes them out of the suggested ones). */
  add?: string[];
  /** Take these artifacts out. */
  remove?: string[];
  /** Pass over these suggested artifacts: they are not suggested again. */
  dismiss?: string[];
  /** With `add`: the section they go to. */
  section?: string;
}

/** `GET collections.share.facts?id=&site=`: what the confirmation before sharing a collection says. */
export interface CollectionShareFacts {
  id: string;
  site: string;
  endpoint: string;
  signedIn: boolean;
  /** Artifacts already shared on the site: used as they are. */
  reused: string[];
  /** Artifacts that would be uploaded, with what each sends. */
  uploads: Array<{ artifact: string; files: number; bytes: number }>;
  /**
   * Artifacts that cannot go, and why: `hidden` (kept here, left out of shared copies), `conflict` (shared on another
   * site), or the service's refusal (type not supported, too large, no viewer…). Missing ones are not listed.
   */
  skipped: Array<{ artifact: string; code: CollectionLeftOutCode; message: string }>;
  /** Places of the account's share limit the uploads would take, and how many are left now. */
  places: { needed: number; left: number | null };
  /** How it is shared there: `live` on a site whose live artifacts take collections. Absent: `snapshot`. */
  sync?: SyncMode;
  /**
   * `live`: artifacts that are not live on the site yet and would be published there now (each as sharing it live
   * would: the site's copy becomes the original). Those that cannot go are in {@link skipped}.
   */
  publishes?: string[];
  can_share: boolean;
  refusal?: { code: string; message: string } & WebShareErrorDetail;
  terms_url: string;
  privacy_url: string;
}

/** `POST collections.share`. */
export interface CollectionShareRequest {
  id: string;
  /** Unset: the default site. */
  site?: string;
  /** For the artifacts uploaded now (`collections.share.settings` changes every member's). Default true. */
  allow_copy?: boolean;
  /** The artifacts uploaded now update by themselves; kept as {@link CollectionShare.auto}. */
  auto?: boolean;
  /** Also send a new revision of each member whose folder or title changed since the revision people see. */
  update?: boolean;
  /** A site that takes collections both ways: which one. Unset: the first the site offers for collections (`live` first). */
  sync?: SyncMode;
  /** `live`, a first share: the collection's general access on the site (and, for `link`, the role its link gives). */
  access?: GeneralAccess;
  role?: ShareRole;
}

/**
 * Why an artifact is left out of a collection's shared copy, or did not go: `hidden`, `missing` (gone or in the
 * trash), `conflict` (shared on another site), or an error code (`OpenArtifactsErrorCode`: the share service's or the
 * site's refusal, `quota_exceeded`, `unsupported_type`, `too_large`, `connect_failed`…). A client shows its own
 * sentence for the codes it knows and the English `message` for the others.
 */
export type CollectionLeftOutCode = 'hidden' | 'missing' | 'conflict' | OpenArtifactsErrorCode;

/** One artifact a send of a collection could not upload, publish or update ({@link CollectionShareProgress.failures}). */
export interface CollectionShareFailure {
  artifact: string;
  /** Its title here, when it is still here. */
  title?: string;
  code?: CollectionLeftOutCode;
  /** One English sentence. */
  message: string;
}

/** Where sharing or updating a collection stands (the uploads of its artifacts run one after another). */
export interface CollectionShareProgress {
  phase: 'uploading' | 'listing' | 'done' | 'failed';
  artifacts_done: number;
  artifacts_total: number;
  /** The artifact being uploaded now. */
  current: string | null;
  /** The first failure (an artifact's, or the list's when the list could not be sent), one English sentence. */
  error: string | null;
  /** {@link error}'s code (`OpenArtifactsErrorCode`). */
  code: string | null;
  /** Every artifact that did not go, in order; empty when none. Always set by the daemon, absent from an older one. */
  failures?: CollectionShareFailure[];
  at: string;
}

/**
 * Collections on the Library event stream (`GET /api/open-artifacts.events`, as `LibraryEvent`), for the daemon's own
 * pages; agent apps and type servers are not sent them.
 *
 * - `collections/changed`: a collection, its artifacts, what it suggests or where it is shared changed (from a page,
 *   the command line, an agent, a source's new artifact, a send, a share that ended). `removed`: it was deleted. Read
 *   it again (`collections.get`, `collections.share.status`).
 * - `collections/progress`: a send of it to a site moved on (at most once per artifact and phase); the same
 *   {@link CollectionShareProgress} as `collections.share.status` answers, which still answers it.
 */
export type CollectionsLibraryEvent =
  | { type: 'collections/changed'; id: string; removed?: true }
  | { type: 'collections/progress'; id: string; site: string; progress: CollectionShareProgress };

/** `collections.share.status` and the answer of the routes that share a collection. */
export interface CollectionShareView {
  collection: CollectionView;
  /** By site: an upload under way or just ended. */
  progress: Record<string, CollectionShareProgress>;
  /**
   * By live site the collection is shared on: where its access is changed (`here`: from this computer, through
   * `collections.share.settings` with `sharing`; `reconnect`: once the person connects this computer again and allows
   * it; `site`: only on the site), and with `here` its sharing as the site says it (`link.collection.share`).
   */
  live?: Record<string, { manage: 'here' | 'reconnect' | 'site'; sharing?: ShareView }>;
}

/** `POST collections.share.settings`. */
export interface CollectionShareSettingsRequest {
  id: string;
  site: string;
  /** `snapshot`: every member's automatic updates. */
  auto?: boolean;
  /** `snapshot`: every member's copy button. */
  allow_copy?: boolean;
  /** `live`, where the site lets this computer: the collection's general access, links, guests and members there. */
  sharing?: Omit<ShareRequest, 'id' | 'settings' | 'lan'>;
}

/**
 * The daemon's routes for collections, after `/api/open-artifacts.`. Every one comes from the command line (the daemon
 * token) or the daemon's own Shell and home page, never from an artifact's page or another origin: a write can change
 * what is shared (an artifact added to a shared collection, `follow: auto`). Reading, creating and changing a
 * collection that is shared nowhere are open to an agent's session too. Sharing (`collections.share*`), `follow: auto`,
 * deleting a shared collection and changing the items of a shared one are the person's: from an agent's session the
 * first three are refused and an `add` to a shared collection goes to the suggested artifacts instead.
 */
export const COLLECTIONS_ROUTES = {
  /** `GET [?artifact=<id>]` → `{ collections: CollectionView[] }` (those that hold the artifact, when one is named). */
  list: 'collections',
  /** `GET ?id=` → `{ collection: CollectionView }`. */
  get: 'collections.get',
  /** `POST` {@link CollectionCreateRequest} → `{ collection: CollectionView }`. */
  create: 'collections.create',
  /** `POST` {@link CollectionUpdateRequest} → `{ collection: CollectionView }`. A person's change to one shared with automatic updates is sent by itself, as {@link items}. */
  update: 'collections.update',
  /** `POST { id }` → `{ deleted: true }`: forgets the collection here (its artifacts stay); refused while it is shared. */
  delete: 'collections.delete',
  /**
   * `POST` {@link CollectionItemsRequest} → `{ collection: CollectionView, waiting?: string[] }`. `waiting`: an `add`
   * from an agent's session to a shared collection, put among the suggested artifacts for the person instead. Where
   * the collection is shared with automatic updates (`CollectionShare.auto`), the person's change (an artifact added,
   * shown again, taken out, hidden, moved) is sent there by itself a while later, as a source's new artifact under
   * `follow: auto` is: uploaded, and the list sent; a failure is said in the progress. Without automatic updates
   * nothing is sent, and the share reads as behind ({@link CollectionSiteShare.behind}).
   */
  items: 'collections.items',
  /** `GET ?id=&site=` → {@link CollectionShareFacts}. */
  shareFacts: 'collections.share.facts',
  /** `GET ?id=[&fresh=1]` → {@link CollectionShareView}; `fresh=1` reads each of its shares from its site again. */
  shareStatus: 'collections.share.status',
  /**
   * `POST` {@link CollectionShareRequest} → {@link CollectionShareView}: shares it, or sends what changed since. An
   * artifact that could not be uploaded is left out and said in the progress (`failed`); the list goes all the same.
   */
  share: 'collections.share',
  /** `POST` {@link CollectionShareSettingsRequest} → {@link CollectionShareView}. */
  shareSettings: 'collections.share.settings',
  /**
   * `POST { id, site }` → {@link CollectionShareView}: stops sharing it there (its link answers 404 from then on; a
   * live site's collection goes to the person's trash there, `link.collections.delete`, and its artifacts stay).
   */
  shareStop: 'collections.share.stop',
} as const;

/** The refusal when a collection has no such id. */
export const COLLECTION_UNKNOWN = 'collection_unknown';

/** The refusal when a collection that is shared is deleted, or a site that does not offer collections is named. */
export const COLLECTION_SHARED = 'collection_shared';
export const COLLECTIONS_UNSUPPORTED = 'collections_unsupported';

// ---- the share service's wire shapes ----------------------------------------------------------------------------

/** One member of a {@link WebCollection}, as the service lists it. */
export interface WebCollectionItem {
  /** The share's id. */
  share: string;
  title: string;
  type: string;
  section: string | null;
  /** Its address inside the collection. */
  url: string;
  updated_at: string;
}

/** A collection at the share service. */
export interface WebCollection {
  id: string;
  /** `<share origin>/c/<id>`. */
  url: string;
  title: string;
  description: string | null;
  sections: string[];
  /** The share whose picture stands for it, or `null`. */
  cover: string | null;
  status: 'live' | 'revoked' | 'removed';
  /** In order; only the members whose share is live. */
  items: WebCollectionItem[];
  created_at: string;
  /** When the collection itself last changed (its title, sections, cover or list). */
  updated_at: string;
  /** Why the service took it down (`removed` only). */
  removed_reason?: string;
}

/**
 * The service's calls for collections, under its API prefix: `POST /collections` ({@link WebCollectionCreate} →
 * `201 { collection }`), `GET /collections[?all=1]` (`{ collections }`, the caller's, newest first), `GET
 * /collections/<id>`, `PATCH /collections/<id>` (`{ title?, description?, sections?, cover? }`; `null` clears the
 * description or the cover), `PUT /collections/<id>/items` (`{ items }`: the complete ordered list, idempotent →
 * {@link WebCollectionChanged}) and `DELETE /collections/<id>` (→ {@link WebCollectionChanged}). Only the caller's own
 * live shares can be members. Refusals: `invalid_request` (a malformed list, a share twice, an unknown section, a bad
 * title), `too_large` with `limit: "collection_items"`, `not_found` with `share` (unknown, or another person's),
 * `conflict` with `share` and `status` (the caller's share, not live; or the collection is not live), `quota_exceeded`
 * with `limit: "collections"`.
 */
export const WEB_COLLECTIONS_PATH = '/collections';

/** `POST /api/v1/collections`'s body. */
export interface WebCollectionCreate {
  title: string;
  description?: string;
  sections?: string[];
  cover?: string;
  items: Array<{ share: string; section?: string }>;
}

/** `PUT /api/v1/collections/<id>/items`'s and `DELETE /api/v1/collections/<id>`'s answer. */
export interface WebCollectionChanged {
  collection: WebCollection;
  /** Shares the call ended: members with no page of their own that are in no other collection any more. */
  revoked: string[];
}

// ---- a live site's collections ----------------------------------------------------------------------------------
//
// A self-hosted site (`packages/host`) keeps collections of its own: several artifacts of one owner under one name,
// shared together. A collection there has its own sharing, the same model as an artifact's (general access, people,
// one link per role with its guests), and its artifacts inherit it: a person's role on an artifact is the highest of
// what the artifact's own sharing gives them and what each collection holding it gives them (the site's `public` is
// still view-only, and a link still gives at most the site's `OA_LINK_MAX_ROLE`). A collection never lowers what an
// artifact's own sharing gives. A guest who joined through a collection's link is a guest of the collection: they get
// that link's role on every artifact in it, ones added later too, while the link is on.
//
// Only the owner's own artifacts can be in a collection; an artifact can be in several. An artifact in the trash gives
// nothing through a collection and is left out of what its readers see; its place is kept, so restoring it brings it
// back. A collection in the trash gives nothing. A site with `OA_COLLECTIONS=false` answers every collection route
// with 400 `unsupported`, and its existing collections then give nobody anything.
//
// The site's routes are the app origin's (`/api/open-artifacts.` + {@link SITE_COLLECTION_ROUTES}, a browser signed
// in), and the owner's linked computer's (the Link API, `link.collections` and `link.collection.share` in `link.ts`).

import type { ArtifactRole } from './type-server.ts';

/** One artifact of a {@link SiteCollection}, as the person asking may open it. */
export interface SiteCollectionItem {
  /** The artifact's id. */
  artifact: string;
  title: string;
  /** Type id. */
  type: string;
  /** One of the collection's sections; `null`: before the first section. */
  section: string | null;
  /** Its address inside the collection: `<app origin>/c/<collection id>/<artifact id>`. */
  url: string;
  updatedAt: string;
  /** The asker's role on it now (its own sharing, or a collection's, whichever gives more). */
  role: ArtifactRole;
}

/** A collection on a live site, as the person asking sees it. */
export interface SiteCollection {
  /** `col_` and 12 characters of `[a-z0-9]` ({@link COLLECTION_ID}). */
  id: string;
  /** `<app origin>/c/<id>`. */
  url: string;
  title: string;
  /** Empty when there is none. */
  description: string;
  /** Section titles, in order. */
  sections: string[];
  /** The artifact whose picture stands for the collection, or `null` (the first one shown). */
  cover: string | null;
  owner: { id: string; name: string };
  /** The asker's role on the collection itself (`owner` for its owner and the site's admins). */
  role: ArtifactRole;
  /**
   * In order: the artifacts the asker can open. Everyone who may open the collection may open every artifact in it
   * that is not in the trash, unless a plugin of the site says otherwise for one.
   */
  items: SiteCollectionItem[];
  createdAt: string;
  /** When the collection itself last changed (its title, description, sections, cover or list). */
  updatedAt: string;
  /** When it went to the trash (its owner's trash list only). */
  trashedAt?: string;
}

/** A collection in a list: without its items, with how many artifacts not in the trash it holds. */
export interface SiteCollectionSummary extends Omit<SiteCollection, 'items'> {
  count: number;
}

/** One artifact of a collection's list as it is sent: its id and, optionally, its section. */
export interface SiteCollectionItemInput {
  artifact: string;
  /** One of the collection's sections; absent or `null`: before the first section. */
  section?: string | null;
}

/**
 * `POST site.collections.create` (and the Link's `POST link.collections` without an existing id): a new collection.
 * `items` is the complete list, in order; only the asker's own artifacts (404 `not_found` names the first other one).
 */
export interface SiteCollectionCreate {
  title: string;
  description?: string;
  sections?: string[];
  /** One of `items`, or `null`/absent for none. */
  cover?: string | null;
  items?: SiteCollectionItemInput[];
}

/** `POST site.collections.update`: each field only when it changes; `cover: null` clears it. */
export interface SiteCollectionUpdate {
  id: string;
  title?: string;
  description?: string;
  /** The complete list of sections; an item whose section is no longer listed moves before the first section. */
  sections?: string[];
  cover?: string | null;
}

/**
 * `POST site.collections.items`: the complete ordered list, replacing the one there (idempotent: sending it twice
 * changes nothing the second time). An artifact keeps the time it was first added while it stays in the list.
 */
export interface SiteCollectionItems {
  id: string;
  items: SiteCollectionItemInput[];
}

/**
 * `POST link.collections`: a collection made, or brought up to date, whole. Without `id`, or with an id that is not
 * in use on the site, it is made (with that id when given); with the id of one of the person's collections, its
 * title, description, sections, cover and list become these (one in the person's trash is restored first). An id in
 * use by anyone else is 409 `conflict`.
 */
export interface LinkCollectionPut extends SiteCollectionCreate {
  id?: string;
  items: SiteCollectionItemInput[];
}

/** `POST link.collections`'s answer. */
export interface LinkCollectionPutResult {
  collection: SiteCollection;
  /** Whether it was made by this call. */
  created: boolean;
}

/** The most collections one list call answers (a person's own and those given to them). */
export const SITE_COLLECTION_LIST_MAX = 500;

/**
 * The site's collection routes on the app origin, after `/api/open-artifacts.` (a signed-in browser, or a share link's
 * guest for `get`; writes from the app origin only, as the other app routes). Reading needs a role on the collection;
 * every write is its owner's (or a site admin's), signed in as a person: an agent's token is refused on every app
 * route. A collection the asker may not open answers 404 `not_found` (401 `unauthorized` to someone not signed in).
 */
export const SITE_COLLECTION_ROUTES = {
  /** `GET [?trashed=1]` → `{ collections: SiteCollectionSummary[] }`: the asker's own and those shared with them by name or a link they opened (`trashed=1`: their own in the trash). */
  list: 'site.collections',
  /**
   * `GET ?id=` → `{ collection: SiteCollection }`. Someone who does not manage it and can open none of the artifacts it
   * holds (a plugin of the site may say so) is answered as for a collection that is not there.
   */
  get: 'site.collection',
  /** `POST` {@link SiteCollectionCreate} → `201 { collection: SiteCollection }`. */
  create: 'site.collections.create',
  /** `POST` {@link SiteCollectionUpdate} → `{ collection: SiteCollection }`. */
  update: 'site.collections.update',
  /** `POST` {@link SiteCollectionItems} → `{ collection: SiteCollection }`. */
  items: 'site.collections.items',
  /** `POST { id }` → `{}`: to the trash (it gives nobody anything there). */
  trash: 'site.collections.trash',
  /** `POST { id }` → `{ collection: SiteCollection }`: out of the trash. */
  restore: 'site.collections.restore',
  /** `POST { id }` → `{}`: deleted for good, with its sharing (its artifacts stay). */
  delete: 'site.collections.delete',
  /**
   * The collection's sharing, as `artifact.share` is an artifact's: `GET ?id=` → `ShareView` (its owner and the site's
   * admins only: anyone else is answered as for a collection that is not there); `POST` a `ShareRequest` (`id` the
   * collection's; `settings` and `lan: true` refused) → the new `ShareView`.
   */
  share: 'site.collection.share',
} as const;
