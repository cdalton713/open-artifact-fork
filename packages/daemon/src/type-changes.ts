/**
 * What an update changes, and what tells two copies of a type apart.
 *
 * `types update` (and a marketplace's newer entry) shows the person what changed since they installed the type, beside
 * what an install always shows: the capabilities its page asks for and the sites it may reach, added or removed, and
 * whether its `SKILL.md` changed, with the changed lines ({@link typeChanges}). The person decided on those when they
 * installed it; an update must not change them unseen.
 *
 * A type's content digest ({@link packageDigest}, {@link listingDigest}) is the sha256 of `digestListing` of its files:
 * the same files give the same digest, whatever zipped them (a zip's own bytes change with its dates). The gallery
 * tells an installed copy from a newer marketplace entry by it, and `types.json` keeps it.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { adoptLegacyManifest, digestListing, networkOrigins, readStaticDeclaration, templateBases, type ArtifactTypeManifest, type TypeUpdateChanges } from '@openartifactsai/protocol';
import { unpackZipFile, type CheckedZipFile } from '@openartifactsai/server-sdk/zip';

/** At most this many changed lines of a `SKILL.md` in a preview: enough to read, not a whole new file twice. */
export const SKILL_CHANGE_LINES = 300;
/** Each changed line cut to this many characters. */
const LINE_CHARS = 240;
/** Above this many line pairs, the change is found by sets of lines, not by their order (a long file, an unbounded diff). */
const DIFF_CELLS = 4_000_000;

const hex = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

/** The content digest of files given with their sha256: sha256 of {@link digestListing}. */
export function listingDigest(files: ReadonlyArray<{ path: string; sha256: string }>): string {
  return hex(digestListing(files));
}

/** The content digest of a package's files (read from the zip, each inflated once). */
export async function packageDigest(bytes: Uint8Array, files: readonly CheckedZipFile[]): Promise<string> {
  const listing: Array<{ path: string; sha256: string }> = [];
  for (const file of files) listing.push({ path: file.path, sha256: hex(await unpackZipFile(bytes, file)) });
  return listingDigest(listing);
}

/** What a type is, as an update compares it: its manifest, capabilities, sites and instructions. */
export interface TypeFacts {
  manifest: (ArtifactTypeManifest & Record<string, unknown>) | null;
  capabilities: readonly string[];
  network: readonly string[];
  skill: string | null;
}

/** The facts of an installed type's folder (nothing of it is run). A folder that is gone has none. */
export function folderFacts(dir: string): TypeFacts {
  let manifest: (ArtifactTypeManifest & Record<string, unknown>) | null = null;
  try {
    const parsed = JSON.parse(readFileSync(join(dir, 'artifact-type.json'), 'utf8')) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) manifest = adoptLegacyManifest(parsed as ArtifactTypeManifest & Record<string, unknown>);
  } catch {
    manifest = null;
  }
  const skillPath = manifest?.skill === false ? null : typeof manifest?.skill === 'string' ? manifest.skill : 'SKILL.md';
  let skill: string | null = null;
  if (skillPath && !skillPath.split('/').includes('..')) {
    try {
      skill = readFileSync(join(dir, skillPath), 'utf8');
    } catch {
      skill = null;
    }
  }
  let capabilities: string[] = [];
  try {
    // The declaration of its page, read as literal data (never run); none for a template or a page without one.
    const decl = readStaticDeclaration(readFileSync(join(dir, 'index.html'), 'utf8'));
    capabilities = decl ? Object.keys(decl.capabilities) : [];
  } catch {
    capabilities = [];
  }
  return { manifest, capabilities, network: networkOrigins(manifest), skill };
}

/** What changes from `before` (the installed copy) to `after` (the package): see the module comment. */
export function typeChanges(before: TypeFacts, after: TypeFacts): TypeUpdateChanges {
  const diff = (a: readonly string[], b: readonly string[]): { added: string[]; removed: string[] } => ({
    added: [...new Set(b)].filter((x) => !a.includes(x)).sort(),
    removed: [...new Set(a)].filter((x) => !b.includes(x)).sort(),
  });
  const skillChanged = (before.skill ?? null) !== (after.skill ?? null);
  const fromBase = before.manifest ? templateBases(before.manifest) : [];
  const toBase = after.manifest ? templateBases(after.manifest) : [];
  const baseChanged = fromBase.length !== toBase.length || fromBase.some((b, i) => b !== toBase[i]);
  return {
    capabilities: diff(before.capabilities, after.capabilities),
    network: diff(before.network, after.network),
    skill: { changed: skillChanged, lines: skillChanged ? skillLineChanges(before.skill, after.skill) : null },
    ...(baseChanged ? { base: { from: fromBase, to: toBase } } : {}),
  };
}

/**
 * The lines that differ between two texts, in the order of the new one: `- line` for one taken out, `+ line` for one
 * put in (a longest-common-subsequence diff; for very long texts, the lines found in only one of them). Cut to
 * {@link SKILL_CHANGE_LINES} lines of at most {@link LINE_CHARS} characters, with a last line that says how many more.
 */
export function skillLineChanges(before: string | null, after: string | null): string[] {
  const a = before === null ? [] : before.replace(/\r\n/g, '\n').split('\n');
  const b = after === null ? [] : after.replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  if (a.length * b.length > DIFF_CELLS) {
    const inA = new Set(a);
    const inB = new Set(b);
    for (const line of a) if (!inB.has(line)) out.push(`- ${line}`);
    for (const line of b) if (!inA.has(line)) out.push(`+ ${line}`);
  } else {
    // lcs[i][j]: the longest common subsequence of a[i..] and b[j..], one row at a time from the end.
    const rows = a.length + 1;
    const cols = b.length + 1;
    const lcs = new Uint32Array(rows * cols);
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        lcs[i * cols + j] = a[i] === b[j] ? lcs[(i + 1) * cols + j + 1]! + 1 : Math.max(lcs[(i + 1) * cols + j]!, lcs[i * cols + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        i++;
        j++;
      } else if (j < b.length && (i >= a.length || lcs[i * cols + j + 1]! >= lcs[(i + 1) * cols + j]!)) out.push(`+ ${b[j++]}`);
      else out.push(`- ${a[i++]}`);
    }
  }
  const cut = out.slice(0, SKILL_CHANGE_LINES).map((line) => (line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)}…` : line));
  if (out.length > SKILL_CHANGE_LINES) cut.push(`… ${out.length - SKILL_CHANGE_LINES} more changed lines`);
  return cut;
}
