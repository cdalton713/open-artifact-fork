// Tag planning and publication use only Node built-ins; the publisher never receives Apple credentials.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, copyFileSync, createReadStream, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { UPDATE_FEED, UPDATE_REPOSITORY, updateFeed, validateFeed } from '../src/app-update-feed.ts';
import { LEGACY_UPDATE_BRIDGE, LEGACY_UPDATE_FEED, legacyUpdateFeed, legacyUpdateZipOf } from '../src/legacy.ts';

const appRoot = resolve(import.meta.dirname, '..');
const root = resolve(appRoot, '../..');
const command = (program: string, args: string[]) => execFileSync(program, args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const json = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8'));
const ensure: (value: unknown, message: string) => asserts value = (value, message) => { if (!value) throw new Error(message); };

/** The Windows ZIP and installer of `version`, as the release names them (`scripts/windows-distribution.ts`). */
export const windowsAssets = (version: string) => ({
  zip: `Open-Artifacts-${version}-win32-x64.zip`,
  setup: `Open-Artifacts-${version}-win32-x64-setup.exe`,
});
/** The Windows candidate's record, beside the macOS one's `release.json` in the same release. */
export const WINDOWS_REPORT = 'release-win32-x64.json';

export async function sha256(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Generated only from the final signed/notarized ZIP; uploaded with the immutable desktop release. While
 * `LEGACY_UPDATE_BRIDGE` (`legacy.ts`), also the update of the apps of before the rename (0.19.x): the same ZIP under
 * their name, and their feed, which names it in their repository (GitHub sends that on to this one).
 */
export async function writeUpdateFeed(directory: string, version: string, repository = UPDATE_REPOSITORY, bridge = LEGACY_UPDATE_BRIDGE) {
  const zip = join(directory, `Open-Artifacts-${version}-darwin-arm64.zip`);
  const size = statSync(zip).size;
  const digest = await sha256(zip);
  const feed = updateFeed(version, size, digest, repository);
  writeFileSync(join(directory, UPDATE_FEED), `${JSON.stringify(feed, null, 2)}\n`);
  if (!bridge) return;
  // A clone where the file system can (APFS), else a copy: byte for byte the same ZIP.
  copyFileSync(zip, join(directory, legacyUpdateZipOf(version)), constants.COPYFILE_FICLONE);
  writeFileSync(join(directory, LEGACY_UPDATE_FEED), `${JSON.stringify(legacyUpdateFeed(version, size, digest), null, 2)}\n`);
}

export function validateVersion(tag: string, versions: string[]) {
  ensure(tag === tag.trim() && /^desktop-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag), 'Expected a stable desktop-v<MAJOR>.<MINOR>.<PATCH> tag');
  const version = tag.slice('desktop-v'.length);
  ensure(versions.every(value => value === version), 'Tag, desktop package/lockfile and runtime versions must match');
  return version;
}

function plan() {
  const pkg = json<{ version: string }>(join(appRoot, 'package.json'));
  const lock = json<{ version: string; packages: Record<string, { version: string }> }>(join(appRoot, 'package-lock.json'));
  const runtime = json<{ version: string }>(join(root, 'packages/daemon/package.json'));
  const mode = process.env.RELEASE_MODE ?? 'validate';
  ensure(['validate', 'package', 'publish'].includes(mode), 'Invalid release mode');
  const tag = process.env.RELEASE_TAG || `desktop-v${pkg.version}`;
  const version = validateVersion(tag, [pkg.version, lock.version, lock.packages[''].version, runtime.version]);
  const source = command('git', ['rev-parse', 'HEAD']);
  if (mode === 'publish') {
    ensure(process.env.RELEASE_TAG, 'Publication requires an existing release tag');
    ensure(command('git', ['rev-parse', `refs/tags/${tag}^{commit}`]) === source, 'Release tag differs from checkout');
    command('git', ['merge-base', '--is-ancestor', source, 'origin/main']);
  }
  if (mode !== 'validate') command(process.execPath, ['scripts/changelog.mjs', '--check', version]);
  const output = `tag=${tag}\nversion=${version}\nsource_commit=${source}\n`;
  if (process.env.GITHUB_OUTPUT) writeFileSync(process.env.GITHUB_OUTPUT, output, { flag: 'a' });
  console.log(output.trim());
}

interface Report {
  schema: number; version: string; arch: string; appId: string; sourceCommit: string;
  signingSha1: string; teamId: string; notarized: boolean; appSubmission: string; dmgSubmission: string;
  files: { name: string; sha256: string }[];
}

export async function validateCandidate(
  directory: string,
  expected: { tag: string; source: string; identity: string; team: string; repository?: string; bridge?: boolean },
) {
  const report = json<Report>(join(directory, 'release.json'));
  const version = validateVersion(expected.tag, [report.version]);
  ensure(report.schema === 1 && report.arch === 'arm64' && report.appId === 'dev.openartifact.desktop', 'Unexpected desktop release identity');
  ensure(/^[a-f0-9]{40}$/.test(expected.source) && report.sourceCommit === expected.source, 'Candidate source differs');
  ensure(/^[A-F0-9]{40}$/.test(expected.identity) && report.signingSha1 === expected.identity && report.teamId === expected.team, 'Candidate signer differs');
  ensure(report.notarized === true && /^[a-f\d-]{36}$/i.test(report.appSubmission) && /^[a-f\d-]{36}$/i.test(report.dmgSubmission), 'Candidate is not notarized');
  const names = ['zip', 'dmg'].map(ext => `Open-Artifacts-${version}-darwin-arm64.${ext}`);
  ensure(Array.isArray(report.files) && report.files.length === names.length, 'Candidate must contain ZIP and DMG');
  for (const name of names) {
    const entry = report.files.find(file => file.name === name);
    ensure(entry && /^[a-f0-9]{64}$/.test(entry.sha256), `Missing asset or invalid checksum: ${name}`);
    ensure(await sha256(join(directory, name)) === entry.sha256, `Asset checksum differs: ${name}`);
    ensure(readFileSync(join(directory, `${name}.sha256`), 'utf8') === `${entry.sha256}  ${name}\n`, `Checksum file differs: ${name}`);
  }
  const zip = join(directory, names[0]);
  const zipSha256 = await sha256(zip);
  const feed = json<unknown>(join(directory, UPDATE_FEED));
  validateFeed(feed, { version, size: statSync(zip).size }, expected.repository);
  const generated = updateFeed(version, statSync(zip).size, zipSha256, expected.repository);
  ensure(JSON.stringify(feed) === JSON.stringify(generated), 'Update feed differs from the signed ZIP');
  const assets = [...names, ...names.map(name => `${name}.sha256`), 'release.json', UPDATE_FEED];
  if (!(expected.bridge ?? LEGACY_UPDATE_BRIDGE)) return { report, names: assets };
  // The update of the apps of before the rename: the signed ZIP itself under their name, and their feed naming it.
  const legacyZip = legacyUpdateZipOf(version);
  ensure(await sha256(join(directory, legacyZip)).catch(() => '') === zipSha256, `${legacyZip} differs from the signed ZIP`);
  const legacyFeed = json<unknown>(join(directory, LEGACY_UPDATE_FEED));
  ensure(JSON.stringify(legacyFeed) === JSON.stringify(legacyUpdateFeed(version, statSync(zip).size, zipSha256)),
    `${LEGACY_UPDATE_FEED} differs from the signed ZIP`);
  return { report, names: [...assets, legacyZip, LEGACY_UPDATE_FEED] };
}

interface WindowsReport {
  schema: number; version: string; platform: string; arch: string; sourceCommit: string; signed: boolean;
  files: { name: string; sha256: string }[];
}

/**
 * The Windows candidate (`scripts/windows-distribution.ts`): its record names this tag's version, the tag's commit and
 * exactly the ZIP and the installer, whose bytes and `.sha256` files match it. Unsigned, and said so.
 */
export async function validateWindowsCandidate(directory: string, expected: { tag: string; source: string }) {
  const report = json<WindowsReport>(join(directory, WINDOWS_REPORT));
  const version = validateVersion(expected.tag, [report.version]);
  ensure(report.schema === 1 && report.platform === 'win32' && report.arch === 'x64', 'Unexpected Windows release identity');
  ensure(/^[a-f0-9]{40}$/.test(expected.source) && report.sourceCommit === expected.source, 'Windows candidate source differs');
  ensure(report.signed === false, 'The Windows candidate says it is signed; nothing signs it yet');
  const { zip, setup } = windowsAssets(version);
  const names = [zip, setup];
  ensure(Array.isArray(report.files) && report.files.length === names.length, 'Windows candidate must contain the ZIP and the installer');
  for (const name of names) {
    const entry = report.files.find(file => file.name === name);
    ensure(entry && /^[a-f0-9]{64}$/.test(entry.sha256), `Missing asset or invalid checksum: ${name}`);
    ensure(await sha256(join(directory, name)) === entry.sha256, `Asset checksum differs: ${name}`);
    ensure(readFileSync(join(directory, `${name}.sha256`), 'utf8') === `${entry.sha256}  ${name}\n`, `Checksum file differs: ${name}`);
  }
  return { report, names: [...names, ...names.map(name => `${name}.sha256`), WINDOWS_REPORT] };
}

async function publish(directory: string, windowsDirectory?: string) {
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  ensure(/^[\w.-]+\/[\w.-]+$/.test(repo), 'GITHUB_REPOSITORY is required');
  const tag = process.env.RELEASE_TAG ?? '';
  const source = command('git', ['rev-parse', `refs/tags/${tag}^{commit}`]);
  ensure(source === command('git', ['rev-parse', 'HEAD']), 'Publisher checkout differs from release tag');
  const { report, names } = await validateCandidate(directory, {
    tag, source, identity: process.env.OA_MAC_SIGNING_SHA1 ?? '', team: process.env.OA_APPLE_TEAM_ID ?? '', repository: repo,
  });
  // Every asset with the folder it comes from: the macOS candidate's, then the Windows one's.
  const assets = names.map(name => ({ name, path: join(directory, name) }));
  if (windowsDirectory) {
    const windows = await validateWindowsCandidate(windowsDirectory, { tag, source });
    for (const name of windows.names) {
      ensure(!assets.some(asset => asset.name === name), `Two candidates name ${name}`);
      assets.push({ name, path: join(windowsDirectory, name) });
    }
  }
  const work = mkdtempSync(join(tmpdir(), 'open-artifacts-publish-'));
  const gh = (...args: string[]) => command('gh', [...args, '--repo', repo]);
  const view = () => JSON.parse(gh('release', 'view', tag, '--json', 'isDraft,targetCommitish,assets')) as {
    isDraft: boolean; targetCommitish: string; assets: { name: string }[];
  };
  try {
    let release;
    try { release = view(); } catch {
      const notes = command(process.execPath, ['scripts/changelog.mjs', '--notes', report.version]);
      const notesFile = join(work, 'notes.md');
      const platforms = [
        'macOS Apple Silicon: Developer ID signed, hardened runtime, Apple notarized and stapled. ZIP and DMG checksums are attached.',
        ...(windowsDirectory ? [
          `Windows x64: the installer (${windowsAssets(report.version).setup}) and a portable ZIP, with their checksums. They are not code signed yet, so Windows SmartScreen asks before the first start (More info, then Run anyway).`,
        ] : []),
      ];
      writeFileSync(notesFile, `${notes}\n\n${platforms.join('\n\n')}\n`);
      gh('release', 'create', tag, '--verify-tag', '--target', source, '--title', `Open Artifacts Desktop ${report.version}`,
        '--notes-file', notesFile, '--draft', '--latest=false');
      release = view();
    }
    ensure(release.targetCommitish === source, 'Existing release source differs; refusing to change it');
    for (const { name, path } of assets) {
      if (release.assets.some(asset => asset.name === name)) {
        gh('release', 'download', tag, '--pattern', name, '--dir', work);
        ensure(await sha256(join(work, name)) === await sha256(path), `Existing immutable release asset differs: ${name}`);
      } else {
        ensure(release.isDraft, 'Published releases are immutable; missing asset cannot be appended');
        gh('release', 'upload', tag, path);
      }
    }
    // Independently download every uploaded byte before making a draft public.
    for (const { name, path } of assets) {
      gh('release', 'download', tag, '--pattern', name, '--dir', work, '--clobber');
      ensure(await sha256(join(work, name)) === await sha256(path), `Uploaded asset differs: ${name}`);
    }
    if (release.isDraft) gh('release', 'edit', tag, '--draft=false', '--latest=false');
    // Anonymous public read-back also catches accidentally private/unavailable release downloads.
    for (const { name, path } of assets) {
      command('curl', ['--disable', '--fail', '--location', '--silent', '--show-error', '--retry', '3', '--max-time', '300',
        `https://github.com/${repo}/releases/download/${tag}/${name}`, '--output', join(work, name)]);
      ensure(await sha256(join(work, name)) === await sha256(path), `Public asset differs: ${name}`);
    }
    console.log(`Published and verified: https://github.com/${repo}/releases/tag/${tag}`);
  } finally { rmSync(work, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv[2] === 'plan') plan();
    else if (process.argv[2] === 'publish' && process.argv[3] && process.argv.length <= 5)
      await publish(resolve(process.argv[3]), process.argv[4] ? resolve(process.argv[4]) : undefined);
    else throw new Error('Expected plan or publish <macos-candidate-directory> [<windows-candidate-directory>]');
  } catch (error) { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }
}
