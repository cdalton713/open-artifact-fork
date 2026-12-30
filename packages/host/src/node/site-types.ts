/**
 * The Node site's published types (the catalog's rows are `core/catalog/site-types.ts`'s): their packages and files
 * on disk, and what the frame engine runs for an artifact of one.
 *
 *     <dataDir>/types/<uid>/<version>/package.oatype   the package as published (what `types.archive` sends)
 *     <dataDir>/types/<uid>/<version>/files/           its folder unpacked (plain files, never run on the host)
 *
 * With `OA_ARTIFACTS_URL` the packages are kept in that store (`types/<uid>/<version>/package.oatype`), and the folder is
 * filled from it at start.
 *
 * A package is read exactly as `open-artifacts types install` reads one (`checkTypePackage`: the zip, the entries, the
 * manifest, the id, the literal declaration), and a site takes only a type its frame engine runs as it is: an
 * `index.html` with a `// artifact.json` declaration, no `entry` (no server of its own) and not a page type
 * (`openArtifacts.style: "page"`, whose artifacts bring their own pages). Nothing from a package runs here: its pages
 * run on the artifact's page host, restricted, under a CSP made from its manifest's `openArtifacts.network` list.
 *
 * Each type id keeps one {@link FrameTypeSource} whose files move to the new version when one is published: an open
 * artifact sees its fingerprint change and its pages reload (`FrameEngine.typeChanged`). A delisted type keeps
 * running for the artifacts of it.
 */

import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { installedTypeCsp, OpenArtifactsError, parseTitleFrom, TYPE_PACKAGE_LIMITS, titleInFile } from '@openartifactsai/protocol';
import { localTypeSource, type FrameTypeSource } from '@openartifactsai/server-sdk/frame';
import { checkTypePackage } from '@openartifactsai/server-sdk/type-package';
import { moveIntoPlace, unpackZip, ZipRefusal } from '@openartifactsai/server-sdk/zip';
import { SITE_TYPE_UID, SITE_TYPE_VERSION, SiteTypes, type SiteTypeCandidate, type SiteTypeRow } from '../core/catalog/site-types.ts';
import { SITE_TYPE_SKILL_MAX, type SiteTypeServices } from '../core/link/services.ts';
import type { SqlDriver } from '../core/catalog/driver.ts';
import type { SiteFrameType, SiteFrameTypes } from './frames.ts';
import { eachOf, type ObjectStore } from './object-store.ts';

/** The frame engine's side of the published types. */
export interface NodeSiteTypes {
  /** The frame type of a published type's id (listed or delisted), or null. */
  frameType(type: string): SiteFrameType | null;
  /** The row of a published type's id, or undefined. */
  row(type: string): SiteTypeRow | undefined;
  /** The ids of every published type (delisted ones too). */
  ids(): string[];
  /** Reads the rows (at start). */
  load(): Promise<void>;
  /** The title an artifact's own files hold at its type's `titleFrom`, or undefined. */
  contentTitle(type: string, root: string): Promise<string | undefined>;
  /** The Link's services; `changed` hears each type whose files or listing changed (open artifacts reload). */
  services(changed: (type: string) => void): SiteTypeServices;
}

/** Where one version is kept. */
export const siteTypeDir = (dataDir: string, uid: string, version: string): string => join(dataDir, 'types', uid, version);

/** The source the frame engine runs a published type from: its current version's folder, swapped on a new version. */
class SwappableSource implements FrameTypeSource {
  #inner: FrameTypeSource;
  #stamp: string;
  constructor(dir: string, stamp: string) {
    this.#inner = localTypeSource(dir);
    this.#stamp = stamp;
  }
  swap(dir: string, stamp: string): void {
    this.#inner = localTypeSource(dir);
    this.#stamp = stamp;
  }
  get label(): string {
    return this.#inner.label;
  }
  fingerprint(): string {
    return this.#stamp;
  }
  declaration() {
    return this.#inner.declaration();
  }
  manifest() {
    return this.#inner.manifest();
  }
  indexHtml() {
    return this.#inner.indexHtml();
  }
  file(rel: string) {
    return this.#inner.file(rel);
  }
}

const stampOf = (row: SiteTypeRow): string => `${row.uid}@${row.version}:${row.sha256.slice(0, 16)}`;

/** The published types of a Node site over its catalog's database. */
export function nodeSiteTypes(input: { dataDir: string; driver: SqlDriver; log?: (line: string) => void; store?: ObjectStore | null }): NodeSiteTypes {
  const { store } = input;
  const packageKey = (uid: string, version: string): string => `types/${uid}/${version}/package.oatype`;
  const rows = new Map<string, SiteTypeRow>();
  const sources = new Map<string, { source: SwappableSource; type: SiteFrameType }>();
  const filesOf = (row: SiteTypeRow): string => join(siteTypeDir(input.dataDir, row.uid, row.version), 'files');

  const put = (row: SiteTypeRow): void => {
    rows.set(row.id, row);
    const have = sources.get(row.id);
    const policy = { contentSecurityPolicy: installedTypeCsp(row.network), allowedNetworkOrigins: [...row.network] };
    if (have) {
      have.source.swap(filesOf(row), stampOf(row));
      have.type.policy = policy;
      return;
    }
    const source = new SwappableSource(filesOf(row), stampOf(row));
    sources.set(row.id, { source, type: { source, page: false, policy } });
  };

  /** Puts a package's files, and the package itself, in the version's folder. */
  const unpack = async (uid: string, version: string, bytes: Uint8Array, entries: Awaited<ReturnType<typeof checkTypePackage>>['files']): Promise<void> => {
    const dir = siteTypeDir(input.dataDir, uid, version);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    let temp: string;
    try {
      // Plain files only: nothing of a package looks runnable on the host.
      temp = (await unpackZip(bytes, entries.map((f) => ({ ...f, mode: 0o644 })), join(dir, 'files'), TYPE_PACKAGE_LIMITS.totalBytes)).temp;
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      if (error instanceof ZipRefusal) throw new OpenArtifactsError(error.code === 'too_large' ? 'too_large' : 'bad_archive', `The package: ${error.message}`);
      throw error;
    }
    await moveIntoPlace(temp, join(dir, 'files'));
    // Last: with it there, the files are too.
    await writeFile(join(dir, 'package.oatype'), bytes, { mode: 0o644 });
  };
  /** With a store: the current version's files on this disk, from the store; or, from before the site used one, there. */
  const bring = async (row: SiteTypeRow, from: ObjectStore): Promise<void> => {
    const key = packageKey(row.uid, row.version);
    const here = await readFile(join(siteTypeDir(input.dataDir, row.uid, row.version), 'package.oatype')).catch(() => null);
    // Of an earlier publication of this version, when this disk was away for the last one: not it.
    if (here && createHash('sha256').update(here).digest('hex') === row.sha256) return void (await from.put(key, here, { match: null }));
    const kept = await from.get(key);
    // One type that is missing or damaged does not keep the site from starting.
    const skip = (why: string): void => input.log?.(`types: ${row.id} ${row.version} cannot run: ${why} (${from.place}/${key}).`);
    if (!kept) return skip('its package is missing');
    if (createHash('sha256').update(kept.bytes).digest('hex') !== row.sha256) return skip('its package is not the one published');
    try {
      await unpack(row.uid, row.version, kept.bytes, (await checkTypePackage(kept.bytes, 'The package')).files);
    } catch (error) {
      skip(error instanceof Error ? error.message : String(error));
    }
  };

  return {
    frameType: (type) => sources.get(type)?.type ?? null,
    row: (type) => rows.get(type),
    ids: () => [...rows.keys()],

    async load() {
      const all = await new SiteTypes(input.driver).all();
      if (store) await eachOf(all, 4, (row) => bring(row, store));
      for (const row of all) put(row);
    },

    async contentTitle(type, root) {
      const spec = sources.get(type)?.source.manifest().titleFrom;
      const parsed = typeof spec === 'string' ? parseTitleFrom(spec) : null;
      if (!parsed) return undefined;
      const text = await readFile(join(root, ...parsed.file.split('/')), 'utf8').catch(() => null);
      return text === null ? undefined : titleInFile(parsed.file, text, parsed.pointer)?.trim().slice(0, 200) || undefined;
    },

    services(changed) {
      return {
        async read(bytes): Promise<SiteTypeCandidate> {
          const pkg = await checkTypePackage(bytes, 'The package', { idFix: 'Give the type another slug in its artifact-type.json.' });
          const manifest = pkg.manifest as Record<string, unknown> & { entry?: unknown; openArtifacts?: { style?: unknown } };
          if (manifest.entry !== undefined) throw new OpenArtifactsError('unsupported', `${pkg.id} has an entry (a server of its own): a site runs only types that are pages.`);
          if (manifest.openArtifacts?.style === 'page') throw new OpenArtifactsError('unsupported', `${pkg.id} is a page type (openArtifacts.style "page"): a site runs page artifacts as its own page type.`);
          if (!pkg.declared) throw new OpenArtifactsError('unsupported', `${pkg.id} has no index.html with a // artifact.json declaration: a site runs only types that are pages.`);
          if (!SITE_TYPE_UID.test(pkg.uid)) throw new OpenArtifactsError('invalid_argument', `The package's uid ${JSON.stringify(pkg.uid)} is not one a site keeps.`);
          if (!SITE_TYPE_VERSION.test(pkg.version)) throw new OpenArtifactsError('invalid_argument', `The package's version ${JSON.stringify(pkg.version)} is not one a site keeps.`);
          return {
            id: pkg.id,
            uid: pkg.uid,
            name: pkg.name,
            version: pkg.version,
            description: pkg.description,
            sha256: pkg.sha256,
            bytes: pkg.bytes,
            capabilities: pkg.capabilities,
            network: pkg.network,
            // Kept for `store`: the checked entries (not part of the row).
            ...({ [CHECKED]: pkg } as object),
          };
        },

        async store(candidate, bytes) {
          const pkg = (candidate as { [CHECKED]?: Awaited<ReturnType<typeof checkTypePackage>> })[CHECKED] ?? (await checkTypePackage(bytes, 'The package'));
          await unpack(candidate.uid, candidate.version, bytes, pkg.files);
          await store?.put(packageKey(candidate.uid, candidate.version), bytes);
        },

        async package(uid, version) {
          if (!SITE_TYPE_UID.test(uid) || !SITE_TYPE_VERSION.test(version)) return null;
          const here = await readFile(join(siteTypeDir(input.dataDir, uid, version), 'package.oatype')).catch(() => null);
          return here ?? (await store?.get(packageKey(uid, version)))?.bytes ?? null;
        },

        async removeFiles(uid, version) {
          if (!SITE_TYPE_UID.test(uid) || (version !== undefined && !SITE_TYPE_VERSION.test(version))) return;
          await rm(version === undefined ? join(input.dataDir, 'types', uid) : siteTypeDir(input.dataDir, uid, version), { recursive: true, force: true });
          if (store && version !== undefined) await store.delete(packageKey(uid, version));
          else if (store) await eachOf(store.list(`types/${uid}/`), 4, (key) => store.delete(key));
        },

        async activated(row) {
          put(row);
          changed(row.id);
        },

        async removed(row) {
          rows.delete(row.id);
          sources.delete(row.id);
          changed(row.id);
        },

        async skill(uid, version) {
          if (!SITE_TYPE_UID.test(uid) || !SITE_TYPE_VERSION.test(version)) return null;
          const files = join(siteTypeDir(input.dataDir, uid, version), 'files');
          const manifest = await readFile(join(files, 'artifact-type.json'), 'utf8').then((text) => JSON.parse(text) as { skill?: unknown }).catch(() => null);
          // The package check kept the manifest's `skill` a plain relative path; read it as one all the same.
          const named = typeof manifest?.skill === 'string' ? manifest.skill : 'SKILL.md';
          if (named.startsWith('/') || named.includes('\\') || named.split('/').some((part) => part === '..' || part === '')) return null;
          const text = await readFile(join(files, ...named.split('/')), 'utf8').catch(() => null);
          return text === null ? null : text.slice(0, SITE_TYPE_SKILL_MAX);
        },
      };
    },
  };
}

/**
 * How an artifact archive names a published type: its `.artifact.json` `type` (the id) and `typeUid`. The marker
 * types to take and the check of a marker: a published id with another uid is `type_mismatch`, one with no uid too;
 * an id that is neither built in nor published is `type_missing`, naming the id and uid; a delisted type takes no new
 * artifacts. `builtIn` says which ids the site runs itself.
 */
export function siteTypeImport(site: NodeSiteTypes | null, builtIn: (type: string) => boolean): { markerTypes: string[]; inspect: (marker: Record<string, unknown> | null) => void } {
  return {
    markerTypes: site ? site.ids() : [],
    inspect(marker) {
      const type = typeof marker?.type === 'string' ? marker.type : null;
      if (!type || builtIn(type)) return;
      const uid = typeof marker?.typeUid === 'string' && marker.typeUid ? marker.typeUid : null;
      if (!site) {
        throw new OpenArtifactsError('type_missing', `The archive was made with the type ${type}, and this site runs no published types: its app and its artifacts share one domain (OA_CONTENT_SAME_SITE=true).`, {
          fix: 'Publish it to a site with a separate domain for its artifacts.',
        });
      }
      const row = site.row(type);
      if (!row) {
        throw new OpenArtifactsError('type_missing', `The archive was made with the type ${type}${uid ? ` (uid ${uid})` : ''}, and this site has no published type ${uid ? 'with that id and uid' : 'with that id'}.`, {
          fix: `Publish the type to this site first (open-artifacts types publish ${type} --remote <site>), or publish the artifact with --with-type.`,
        });
      }
      if (!uid) throw new OpenArtifactsError('type_mismatch', `The archive names the type ${type} without its uid, so it cannot be told from the type ${type} published here (uid ${row.uid}).`, { fix: 'Publish it from the computer that made it: its .artifact.json there carries the type\'s uid.' });
      if (uid !== row.uid) {
        throw new OpenArtifactsError('type_mismatch', `The archive was made with the type ${type} (uid ${uid}), but the type ${type} published on this site is another one (uid ${row.uid}).`, {
          fix: 'Give one of the two types another id, then publish the type and the artifact again.',
        });
      }
      if (row.unpublished) throw new OpenArtifactsError('not_granted', `The type ${type} was unpublished from this site: it takes no new artifacts.`, { fix: `Publish the type again (open-artifacts types publish ${type} --remote <site>), then publish the artifact.` });
    },
  };
}

const CHECKED = Symbol('open-artifacts.site-type.checked');

/** The site's frame types: the built-in ones, then the published ones. */
export function withSiteTypes(base: SiteFrameTypes, site: NodeSiteTypes | null): SiteFrameTypes {
  if (!site) return base;
  return { typeOf: (type) => base.typeOf(type) ?? site.frameType(type), client: base.client };
}
