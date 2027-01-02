/**
 * `open-artifacts marketplace build [dir] [--check]`: writes a marketplace's lock (`marketplace.lock.json`, beside its
 * `marketplace.json`) from its entries, in the command line's own process (no daemon).
 *
 * Each folder entry must pass `types check --for-share` first (an error refuses the whole build); its files are listed
 * with their size and sha256, and their content digest. A packed entry is fetched and checked against its sha256; a
 * folder of another GitHub repository is read at its ref. The lock holds no dates, so the same entries write the same
 * lock: `--check` builds it in memory and compares it with the one there (CI keeps a lock from going stale).
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { MARKETPLACE_ALT_DIR, MARKETPLACE_FILE, MARKETPLACE_LOCK_FILE, OpenArtifactsError, type MarketplaceLock, type MarketplaceLockEntry, type MarketplaceLockFile, type OpenArtifactsSettings } from '@openartifactsai/protocol';
import { writeFileAtomic } from './paths.ts';
import { declaredCapabilities, entryWhere, githubCommit, githubPlace, loadPackageEntry, lockEntryOf, parseIndex, refText } from './marketplaces.ts';
import { checkType, packageFolderEntries } from './type-authoring.ts';
import { listingDigest, packageDigest } from './type-changes.ts';
import type { TypeRegistry } from './types.ts';

/** What `marketplace build` answers. */
export interface MarketplaceBuildResult {
  /** The lock's path. */
  file: string;
  name: string;
  entries: number;
  /** `--check`: whether the lock there is the one the entries make now. Without `--check`: whether it was rewritten. */
  ok: boolean;
  changed: boolean;
  /** `--check` with a stale lock: the entries that differ (or are missing or extra), by slug or source. */
  stale?: string[];
  notes: string[];
}

const hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The index of the marketplace in `dir`: `marketplace.json`, else `.open-artifacts/marketplace.json`. */
function indexFileOf(dir: string): string {
  for (const file of [join(dir, MARKETPLACE_FILE), join(dir, MARKETPLACE_ALT_DIR, MARKETPLACE_FILE)]) if (existsSync(file)) return file;
  throw new OpenArtifactsError('not_found', `${dir} has no ${MARKETPLACE_FILE} (nor ${MARKETPLACE_ALT_DIR}/${MARKETPLACE_FILE}).`, {
    fix: 'Write marketplace.json: { "schema": 1, "name": "<name>", "entries": [{ "source": "./types/<slug>" }] }.',
  });
}

/** The lock of one folder entry of the marketplace: checked for sharing, its files hashed. */
function folderEntry(root: string, ref: MarketplaceLockEntry['ref'], folder: string, o: { settings: OpenArtifactsSettings; registry: TypeRegistry }): MarketplaceLockEntry {
  const dir = resolve(root, ...folder.split('/'));
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new OpenArtifactsError('not_found', `${refText(ref)}: ${dir} is not a folder.`);
  const check = checkType(dir, { settings: o.settings, registry: o.registry, workspace: null, forShare: true });
  if (!check.ok) {
    throw new OpenArtifactsError('invalid_argument', `${refText(ref)} is not ready to share:\n${check.errors.map((e) => `    - ${e.message}`).join('\n')}`, {
      fix: `Fix what open-artifacts types check ${dir} --for-share lists, then build again.`,
    });
  }
  const files: MarketplaceLockFile[] = packageFolderEntries(dir)
    .filter((e) => e.kind === 'file')
    .map((e) => {
      const bytes = readFileSync(join(dir, ...e.path.split('/')));
      return { path: e.path, size: bytes.length, sha256: hex(bytes) };
    });
  const manifest = JSON.parse(readFileSync(join(dir, 'artifact-type.json'), 'utf8')) as unknown;
  const html = existsSync(join(dir, 'index.html')) ? readFileSync(join(dir, 'index.html')) : null;
  return lockEntryOf(ref, manifest, { capabilities: declaredCapabilities(html), paths: files.map((f) => f.path), files, digest: listingDigest(files) });
}

/** The lock of one entry that is not a folder of the marketplace: a package, or a folder of another repository. */
async function outsideEntry(ref: MarketplaceLockEntry['ref']): Promise<MarketplaceLockEntry> {
  const where = entryWhere(ref);
  if (where.kind === 'package') {
    const { bytes, pkg } = await loadPackageEntry(where);
    return lockEntryOf(ref, pkg.manifest, { capabilities: pkg.capabilities, paths: pkg.files.map((f) => f.path), digest: await packageDigest(bytes, pkg.files) });
  }
  if (where.kind !== 'github') throw new Error('a folder entry');
  // Read at its ref now: every file, to give the lock its digest (the install checks it against the files it gets).
  const place = githubPlace(where.repo, await githubCommit(where.repo, where.ref), where.path);
  const listed = (await place.list('')) ?? [];
  const link = listed.find((f) => f.kind !== 'file');
  if (link) throw new OpenArtifactsError('invalid_argument', `${place.where(link.path)} is a link or not a plain file: a type to share has plain files only.`);
  const files: Array<{ path: string; sha256: string }> = [];
  let manifest: Buffer | null = null;
  let html: Buffer | null = null;
  for (const f of listed) {
    const bytes = await place.read(f.path, f.size + 1);
    if (bytes === null) throw new OpenArtifactsError('not_found', `${place.where(f.path)} is not there.`);
    files.push({ path: f.path, sha256: hex(bytes) });
    if (f.path === 'artifact-type.json') manifest = bytes;
    if (f.path === 'index.html') html = bytes;
  }
  if (!manifest) throw new OpenArtifactsError('not_found', `${place.where('artifact-type.json')} is not there.`);
  return lockEntryOf(ref, JSON.parse(manifest.toString('utf8')) as unknown, { capabilities: declaredCapabilities(html), paths: files.map((f) => f.path), digest: listingDigest(files) });
}

/** The lock of the marketplace in `dir`, built now (see the module comment). Errors of every entry are said together. */
export async function buildMarketplaceLock(dir: string, o: { settings: OpenArtifactsSettings; registry: TypeRegistry }): Promise<{ file: string; lock: MarketplaceLock; text: string; notes: string[] }> {
  const root = resolve(dir);
  const indexFile = indexFileOf(root);
  const { index, notes } = parseIndex(readFileSync(indexFile), indexFile);
  const entries: MarketplaceLockEntry[] = [];
  const problems: string[] = [];
  for (const ref of index.entries) {
    try {
      const where = entryWhere(ref);
      entries.push(where.kind === 'folder' ? folderEntry(root, ref, where.folder, o) : await outsideEntry(ref));
    } catch (error) {
      problems.push(`  ${refText(ref)}: ${(error as Error).message}${(error as { fix?: string }).fix ? `\n    ${(error as { fix?: string }).fix}` : ''}`);
    }
  }
  const slugs = new Map<string, string>();
  for (const e of entries) {
    const before = slugs.get(e.slug);
    if (before) problems.push(`  ${refText(e.ref)}: its slug ${e.slug} is ${before}'s too: one slug, one entry.`);
    slugs.set(e.slug, refText(e.ref));
  }
  if (problems.length) throw new OpenArtifactsError('invalid_argument', `The lock of ${index.name} was not built:\n${problems.join('\n')}`);
  const lock: MarketplaceLock = { schema: 1, name: index.name, entries };
  return { file: join(indexFile, '..', MARKETPLACE_LOCK_FILE), lock, text: `${JSON.stringify(lock, null, 2)}\n`, notes };
}

/** `marketplace build [dir] [--check]`: writes the lock, or (`check`) compares it with the one there and writes nothing. */
export async function marketplaceBuild(dir: string, o: { settings: OpenArtifactsSettings; registry: TypeRegistry; check?: boolean }): Promise<MarketplaceBuildResult> {
  const built = await buildMarketplaceLock(dir, o);
  const before = existsSync(built.file) ? readFileSync(built.file, 'utf8') : null;
  const changed = before !== built.text;
  const base = { file: built.file, name: built.lock.name, entries: built.lock.entries.length, changed, notes: built.notes };
  if (o.check) return { ...base, ok: !changed, ...(changed ? { stale: staleEntries(before, built.lock) } : {}) };
  if (changed) writeFileAtomic(built.file, built.text);
  return { ...base, ok: true };
}

/** The entries a lock there differs in from the one built now: changed, added or gone (all, when it does not parse). */
function staleEntries(before: string | null, now: MarketplaceLock): string[] {
  if (before === null) return [`${MARKETPLACE_LOCK_FILE} is not there`];
  let old: MarketplaceLock;
  try {
    old = JSON.parse(before) as MarketplaceLock;
    if (!Array.isArray(old.entries)) throw new Error('no entries');
  } catch {
    return [`${MARKETPLACE_LOCK_FILE} does not parse`];
  }
  const out: string[] = [];
  const key = (e: MarketplaceLockEntry): string => JSON.stringify(e.ref);
  const was = new Map(old.entries.map((e) => [key(e), e]));
  for (const e of now.entries) {
    const prior = was.get(key(e));
    if (!prior) out.push(`${e.slug}: not in the lock`);
    else if (JSON.stringify(prior) !== JSON.stringify(e)) out.push(`${e.slug}: changed`);
    was.delete(key(e));
  }
  for (const e of was.values()) out.push(`${e.slug ?? refText(e.ref)}: no longer in the index`);
  if (!out.length && old.name !== now.name) out.push(`the name: ${old.name} -> ${now.name}`);
  return out.length ? out : ['its formatting'];
}
