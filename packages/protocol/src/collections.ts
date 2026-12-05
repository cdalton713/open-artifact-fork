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

import type { WebShareErrorDetail } from './share.ts';
import type { ShareTargetSummary } from './sites.ts';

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

/** One artifact of a collection. The array's order is the order shown. */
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
  /** Its link (`<share origin>/c/<id>`). */
  url: string;
  /** The site's API origin it was shared to. */
  endpoint: string;
  /** New revisions of its artifacts go up by themselves. */
  auto: boolean;
  /** People may make a copy of each artifact. */
  allow_copy: boolean;
  /** When the list was last sent (the site's time). */
  updated_at: string;
  /**
   * The artifacts that are on the site as members of it, artifact id → share id: what the list sent last had. An
   * artifact shared only through collections has no page of its own there (`visibility: 'collection'`).
   */
  members: Record<string, string>;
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
  createdAt: string;
  updatedAt: string;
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
  reason?: { code: string; message: string };
}

/** A collection as a client sees it. */
export interface CollectionView extends Omit<CollectionRecord, 'items' | 'pending' | 'dismissed'> {
  items: CollectionItemView[];
  /**
   * Artifacts waiting to be added: the source's new ones under `suggest`, and those an agent asked for. The person
   * adds them or passes them over.
   */
  suggested: CollectionArtifact[];
  /** A share that ended without this computer stopping it (stopped elsewhere, taken down), by site. */
  ended?: Record<string, { status: 'revoked' | 'removed' | 'gone'; url: string; reason?: string; at: string }>;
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
  /** Artifacts that cannot go, and why (type not supported, too large, no viewer…). Hidden and missing ones are not listed. */
  skipped: Array<{ artifact: string; code: string; message: string }>;
  /** Places of the account's share limit the uploads would take, and how many are left now. */
  places: { needed: number; left: number | null };
  can_share: boolean;
  refusal?: { code: string; message: string } & WebShareErrorDetail;
  terms_url: string;
  privacy_url: string;
}

/** Where sharing or updating a collection stands (the uploads of its artifacts run one after another). */
export interface CollectionShareProgress {
  phase: 'uploading' | 'listing' | 'done' | 'failed';
  artifacts_done: number;
  artifacts_total: number;
  /** The artifact being uploaded now. */
  current: string | null;
  error: string | null;
  code: string | null;
  at: string;
}

/** `collections.share.status` and the answer of the routes that share a collection. */
export interface CollectionShareView {
  collection: CollectionView;
  /** By site: an upload under way or just ended. */
  progress: Record<string, CollectionShareProgress>;
}

/**
 * The daemon's routes for collections, after `/api/open-artifacts.`. Reading, creating and changing a collection that
 * is shared nowhere are open to the agent tools as the Library API is. Sharing (`collections.share*`), `follow: auto`,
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
  /** `POST` {@link CollectionUpdateRequest} → `{ collection: CollectionView }`. */
  update: 'collections.update',
  /** `POST { id }` → `{ deleted: true }`: forgets the collection here (its artifacts stay); refused while it is shared. */
  delete: 'collections.delete',
  /** `POST` {@link CollectionItemsRequest} → `{ collection: CollectionView }`. */
  items: 'collections.items',
  /** `GET ?id=&site=` → {@link CollectionShareFacts}. */
  shareFacts: 'collections.share.facts',
  /** `GET ?id=` → {@link CollectionShareView}. */
  shareStatus: 'collections.share.status',
  /** `POST { id, site?, allow_copy?, auto? }` → {@link CollectionShareView}: shares it, or sends what changed since. */
  share: 'collections.share',
  /** `POST { id, site, auto?, allow_copy? }` → {@link CollectionShareView}. */
  shareSettings: 'collections.share.settings',
  /** `POST { id, site }` → {@link CollectionShareView}: stops sharing it there (its link answers 404 from then on). */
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
