/**
 * A copy here of an artifact the person has on a connected site, made from its address there (`<site>/a/<id>`): made on
 * another computer, or on the site itself. It keeps its id, so the site knows both as one artifact, and is worked on as
 * a local copy where its type can be, else live.
 *
 * An artifact someone else owns becomes a local copy too, when the person may edit it there. One they may only see or
 * comment on makes a new artifact of this computer, with an id of its own and no link to the site.
 *
 * An id that is here already is never written over: one linked to that site is the answer, anything else is refused.
 * The folder is unpacked beside its place and moved there whole; the contents both sides agree on are kept before the
 * record is written, so a pull cut off at any point leaves no artifact that is half here.
 */

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  OpenArtifactsError,
  artifactAddress,
  artifactUrl,
  capabilitiesProblem,
  linkSynced,
  readWebShareOrigin,
  type ArtifactRecord,
  type ArtifactRemote,
  type LinkArtifactSummary,
  type LinkManifest,
} from '@openartifactsai/protocol';
import { WorkspaceDirectory } from '@openartifactsai/protocol/workspace-files';
import { readArtifactArchive, unpackArtifactArchive } from '../artifact-import.ts';
import { FolderEtags, etagNow, etagOf } from '../link-files.ts';
import type { LinkHub } from '../link.ts';
import type { LinkClient } from '../remote.ts';
import { files, inside, writeFileAtomic, writeJson } from '../paths.ts';
import { sharedRestriction } from '../restriction.ts';
import type { ArtifactStore } from '../store.ts';
import { markerTemplate } from '../tools.ts';
import type { TypeRegistry } from '../types.ts';
import { keptOrigin } from '../web-share-flatten.ts';
import { newCopyState, type ReplicaStore } from './store.ts';
import type { CopyPaths } from './stores.ts';
import type { PulledCopy } from './types.ts';

export interface PullOptions {
  hub: LinkHub;
  store: ArtifactStore;
  kept: ReplicaStore;
  types: TypeRegistry;
  /** Where a new artifact of that title goes: a folder that is not there yet, absolute. */
  place: (title: string) => string;
  /** The workspace whose types count, `null` for none. */
  workspace: () => string | null;
  /** Whether it can be worked on as a local copy. */
  isLocal: (record: ArtifactRecord) => Promise<boolean>;
  /** Which of its paths a sync joins. */
  pathsOf: (record: ArtifactRecord) => CopyPaths;
  /** Adds an archive as a new artifact with no link to a site. */
  unlinked?: (zip: Uint8Array, what: { label: string; title: string }) => Promise<ArtifactRecord>;
  /** What the person calls the site. */
  siteName: (name: string) => string;
  log: (line: string) => void;
}

type Theirs = Required<Pick<LinkManifest, 'owner' | 'role'>>;

/** Times the site may change the artifact while it is brought here, before that is given up. */
const TRIES = 3;

const originOf = (host: string): string | null => {
  try {
    return new URL(host).origin;
  } catch {
    return null;
  }
};

export async function pullArtifact(link: string, o: PullOptions): Promise<PulledCopy> {
  const address = artifactAddress(link);
  if (!address) throw new OpenArtifactsError('invalid_argument', `${JSON.stringify(link)} is not an artifact's address on a site.`, { fix: 'Give the address of its page on the site: https://<site>/a/<id>.' });
  const { origin, id } = address;
  const remotes = Object.entries(o.hub.remotes.list()).filter(([, remote]) => originOf(remote.host) === origin);
  const name = (remotes.find(([, remote]) => !!remote.refreshToken) ?? remotes[0])?.[0];
  if (!name) throw new OpenArtifactsError('not_found', `This computer is not connected to ${origin}.`, { status: 404, fix: `Sign in to its site first: open-artifacts site add ${origin}.` });

  /** What is here under that id: the answer when it is this one, a refusal when it is another. */
  const isHere = (): boolean => {
    const record = o.store.get(id);
    if (!record) return false;
    if (record.remote?.name === name) return true;
    throw new OpenArtifactsError('conflict', `${artifactUrl(id)} is on this computer already, ${record.remote ? `published to ${record.remote.name}` : 'and not linked to that site'}: it is not written over.`, {
      status: 409,
      fix: `Its folder is ${record.root}. Delete it from the library here first, or keep working on the one that is here.`,
    });
  };
  const already = (): PulledCopy => {
    const { owner, role } = o.store.require(id).remote ?? {};
    return { id, created: false, ...(owner && role ? { owner, role } : {}) };
  };
  if (isHere()) return already();
  const trashed = o.store.trashed(id);
  if (trashed && existsSync(trashed.root)) {
    throw new OpenArtifactsError('conflict', `${artifactUrl(id)} was deleted from the library here, and its folder is still at ${trashed.root}: it is not written over.`, {
      status: 409,
      fix: 'Restore it from the library, or delete that folder and take the artifact from the site again.',
    });
  }

  const client = o.hub.client(name);
  if (!client.signedIn()) throw new OpenArtifactsError('unauthorized', `not signed in to ${name}`, { status: 401, fix: `Sign in again: open-artifacts remote add ${name} ${client.host}` });
  const own = (await client.artifacts()).find((artifact) => artifact.id === id);
  const theirs = own ? null : await someoneElses(id, { client, name, origin }, o);
  if (theirs && theirs.role !== 'editor') return unlinked(id, theirs, { client, name, origin }, o);
  const there: Pick<LinkArtifactSummary, 'id' | 'title' | 'url'> = own ?? { id, title: theirs!.title, url: `${client.host}/a/${id}` };
  const missing = (type: string, why: string): OpenArtifactsError =>
    new OpenArtifactsError('type_missing', `"${there.title}" is made with the type ${type}, and ${why}.`, { fix: `Install it first: open-artifacts types install ${origin}/t/${type}` });
  if (own && !o.types.get(own.type, o.workspace())) throw missing(own.type, 'it is not installed here');

  for (let attempt = 1; ; attempt++) {
    // Its change number before its files: whatever changes while they come is newer than it.
    const manifest = await client.manifest(id);
    const zip = await client.export(id);
    const read = await readArtifactArchive(zip, `${origin}/a/${id}`, { registry: o.types, workspace: o.workspace() }).catch((error: unknown) => {
      // Of someone else's artifact only the archive says which type it is.
      throw own && (error as OpenArtifactsError).code === 'type_missing' ? missing(own.type, 'the one of that id here is another type') : error;
    });
    if (isHere()) return already();
    if (theirs && !(await o.isLocal({ id, root: '', type: read.type.id, typeSource: read.type.scope, remote: { name } } as ArtifactRecord))) {
      throw new OpenArtifactsError('unsupported', `${o.siteName(name)} needs an update before Docs and Sheets can be edited on this computer.`, { status: 400, fix: `Edit it on its page there: ${there.url}` });
    }
    const { root } = await unpackArtifactArchive(zip, read, o.place(manifest.title || there.title || read.top));
    try {
      const base = await settle(root, manifest, (path) => client.readFile(id, path));
      if (base) {
        const isLocal = await o.isLocal({ id, root, type: read.type.id, remote: { name } } as ArtifactRecord);
        return add({ root, base, manifest, there, raw: read.marker.raw, typeUid: read.marker.typeUid, typeSource: read.marker.typeSource, name, host: client.host, type: read.type, isLocal }, o, isHere);
      }
    } catch (error) {
      rmSync(root, { recursive: true, force: true });
      throw error;
    }
    rmSync(root, { recursive: true, force: true });
    if (attempt >= TRIES) throw new OpenArtifactsError('error', 'The artifact on the site kept changing while it was brought here.', { fix: 'Try again in a moment.' });
  }
}

interface Site {
  client: LinkClient;
  name: string;
  origin: string;
}

/** Until when a site is taken to be as it said, ms. */
const HELLO_MS = 5 * 60_000;

/** Whose an artifact is that is not the person's own, and what they may do with it, before anything is made here. */
async function someoneElses(id: string, { client, name, origin }: Site, o: PullOptions): Promise<Theirs & { title: string }> {
  // One that was updated since it was asked can do it now.
  if (!(await o.hub.sharesCopies(name, HELLO_MS)) && !(await o.hub.sharesCopies(name, 0))) {
    throw new OpenArtifactsError('unsupported', `${id} is not one of your own artifacts on ${origin}, and ${o.siteName(name)} needs an update before someone else's can be copied to this computer.`, {
      status: 400,
      fix: 'Whoever runs the site can update it. Until then, work on the artifact on its page there.',
    });
  }
  const manifest = await client.manifest(id).catch((error: unknown) => {
    if ((error as OpenArtifactsError).status !== 404) throw error;
    return null;
  });
  if (!manifest?.role || !manifest.owner) {
    throw new OpenArtifactsError('not_found', `${origin} has no artifact ${id} that you may open.`, { status: 404, fix: "Check the address, and that its owner shared it with you there. An artifact shared to the web is copied with its copy link." });
  }
  return { owner: { name: String(manifest.owner.name ?? '') }, role: manifest.role, title: manifest.title };
}

/** A copy with no link to the site, for a person who may see the artifact there, not edit it. */
async function unlinked(id: string, { owner, role, title }: Theirs & { title: string }, { client, name, origin }: Site, o: PullOptions): Promise<PulledCopy> {
  if (!o.unlinked) throw new OpenArtifactsError('unsupported', 'This daemon makes no copies of artifacts that do not sync.');
  const record = await o.unlinked(await client.export(id), { label: `${origin}/a/${id}`, title });
  const may = role === 'commenter' ? 'comment on' : 'view';
  o.log(`sync: ${record.id} is a copy of ${origin}/a/${id} that does not sync: the person may ${may} that one`);
  return {
    id: record.id,
    created: true,
    unlinked: true,
    owner,
    role,
    notes: [`This is ${owner.name ? `${owner.name}'s` : "someone else's"} artifact on ${o.siteName(name)}, and you may ${may} it there, not edit it: the copy is an artifact of its own on this computer, and it does not sync. ${owner.name || 'Its owner'} can make you an editor there; then the same link makes a copy that syncs.`],
  };
}

/**
 * Makes the unpacked folder what the manifest says, where the site changed between the two, and answers both sides'
 * etags; `null` when a file has changed again since.
 */
async function settle(root: string, manifest: LinkManifest, readFile: (path: string) => Promise<{ bytes: Uint8Array } | null>): Promise<Record<string, string> | null> {
  const here = new FolderEtags().scan(root, true);
  const base: Record<string, string> = {};
  for (const path of Object.keys(manifest.files).sort()) {
    const etag = manifest.files[path]?.etag;
    if (!linkSynced(path) || typeof etag !== 'string') continue;
    if (here.get(path) !== etag) {
      const got = await readFile(path);
      if (!got || etagOf(got.bytes) !== etag) return null;
      writeFileAtomic(inside(root, path), got.bytes);
    }
    base[path] = etag;
  }
  for (const path of here.keys()) if (!(path in base)) rmSync(inside(root, path), { force: true });
  return base;
}

interface Pulled {
  root: string;
  base: Record<string, string>;
  manifest: LinkManifest;
  there: Pick<LinkArtifactSummary, 'id' | 'title' | 'url'>;
  raw: Record<string, unknown>;
  typeUid: string | null;
  typeSource: string | null;
  name: string;
  host: string;
  type: { id: string; scope: ArtifactRecord['typeSource']; formatVersion: string | null };
  /** It becomes a local copy. */
  isLocal: boolean;
}

/** The record of an unpacked folder, in one write, with what a sync needs kept before it. */
function add(p: Pulled, o: PullOptions, isHere: () => boolean): PulledCopy {
  const { id } = p.there;
  if (isHere()) {
    rmSync(p.root, { recursive: true, force: true });
    return { id, created: false };
  }
  const title = (p.manifest.title || p.there.title || 'Untitled').slice(0, 200);
  const isPage = p.type.id === 'page' && p.type.scope === 'builtin';
  const declared = isPage && p.raw.capabilities !== undefined && !capabilitiesProblem(p.raw.capabilities) ? (p.raw.capabilities as Record<string, unknown>) : null;
  const capabilities = declared && Object.keys(declared).length ? declared : null;
  const remote: ArtifactRemote = {
    name: p.name,
    host: p.host,
    url: p.there.url || `${p.host}/a/${id}`,
    base: p.base,
    syncedAt: new Date().toISOString(),
    ...(isPage ? { capabilities: capabilities ?? {} } : {}),
  };
  const local = p.isLocal;
  const { owner, role } = p.manifest;
  const theirs = owner && role ? { owner: { name: String(owner.name ?? '') }, role } : {};
  if (local) {
    remote.mode = 'local';
    Object.assign(remote, theirs);
    if (p.manifest.change !== undefined) Object.assign(remote, { change: p.manifest.change, seen: p.manifest.change });
    o.kept.remove(id);
    const { isCarried, isTheirs } = o.pathsOf({ id, root: p.root, type: p.type.id, remote } as ArtifactRecord);
    for (const [path, etag] of Object.entries(p.base)) {
      if (path.startsWith('_blobs/') || !isCarried(path) || isTheirs(path) || etagNow(p.root, path) !== etag) continue;
      o.kept.put(id, readFileSync(inside(p.root, path)), etag);
    }
    o.kept.write(id, { ...newCopyState(), title });
  }
  const template = markerTemplate(new WorkspaceDirectory(p.root));
  const restricted = owner && role ? sharedRestriction(p.type.id) : null;
  // The trash's record of an earlier one, whose folder is gone, would be put back over this one.
  rmSync(join(files.trash(), `${id}.json`), { force: true });
  const record = o.store.create({
    id,
    root: p.root,
    type: p.type.id,
    typeSource: p.type.scope,
    typeRelease: p.type.formatVersion,
    typeUid: p.typeUid,
    typeFrom: p.typeSource,
    owner: null,
    title,
    capabilities,
    remote,
    ...(template ? { template } : {}),
    ...(restricted ? { restricted } : {}),
  });
  try {
    const said = readWebShareOrigin(JSON.stringify(p.raw));
    const marker = join(p.root, '.artifact.json');
    const next = said && keptOrigin(said as unknown as Record<string, unknown>, JSON.parse(readFileSync(marker, 'utf8')) as Record<string, unknown>);
    if (next) writeJson(marker, next);
  } catch (error) {
    o.log(`sync: ${id}: its marker does not say where it came from first: ${(error as Error)?.message ?? error}`);
  }
  // A page's own title may be another one than the artifact's name on the site: not taken for a new name here.
  const named = o.hub.localName(id);
  if ('manualTitleSource' in named) o.store.update(id, { ...named, updatedAt: record.updatedAt });
  o.log(`sync: ${id} came from ${remote.url} to ${p.root}, as a ${local ? 'local copy' : 'live artifact'}`);
  o.hub.track(id);
  if (local) void o.hub.sayCopies(p.name, [id]);
  else {
    o.hub.connect(p.name);
    o.hub.agentsChanged();
  }
  return { id, created: true, ...theirs };
}
