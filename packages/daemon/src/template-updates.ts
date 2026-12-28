/**
 * Official templates kept up to date: before a new artifact is made with a template installed from the official
 * marketplace, a newer version of it is installed ({@link TemplateUpdates.latest}, called by `quickstart` and
 * `publish`). The marketplace's list is read again when it is old, so what is used is at most that old.
 *
 * Only what the person already agreed to changes by itself. It is left as it is, and the agent is told why, when the
 * new version asks for more (a capability or a site the installed one does not have), or when the installed files were
 * changed on this computer, which an update would replace. A type with a page of its own, and everything of any other
 * marketplace, is updated by the person only (`types.update`).
 *
 * Nothing waits for long: a list or a package that is slow to come is left for the next time, and the installed copy is
 * used. A package never replaces the folder after the call that wanted it has answered: an agent reads from it by then.
 */

import { compareVersions } from '@openartifactsai/harness-kit';
import { entryKey, isTemplateManifest } from '@openartifactsai/protocol';
import type { EntryPackage, Marketplaces } from './marketplaces.ts';
import { folderFacts, typeChanges, type TypeFacts } from './type-changes.ts';
import { folderDigest, installTypePackage, installedDirOf, installedEntry, readTypePackage } from './type-packages.ts';
import type { TypeRegistry } from './types.ts';
import { within } from './wait.ts';

/** How long a call waits for the official list to be read again, ms. */
export const LIST_WAIT_MS = 5_000;
/** How long a call waits for a new version's files, ms. */
export const PACKAGE_WAIT_MS = 15_000;

/** What became of a template that has a newer version. Versions are the template's own words for them. */
export type TemplateUpdate = { entry: string; from: string; to: string } & (
  | { state: 'updated' }
  /** Not installed: its files here were changed (`edited`), or the new version asks for the capabilities and sites in `more`. */
  | { state: 'held'; why: 'edited' }
  | { state: 'held'; why: 'asks-more'; more: string[] }
);

export interface TemplateUpdatesOptions {
  marketplaces: Pick<Marketplaces, 'latestOfficial' | 'entryPackage'>;
  registry: () => TypeRegistry;
  /** Ends the server working in an installed type's folder, before the folder is replaced. */
  release: (id: string) => Promise<unknown>;
  /** An installed type changed. */
  changed: () => void;
  log: (line: string) => void;
  /** Defaults: {@link LIST_WAIT_MS} and {@link PACKAGE_WAIT_MS}. */
  waits?: { list: number; package: number };
}

export class TemplateUpdates {
  private readonly running = new Map<string, Promise<TemplateUpdate | null>>();
  /** Packages on their way, by entry: one that came too late for its call is there for the next. */
  private readonly fetching = new Map<string, { at: string; got: Promise<EntryPackage> }>();

  private readonly o: TemplateUpdatesOptions;

  constructor(o: TemplateUpdatesOptions) {
    this.o = o;
  }

  /**
   * Brings the installed template `id` to what the official marketplace lists. Null: it is current, it is not one of
   * the official marketplace's templates, or it could not be told or fetched now. Never throws: the installed copy
   * works. Two calls at once share one.
   */
  latest(id: string): Promise<TemplateUpdate | null> {
    const running = this.running.get(id);
    if (running) return running;
    const work = this.update(id)
      .catch((error: unknown) => {
        this.o.log(`template update of ${id}: ${(error as Error)?.message ?? error}`);
        return null;
      })
      .finally(() => this.running.delete(id));
    this.running.set(id, work);
    return work;
  }

  private async update(id: string): Promise<TemplateUpdate | null> {
    const known = installedEntry(id);
    if (!known?.marketplace) return null;
    const listed = await this.o.marketplaces.latestOfficial(known, this.o.waits?.list ?? LIST_WAIT_MS);
    if (!listed?.entry.digest || listed.entry.digest === known.digest) return null;
    // A list older than the install (our website's copy, read while GitHub gives none) takes nothing back.
    if (compareVersions(listed.entry.version, known.version) < 0) return null;
    const dir = installedDirOf(id);
    const here = folderFacts(dir);
    if (!here.manifest || !isTemplateManifest(here.manifest)) return null;

    const entry = entryKey(known.marketplace.slug, known.marketplace.name);
    const about = { entry, from: String(here.manifest.version ?? known.version), to: listed.entry.version };
    if (folderDigest(dir) !== known.digest) return { ...about, state: 'held', why: 'edited' };
    const asked = asksMore(here, listed.entry);
    if (asked.length) return { ...about, state: 'held', why: 'asks-more', more: asked };

    const got = await this.fetched(entry, listed.at);
    if (!got) {
      this.o.log(`template update of ${id}: ${entry} ${listed.entry.version} did not come in time; ${about.from} is used`);
      return null;
    }
    const pkg = await readTypePackage(got.bytes, got.source, { as: id, registry: this.o.registry(), entry });
    // It got a page of its own: another kind of thing than the person installed.
    if (!pkg.preview.template) return null;
    const more = asksMore(here, pkg.preview);
    if (more.length) return { ...about, state: 'held', why: 'asks-more', more };
    await this.o.release(id);
    // The files took a while to come: the person may have uninstalled it, updated it or changed a file meanwhile.
    if (installedEntry(id)?.digest !== known.digest) return null;
    if (folderDigest(dir) !== known.digest) return { ...about, state: 'held', why: 'edited' };
    const installed = await installTypePackage(pkg, { expectUid: known.uid, marketplace: got.marketplace });
    this.o.log(`audit: automatically updated the official template ${id} from ${about.from} to ${installed.version} (uid ${installed.uid}, sha256 ${installed.sha256}) from ${installed.source} at ${installed.dir}`);
    this.o.changed();
    return { ...about, to: installed.version, state: 'updated' };
  }

  /** The files of `entry` at the commit `at`; undefined when they take too long (they are kept for the next call). */
  private async fetched(entry: string, at: string): Promise<EntryPackage | undefined> {
    let fetch = this.fetching.get(entry);
    if (fetch?.at !== at) {
      const started = { at, got: this.o.marketplaces.entryPackage(entry) };
      started.got.catch(() => this.fetching.get(entry) === started && this.fetching.delete(entry));
      this.fetching.set(entry, started);
      fetch = started;
    }
    const got = await within(fetch.got, this.o.waits?.package ?? PACKAGE_WAIT_MS);
    if (got) this.fetching.delete(entry);
    return got;
  }
}

/** The capabilities and sites `after` asks for that `before` does not. */
function asksMore(before: TypeFacts, after: Pick<TypeFacts, 'capabilities' | 'network'>): string[] {
  const { capabilities, network } = typeChanges(before, { ...before, capabilities: after.capabilities, network: after.network });
  return [...capabilities.added, ...network.added];
}
