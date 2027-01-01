/**
 * The app's code as a pack of its own (`Open Artifacts Code.bundle`): what runs now, and putting a newer one in place for
 * the next start. `boot.ts` decides at start which code runs, checks its signature and falls back to the app's own.
 *
 * A pack is a bundle with no program in it: `Contents/Info.plist`, `Contents/Resources/package.json` ({@link PackPackage})
 * and `Contents/Resources/out/`, signed with the app's own Developer ID (`scripts/build-code-pack.ts`). Where packs are
 * kept, and the state file both sides write, are `code-state.ts`'s.
 */
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { checkSeal, codeDirOf, isNewer, isVersion, ownApp, packCodeOf, packDirOf, readState, writeState } from './code-state.ts';
import { MAX_CODE_PACK, type DesktopManifest } from './desktop-manifest.ts';
import { errorInfo } from './errors.ts';

/**
 * The folder that holds the running code's package.json and `out/`: a code pack's, the app's own package, or `src/`'s
 * parent in the tests. `app.getVersion()` is the version of the app around it, which an update of the code alone leaves as
 * it is: only what concerns that app itself (an artifact installed as an app is a copy of it) asks for that.
 */
const codeRoot = join(import.meta.dirname, '..');

export interface CodePacks {
  /**
   * The code that runs: its version, whether it is a pack or the app's own, and the oldest runtime a pack works with
   * (null for the app's own code, which has a runtime beside it).
   */
  readonly current: { version: string; from: 'app' | 'pack'; minRuntime: string | null };
  /** The app around it (`DesktopManifest.shell`); null in a build that takes no pack. */
  readonly shell: string | null;
  /** The packs that did not start here. */
  bad(): readonly string[];
  /** The pack that runs from the next start on, or null. */
  staged(): string | null;
  /** Unpacks a downloaded pack, checks that it is the manifest's and signed by us, and has the next start run it. */
  stage(zip: string, manifest: DesktopManifest): Promise<void>;
  /** The window's page came up: this code works, so it is kept and the older packs go. */
  confirm(): void;
  /**
   * The newest runtime here is older than this pack's `minRuntime` (another home, a runtime removed): the next start runs
   * the app's own code, and the pack again once the runtime is there. False when the app's own code runs already.
   *
   * Nothing but this call knows the runtime, so the app's own code makes it too, each time it learns which one runs: a
   * pack that waits for that one or an older one then runs from the next start on ({@link staged}), with no new download.
   */
  stepBack(runtime: string | null): boolean;
}

/** The pack's folder in its ZIP, and its bundle identifier, which its signature is made for. */
export const CODE_BUNDLE = 'Open Artifacts Code.bundle';
export const CODE_BUNDLE_ID = 'dev.openartifact.desktop.code';
/** The name in a pack's package.json: how running code knows that it is a pack. */
export const CODE_PACKAGE = 'open-artifacts-desktop-code';

/** A pack's package.json, beside its `out/`. */
export interface PackPackage {
  name: typeof CODE_PACKAGE;
  version: string;
  type: 'module';
  shell: string;
  minRuntime: string;
}

export interface CodePackOptions {
  /** Electron's folder (`app.getPath('userData')`). */
  userData: string;
  /** The app's own package, `app.getAppPath()`: its package.json says which packs it takes. */
  appDir: string;
  log?: (line: string) => void;
  /** The folder of the running code's package.json (the tests' own). */
  codeDir?: string;
  platform?: NodeJS.Platform;
  seal?: typeof checkSeal;
  /** Unpacks a ZIP into an empty folder. */
  unpack?: (zip: string, into: string) => Promise<unknown>;
  /** An Info.plist as an object. */
  plist?: (file: string) => Promise<unknown>;
}

const exec = promisify(execFile);
const unpackWithDitto = (zip: string, into: string) => exec('/usr/bin/ditto', ['-x', '-k', zip, into], { timeout: 120_000 });
const readPlist = async (file: string) => JSON.parse((await exec('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { timeout: 15_000 })).stdout) as unknown;

async function sha256(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

const readJson = (file: string) => Object(JSON.parse(readFileSync(file, 'utf8'))) as Record<string, unknown>;

/** Only folders and files: a link in an unpacked archive leads somewhere else. */
function plainTree(dir: string) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) plainTree(join(dir, entry.name));
    else if (!entry.isFile()) throw new Error(`The code pack has something else than a file in it: ${entry.name}`);
  }
}

export function codePacks({
  userData,
  appDir,
  log = () => {},
  codeDir = codeRoot,
  platform = process.platform,
  seal = checkSeal,
  unpack = unpackWithDitto,
  plist = readPlist,
}: CodePackOptions): CodePacks {
  const running = readJson(join(codeDir, 'package.json'));
  const own = ownApp(readJson(join(appDir, 'package.json')), platform);
  const from: 'app' | 'pack' = running.name === CODE_PACKAGE ? 'pack' : 'app';
  const current = { version: String(running.version), from, minRuntime: from === 'pack' && isVersion(running.minRuntime) ? running.minRuntime : null };
  const placed = (version: string) => existsSync(packDirOf(userData, version));
  /** Where a download is unpacked and checked before it takes its place: a folder under `code/`, while that goes on. */
  let staging: string | null = null;

  /** Deletes what is in `code/` but the state, the pack it names, the one that runs and a download being checked. */
  const clean = (keep: string | null) => {
    const kept = new Set(['state.json', `${keep}.bundle`, from === 'pack' ? `${current.version}.bundle` : '', staging]);
    if (!existsSync(codeDirOf(userData))) return;
    for (const name of readdirSync(codeDirOf(userData))) if (!kept.has(name)) rmSync(join(codeDirOf(userData), name), { recursive: true, force: true });
  };

  return {
    current,
    shell: own.shell,
    bad: () => readState(userData).bad,
    staged() {
      const { version, status, bad } = readState(userData);
      if (own.shell === null || version === null || version === current.version || status === 'waiting') return null;
      return isNewer(version, own.version) && !bad.includes(version) && placed(version) ? version : null;
    },

    async stage(zip, manifest) {
      const { version, code } = manifest;
      const wrong = (what: string) => new Error(`Code pack ${version} ${what}`);
      if (own.shell === null) throw new Error('This build takes no code pack');
      if (!isVersion(version) || !isNewer(version, current.version) || !isNewer(version, own.version)) throw wrong(`is not newer than ${current.version}`);
      if (!code) throw new Error(`Desktop ${version} has no code pack`);
      if (manifest.shell !== own.shell) throw wrong('is for another app');
      if (readState(userData).bad.includes(version)) throw wrong('did not start here');
      // Before anything looks into the archive: it is the file the manifest names, byte for byte.
      const { size } = lstatSync(zip);
      if (size !== code.size || size > MAX_CODE_PACK) throw wrong(`has ${size} bytes, not ${code.size}`);
      if ((await sha256(zip)) !== code.sha256) throw wrong('differs from its checksum');
      if (staging !== null) throw new Error('Another code pack is being put in place');
      staging = `staging-${randomUUID()}`;
      const work = join(codeDirOf(userData), staging);
      try {
        mkdirSync(work, { recursive: true });
        await unpack(zip, work);
        const bundle = join(work, CODE_BUNDLE);
        if (readdirSync(work).join('\n') !== CODE_BUNDLE || !lstatSync(bundle).isDirectory()) throw wrong('is not one bundle');
        plainTree(bundle);
        // The signature first: what the pack says of itself counts only under it.
        const sealed = seal(bundle, own.requirement);
        if (sealed !== 'ok') throw sealed === 'broken' ? wrong('is not signed as this app asks') : wrong('could not have its signature checked');
        const info = Object(await plist(join(bundle, 'Contents', 'Info.plist'))) as Record<string, unknown>;
        if (info.CFBundleIdentifier !== CODE_BUNDLE_ID || info.CFBundleShortVersionString !== version)
          throw wrong(`says it is ${info.CFBundleIdentifier} ${info.CFBundleShortVersionString}`);
        const pkg = readJson(join(packCodeOf(bundle), 'package.json'));
        const expected: PackPackage = { name: CODE_PACKAGE, version, type: 'module', shell: own.shell, minRuntime: manifest.minRuntime };
        for (const [key, value] of Object.entries(expected)) if (pkg[key] !== value) throw wrong(`differs from its manifest: ${key} ${JSON.stringify(pkg[key])}`);
        if (!existsSync(join(packCodeOf(bundle), 'out', 'main.mjs'))) throw wrong('has no code');
        rmSync(packDirOf(userData, version), { recursive: true, force: true });
        renameSync(bundle, packDirOf(userData, version));
        writeState(userData, { version, status: 'staged', tries: 0, bad: readState(userData).bad });
        log(`code pack ${version} runs from the next start on`);
      } finally {
        rmSync(work, { recursive: true, force: true });
        staging = null;
      }
    },

    confirm() {
      if (own.shell === null) return;
      try {
        const state = readState(userData);
        if (from === 'pack') {
          // A newer pack put in place since this one started keeps its own count.
          if (state.version === current.version && state.status !== 'good') {
            writeState(userData, { ...state, status: 'good', tries: 0 });
            log(`code pack ${current.version} works`);
          }
        } else {
          // The app around the packs was replaced by one that is as new, or the pack is gone: nothing of it is needed.
          const over = state.version !== null && (!isNewer(state.version, own.version) || !placed(state.version));
          const bad = state.bad.filter((version) => isNewer(version, own.version));
          if (over || bad.length !== state.bad.length) writeState(userData, { ...state, ...(over ? { version: null, status: 'staged', tries: 0 } : {}), bad });
        }
        clean(readState(userData).version);
      } catch (error) {
        log(`code packs: ${errorInfo(error).message ?? error}`);
      }
    },

    stepBack(runtime) {
      if (own.shell === null) return false;
      try {
        const state = readState(userData);
        if (from === 'pack') {
          // A newer pack is in place already: the next start runs that one.
          if (state.version === current.version) writeState(userData, { ...state, status: 'waiting', tries: 0 });
          log(`code pack ${current.version} needs runtime ${current.minRuntime}, not ${runtime}: it waits, and the app's own code ${own.version} runs`);
          return true;
        }
        if (state.status === 'waiting' && state.version !== null && isVersion(runtime) && placed(state.version)) {
          const { minRuntime } = readJson(join(packCodeOf(packDirOf(userData, state.version)), 'package.json'));
          if (isVersion(minRuntime) && !isNewer(minRuntime, runtime)) {
            writeState(userData, { ...state, status: 'staged', tries: 0 });
            log(`code pack ${state.version} has its runtime (${runtime}): it runs from the next start on`);
          }
        }
      } catch (error) {
        log(`code packs: ${errorInfo(error).message ?? error}`);
      }
      return false;
    },
  };
}
