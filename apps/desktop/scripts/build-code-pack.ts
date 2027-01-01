/**
 * The app's code as a download of its own (macOS): `Open Artifacts Code.bundle` in `Open-Artifacts-<v>-darwin-arm64-code.zip`,
 * which an installed app loads at its next start in place of its own (`src/boot.ts`, `src/code-pack.ts`). `package.ts`
 * builds it from the files it also puts into `app.asar`.
 *
 * Two ids go with it into the release (`src/desktop-manifest.ts`):
 *
 * - `shell` ({@link shellId}): everything of the app that is not its code. A pack runs only in an app with the same one,
 *   so nobody has to remember that a change needs the whole app.
 * - `codeId` ({@link codeId}): what the code does, without its version and release notes. Two releases with the same one
 *   differ in nothing but their number (`scripts/desktop-changed.mjs`).
 *
 * Both are the same wherever they are worked out: no time, no path, no compressed bytes (zlib's differ by version).
 *
 * Signing: a release signs the bundle with the Developer ID of the app itself, timestamped. It is not notarized.
 * Notarization is for what Gatekeeper and the kernel look at: programs and libraries about to run, and files that carry
 * the quarantine mark. A pack is read as data by an app that runs already, and this app writes it without that mark, so
 * nothing would ever ask for its ticket; waiting for Apple would only delay the release. What protects the person is the
 * app's own check of the signature, before every start.
 *
 *   node scripts/build-code-pack.ts --ids     { version, shell, codeId } of what out/ holds, to compare with another commit's
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkSeal, chooseCode, ownApp, packCodeOf, packDirOf, readPack, readState } from '../src/code-state.ts';
import { CODE_BUNDLE, CODE_BUNDLE_ID, CODE_PACKAGE, codePacks, type PackPackage } from '../src/code-pack.ts';
import { codeName, type DesktopManifest } from '../src/desktop-manifest.ts';
import { infoPlistAdditions } from './info-plist.ts';
import type { Run } from './macos-distribution.ts';
import { iconPixels, TYPE_ICONS } from './placeholder-icon.ts';

const here = join(import.meta.dirname, '..');
const sha256 = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');

/** How `package.ts` has the macOS app packaged, apart from what changes with each release. */
export const MAC_PACKAGE = {
  name: 'Open Artifacts',
  appBundleId: 'dev.openartifact.desktop',
  helperBundleId: 'dev.openartifact.desktop.helper',
  appCategoryType: 'public.app-category.productivity',
  darwinDarkModeSupport: true,
  asar: true,
} as const;
/** The folders beside `app.asar` that the code finds by name (`process.resourcesPath`). */
export const MAC_RESOURCES = ['runtime', 'app-icons'] as const;

// ---- what a pack must be signed with ----

/** A release's: our Developer ID Application certificate, issued by Apple, on this very bundle. */
export function developerIdRequirement(team: string) {
  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error('A release needs the 10-character Apple Team ID');
  return [
    'anchor apple generic',
    // Apple's Developer ID intermediate, and a Developer ID Application certificate under it.
    'certificate 1[field.1.2.840.113635.100.6.2.6] exists',
    'certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
    `certificate leaf[subject.OU] = "${team}"`,
    `identifier "${CODE_BUNDLE_ID}"`,
  ].join(' and ');
}
/**
 * A local build's, which has no certificate to ask for: any signature on this bundle, an ad hoc one too. Never in a
 * release: `package.ts --release` writes the one above and `finishCodePack` reads it back from the built app, and an app
 * with `desktopUpdates` takes no pack at all under a requirement that does not lead to Apple (`ownApp`).
 */
export const LOCAL_REQUIREMENT = `identifier "${CODE_BUNDLE_ID}"`;

// ---- the two ids ----

/** What is not the app's code: `electron` and `boot` (`out/boot.mjs`) of this build, the rest from the sources here. */
export function shellInputs({ electron, boot, requirement, urlScheme = false }: { electron: string; boot: string; requirement: string; urlScheme?: boolean }) {
  const entitlements = readFileSync(join(here, 'build', 'entitlements.mac.plist'), 'utf8');
  // The drawings rather than the files: two sizes, as small icons are drawn another way.
  const icons = Object.entries({ app: undefined, ...TYPE_ICONS }).map(([name, look]) => [name, sha256(iconPixels(32, look)), sha256(iconPixels(128, look))]);
  return {
    electron,
    boot: sha256(boot),
    requirement,
    package: MAC_PACKAGE,
    resources: MAC_RESOURCES,
    info: infoPlistAdditions({ urlScheme, bundleId: MAC_PACKAGE.appBundleId }),
    entitlements: entitlements.replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ').trim(),
    icons,
  };
}
export const shellId = (inputs: ReturnType<typeof shellInputs>) => sha256(JSON.stringify(inputs));

/**
 * `text` without the versions a bundle takes over from our package.json files: `version: "<version>"` and what they pin
 * of each other. Builds of before the bundles stopped carrying them (`build.ts`) differ in nothing else.
 */
export function withoutVersion(text: string, version: string) {
  const exact = `(["'])${version.replaceAll('.', '\\.')}\\2`;
  return text.replace(new RegExp(`(\\bversion:\\s*)${exact}`, 'g'), '$1$2$2').replace(new RegExp(`(["']@openartifactsai/[\\w-]+["']:\\s*)${exact}`, 'g'), '$1$2$2');
}

/** In `out/` and not the app's code: the release notes, the tests' probe, the boot code (`shell`), a development run's Dock icon. */
const NOT_CODE = new Set(['CHANGELOG.md', 'test', 'boot.mjs', 'icon.png']);

/** The id of the code in `out` of release `version`. */
export function codeId(out: string, version: string) {
  const files = readdirSync(out, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(out.length + 1).replaceAll('\\', '/'))
    .filter((file) => !NOT_CODE.has(file.split('/')[0]!))
    .sort();
  if (!files.includes('main.mjs')) throw new Error(`${out} holds no build of the app`);
  return sha256(files.map((file) => `${file}\0${sha256(withoutVersion(readFileSync(join(out, file), 'utf8'), version))}\n`).join(''));
}

// ---- the bundle ----

export interface CodePackBuild {
  bundle: string;
  version: string;
  shell: string;
  minRuntime: string;
}

/** Lays the bundle out in `dir`, from the app's staged `out/`. Not signed yet. */
export function makeCodePack({ out, dir, version, shell, minRuntime }: { out: string; dir: string; version: string; shell: string; minRuntime: string }): CodePackBuild {
  const bundle = join(dir, CODE_BUNDLE);
  rmSync(bundle, { recursive: true, force: true });
  mkdirSync(packCodeOf(bundle), { recursive: true });
  const info = { CFBundleIdentifier: CODE_BUNDLE_ID, CFBundleInfoDictionaryVersion: '6.0', CFBundleName: 'Open Artifacts Code', CFBundlePackageType: 'BNDL', CFBundleShortVersionString: version, CFBundleVersion: version };
  writeFileSync(
    join(bundle, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${Object.entries(info).map(([key, value]) => `  <key>${key}</key><string>${value}</string>`).join('\n')}
</dict>
</plist>
`,
  );
  const pkg: PackPackage = { name: CODE_PACKAGE, version, type: 'module', shell, minRuntime };
  writeFileSync(join(packCodeOf(bundle), 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  cpSync(out, join(packCodeOf(bundle), 'out'), { recursive: true, filter: (path) => path !== join(out, 'boot.mjs') });
  return { bundle, version, shell, minRuntime };
}

/** The signing identity of a release (`signingConfig`); null: ad hoc, for a local build. */
export type PackSigning = { identity: string; team: string; keychain?: string } | null;

/** Signs the bundle and checks that a release's signature is one that outlives its certificate. */
export function signCodePack(bundle: string, signing: PackSigning, command: Run) {
  if (!signing) return void command('codesign', ['--force', '--sign', '-', bundle]);
  command('codesign', ['--force', '--sign', signing.identity, '--timestamp', ...(signing.keychain ? ['--keychain', signing.keychain] : []), bundle]);
  const details = command('codesign', ['-d', '--verbose=4', bundle]);
  if (!details.includes('Authority=Developer ID Application:') || !details.includes(`TeamIdentifier=${signing.team}`) || !details.includes('Timestamp='))
    throw new Error('The code pack misses its Developer ID, matching team or secure timestamp');
}

/** The package.json in a built app's `app.asar`, as the app itself reads it. */
export function packageOfApp(app: string): Record<string, unknown> {
  const text = execFileSync(
    join(app, 'Contents', 'MacOS', MAC_PACKAGE.name),
    ['-e', "process.stdout.write(require('node:fs').readFileSync(process.argv[1], 'utf8'))", join(app, 'Contents', 'Resources', 'app.asar', 'package.json')],
    { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1' } },
  );
  return JSON.parse(text);
}

/**
 * Has an app with package.json `appPackage`, one version behind, take the ZIP exactly as an installed one does: unpacked,
 * checked and put in place (`stage`), then chosen at the next start, each with the requirement that app carries. Then
 * proves that the signature covers the code: with one byte more in it, the app must refuse.
 */
export async function checkCodePack(zip: string, appPackage: Record<string, unknown>, { version, shell, minRuntime }: Omit<CodePackBuild, 'bundle'>) {
  const work = mkdtempSync(join(tmpdir(), 'oa-code-pack-'));
  try {
    const before = { ...appPackage, version: '0.0.0' };
    writeFileSync(join(work, 'package.json'), JSON.stringify(before));
    const own = ownApp(before);
    if (own.shell !== shell) throw new Error(`The app takes packs for ${own.shell}, not for ${shell}`);
    const file = { name: codeName(version), size: statSync(zip).size, sha256: sha256(readFileSync(zip)) };
    const manifest: DesktopManifest = { schema: 1, version, shell, codeId: '', minRuntime, importantSince: null, full: file, code: file };
    await codePacks({ userData: work, appDir: work, codeDir: work }).stage(zip, manifest);
    const choose = () =>
      chooseCode({
        own,
        state: readState(work),
        exists: () => true,
        seal: (v) => checkSeal(packDirOf(work, v), own.requirement),
        read: (v) => readPack(packDirOf(work, v)),
      });
    const good = choose();
    if (good.pack !== version) throw new Error(`The app would not run its code pack: ${good.why}`);
    appendFileSync(join(packCodeOf(packDirOf(work, version)), 'out', 'main.mjs'), ' ');
    if (choose().remove !== version) throw new Error('The app would run a code pack that was changed after it was signed');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Signs the pack, writes its ZIP and has the built `app` take it. Any doubt ends the packaging. */
export async function finishCodePack(build: CodePackBuild, { app, zip, signing, command }: { app: string; zip: string; signing: PackSigning; command: Run }) {
  const appPackage = packageOfApp(app);
  const { requirement } = ownApp(appPackage);
  const expected = signing ? developerIdRequirement(signing.team) : LOCAL_REQUIREMENT;
  if (requirement !== expected || (appPackage.desktopUpdates === true) !== !!signing) throw new Error(`The app asks another signature of its code packs: ${requirement || 'none'}`);
  signCodePack(build.bundle, signing, command);
  rmSync(zip, { force: true });
  // Without extended attributes: they are not signed, and would be files of their own in the archive.
  command('ditto', ['-c', '-k', '--norsrc', '--noextattr', '--noacl', '--keepParent', build.bundle, zip]);
  await checkCodePack(zip, appPackage, build);
}

/**
 * The ids of what `out/` holds, as a release of it would have them, but for the Team ID, which only the release knows: `shell`
 * is for comparing with another commit's (`scripts/desktop-changed.mjs`), not for a manifest.
 */
export function buildIds() {
  const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as { version: string; devDependencies: { electron: string } };
  const out = join(here, 'out');
  const boot = readFileSync(join(out, 'boot.mjs'), 'utf8');
  const shell = shellId(shellInputs({ electron: pkg.devDependencies.electron, boot, requirement: developerIdRequirement('0000000000'), urlScheme: true }));
  return { version: pkg.version, shell, codeId: codeId(out, pkg.version) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.slice(2).join(' ') !== '--ids') throw new Error('Expected --ids');
  console.log(JSON.stringify(buildIds()));
}
