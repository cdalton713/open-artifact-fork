/**
 * An artifact published to a site, as this computer works with it.
 *
 * - `live`: the site has the editable page. The daemon keeps an event stream open, brings changes home as they happen
 *   and pushes the folder's changes at once; the artifact's address here leads to the site.
 * - `local`: this computer has a whole copy, edited here like an artifact that is not published. The daemon asks the
 *   site for nothing while the copy is only being worked on. A sync joins both sides: it reads what changed there,
 *   merges it with what changed here since the last sync (three ways: the last synced contents, here, there), and sends
 *   the result back in one write that goes through whole or not at all.
 *
 * What both sides changed in a way that cannot be joined is a conflict. The artifact's sync then waits, with nothing
 * sent, until each conflict has an answer; the copy stays editable and other artifacts sync on.
 *
 * A person who may edit an artifact someone else owns can have a local copy of it too ({@link ReplicaStatus.owner}). What
 * only its owner may do (publish, share, rename there, work live) is done on the site. While the person may not edit it,
 * changes come home and nothing is sent (`read_only`); once the site shows it to them no more, the copy is an artifact of
 * this computer, with everything in it ({@link EndedCopy}).
 *
 * The daemon answers these over its own API ({@link REPLICA_ROUTES}); `Artifact {action: "sync"}` and
 * `open-artifacts sync` give the same views.
 */

import type { RemoteErrorCode } from './library.ts';
import { ARTIFACT_ID } from './refs.ts';
import type { ShareRole } from './type-server.ts';

/** How this computer works with a published artifact. */
export type ReplicaMode = 'live' | 'local';

/** Which version a conflict takes: this computer's, the site's, or both (each kept as an item of its own). */
export type ConflictChoice = 'mine' | 'site' | 'both';

/**
 * Why a path could not be joined: both sides changed it (`changed`), it was deleted here and changed there
 * (`deleted-here`), or changed here and deleted there (`deleted-there`).
 */
export type ConflictKind = 'changed' | 'deleted-here' | 'deleted-there';

/** One thing both sides changed. */
export interface ReplicaConflict {
  /**
   * The file, relative to the artifact folder, and after `#` the part of it where a doc or a workbook has the conflict
   * (`doc/tabs/<tab>.json#<block>`, `sheet/edits.jsonl#<sheet>/<row>/<column>`; `<first>..<last>` for a range of cells).
   * An answer names the whole of it.
   */
  path: string;
  kind: ConflictKind;
  /** What the person calls it (a slide's or a board's title, "Title"), one line; absent when only the path is known. */
  label?: string;
  /** For a JSON document: the fields both sides gave different values, as dotted paths (`boards.Main.dc.html.x`). */
  fields?: string[];
  /** The answers it takes, the safest first. `both` only where a second item can stand beside the first. */
  offers: ConflictChoice[];
  /**
   * The three versions as files, relative to the artifact folder (`_agent/conflicts/<path>/base`, `local`, `site`), for
   * an agent to read and join by hand; `null` where that side has no such file. A path with a part has those of its file.
   */
  files: { base: string | null; local: string | null; site: string | null };
}

/**
 * Where the copy stands: `synced` (nothing waits here, nothing newer is known there), `changed` (something here is not
 * on the site), `behind` (the site has something newer, nothing here waits), `syncing`, `conflict` (waits for answers),
 * `offline` (the site did not answer the last time), `signed_out` (sign in again), `failed` (any other refusal),
 * `read_only` (someone else's artifact the person may not change now: what changes there comes, what is changed here stays).
 */
export type ReplicaState = 'synced' | 'changed' | 'behind' | 'syncing' | 'conflict' | 'offline' | 'signed_out' | 'failed' | 'read_only';

/**
 * Why an artifact stays `live`: its site is too old for local copies of its type (`site`: Docs and Sheets need
 * `hello.features.stores`), or its type keeps its contents on the site (`type`, which only an older daemon says).
 */
export type LocalRefusal = 'type' | 'site';

/** A published artifact's copy on this computer. */
export interface ReplicaStatus {
  id: string;
  /** The site: its name in this computer's settings, the name a person reads, and the artifact's address there. */
  site: string;
  siteName: string;
  url: string;
  mode: ReplicaMode;
  /** Only for `mode: "live"`: why it cannot be `local`, or `null` when it can. */
  localRefusal: LocalRefusal | null;
  /** `live` was turned on from `local` and goes back by itself once the artifact's pages were closed for a while. */
  returnsToLocal?: true;
  state: ReplicaState;
  /** How many files here are not on the site yet. */
  changes: number;
  /** The site is known to have changes that are not here. */
  incoming: boolean;
  /** When both sides last matched, ISO; `null` before the first time. */
  syncedAt: string | null;
  conflicts: ReplicaConflict[];
  /** Someone else's artifact: whose it is, and what the person may do with it on its site. Absent for the person's own. */
  owner?: { name: string };
  role?: ShareRole;
  /** `read_only`: the site does not let the person download it either, so nothing comes from there. */
  noDownload?: true;
  /** Live, and the site cannot be reached: what is written here now is not sent once it can (Docs and Sheets). */
  notSent?: true;
  /** Why the last sync failed, in English, with its code; `null` when it did not. `not_editor`: `read_only`, no failure. */
  error: { code: RemoteErrorCode; message: string } | null;
  /** `sharing.sync`: whether syncs start by themselves. */
  policy: 'auto' | 'manual';
}

/** What a sync did. Paths are relative to the artifact folder. */
export interface ReplicaSyncResult {
  status: ReplicaStatus;
  /** Files the site took from here, files brought home, and files where both sides' changes were joined. */
  sent: string[];
  received: string[];
  merged: string[];
  /** Comments and requests the site had for the artifact's agent, handed over. */
  delivered: number;
  /** Someone else's artifact: files changed here that the site lets only its owner change. They stay on this computer. */
  stays?: string[];
  /** The site does not show the person the artifact any more: this sync made the copy an artifact of this computer. */
  ended?: EndedCopy;
}

/**
 * A copy of an artifact someone else owns that is one no more: they took the person's access away, or deleted it.
 * Everything in the folder is as it was. Its site cannot tell the two apart for the person, so nobody claims to know.
 */
export interface EndedCopy {
  title: string;
  /** Whose it is, as the site named them last. */
  owner: string;
  siteName: string;
  /** Its address there. */
  url: string;
  /** When the copy ended, ISO. */
  at: string;
}

/** An answer to a conflict, or to many at once. */
export interface ConflictAnswer {
  /** A conflict's path; a file's, for every conflict in it; or `all`, for every one left. The ones that do not take `use` stay. */
  path: string;
  use: ConflictChoice;
}

/** The version of a conflict to read: the last synced one, this computer's, or the site's. */
export type ReplicaSide = 'base' | 'local' | 'site';

/** One version of a conflict's file, to read in a page. */
export interface ReplicaVersionText {
  /** `null` when it is not text (UTF-8), or longer than {@link REPLICA_TEXT_BYTES}. */
  text: string | null;
  /** The file's size. */
  bytes: number;
}

/** The longest version of a conflict a page is given as text, bytes. */
export const REPLICA_TEXT_BYTES = 256 * 1024;

/** The daemon's routes, after `/api/open-artifacts.`. All take `?id=` or `{id}`; writes are the person's or their agent's. */
export const REPLICA_ROUTES = {
  /**
   * `GET ?id=` → {@link ReplicaStatus}; 404 `not_found` for an artifact that is not published. Asks the site nothing, but
   * for one it would answer `localRefusal: 'site'` for: that site may have been updated, so it is asked first, for a moment.
   * `&front=1`: the artifact's page is in front again, which counts as opening it (a local copy that syncs by itself asks
   * its site for news then).
   */
  status: 'artifacts.sync',
  /** `POST {id, answers?}` → {@link ReplicaSyncResult}: syncs now, first applying the {@link ConflictAnswer}s given. */
  sync: 'artifacts.sync',
  /**
   * `POST {id, mode}` → {@link ReplicaStatus}. To `live` it syncs first and is refused (409 `conflict`) while a conflict
   * waits; to `local` it brings the site's version home first. 400 `unsupported` with why when it cannot be `local`.
   */
  mode: 'artifacts.sync.mode',
  /**
   * `GET ?id=&path=&side=base|local|site` → {@link ReplicaVersionText}: one version of a waiting conflict (its
   * {@link ReplicaConflict.files}; for a part of a file, the words or cells it is about), for the page to show side by
   * side. 404 `not_found` when that conflict is gone or that side has no file.
   */
  version: 'artifacts.sync.version',
  /**
   * `POST {link}` → {@link ReplicaPulled}: a copy here of an artifact on a connected site, by its address there. One of the
   * person's own, or one they may edit, becomes a copy that syncs; one they may only see or comment on, an artifact of this
   * computer that has no link to the site.
   */
  pull: 'artifacts.pull',
  /** `POST {id}` → `{}`: the person has read that the copy ended ({@link EndedCopy}); no page says it again. */
  ended: 'artifacts.sync.ended',
} as const;

/** What {@link REPLICA_ROUTES.pull} made. */
export interface ReplicaPulled {
  id: string;
  /** `open-artifacts://artifact/<id>`, and its page here. */
  url: string;
  view_url: string;
  /** `false`: the copy was here already. */
  created: boolean;
  /** An artifact of this computer with no link to the site; else a copy that syncs with it. */
  unlinked?: true;
  /** Someone else's: whose it is, and what the person may do with it there. */
  owner?: { name: string };
  role?: ShareRole;
  /** What there is to know of the copy, in a sentence each. */
  notes?: string[];
}

/** The daemon's event when a {@link ReplicaStatus} changed: `{type, id, status}` on the library's and the page's events. */
export const REPLICA_EVENT = 'artifacts/sync';

/** `sharing.syncEvery`: 0 is off; else minutes between checks of a site in the background. */
export const SYNC_EVERY_MIN = 5;
export const SYNC_EVERY_MAX = 1440;

/** The site and the id an artifact's address on a site names (`https://<site>/a/<id>`), or `null`. */
export function artifactAddress(link: unknown): { origin: string; id: string } | null {
  let url: URL;
  try {
    url = new URL(String(link ?? '').trim());
  } catch {
    return null;
  }
  const id = /^\/a\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  return (url.protocol === 'https:' || url.protocol === 'http:') && id && ARTIFACT_ID.test(id) ? { origin: url.origin, id } : null;
}
