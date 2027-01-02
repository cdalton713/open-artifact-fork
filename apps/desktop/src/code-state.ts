/**
 * Which code a start of the packaged app runs: its own, or a newer code pack put beside Electron's folder by an update.
 * Shared by the boot code (`boot.ts`), which decides, and the app (`code-pack.ts`), which puts packs there:
 *
 *   <userData>/code/<version>.bundle    a pack: `Open Artifacts Code.bundle`, signed (`scripts/build-code-pack.ts`)
 *   <userData>/code/state.json          the one that runs next, how it went so far, and the versions that did not start
 *
 * This file is part of `out/boot.mjs`, and so of the app's `shell`: a change to what it does reaches people only as a
 * whole app. It uses Node's built-ins and nothing of the repository, so that no other change does that by accident; where
 * it repeats a rule of the app's (where Electron's folder is, `profile.ts`), a unit test holds the two together.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';

/** A pack that did not say it works (`CodePacks.confirm`) gets this many starts, then the app's own code runs again. */
export const MAX_TRIES = 3;

export interface CodeState {
  /** The pack to run, or null: none. */
  version: string | null;
  /** `staged`: not known to work yet; `good`: its window came up; `waiting`: it needs a newer runtime first. */
  status: 'staged' | 'good' | 'waiting';
  /** The starts of a pack not known to work yet. */
  tries: number;
  /** The packs that did not start here: their version comes as the whole app. */
  bad: string[];
}

const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
/** A pack's version names its folder: nothing but `x.y.z` is taken. */
export const isVersion = (value: unknown): value is string => typeof value === 'string' && VERSION.test(value);

/** Whether `a` is a newer version than `b`. */
export function isNewer(a: string, b: string) {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (left![i] !== right![i]) return left![i]! > right![i]!;
  return false;
}

export const codeDirOf = (userData: string) => join(userData, 'code');
export const packDirOf = (userData: string, version: string) => join(codeDirOf(userData), `${version}.bundle`);
/** The folder in a pack that stands where the app's own has its package.json and `out/`. */
export const packCodeOf = (bundle: string) => join(bundle, 'Contents', 'Resources');

/** The state as the file says it, field by field; a file that is missing or damaged is no pack at all. */
export function readState(userData: string): CodeState {
  let raw: Record<string, unknown> = {};
  try {
    raw = Object(JSON.parse(readFileSync(join(codeDirOf(userData), 'state.json'), 'utf8')));
  } catch {
    // No pack was ever put here, or the file is damaged.
  }
  return {
    version: isVersion(raw.version) ? raw.version : null,
    status: raw.status === 'good' || raw.status === 'waiting' ? raw.status : 'staged',
    // Something else than a count is a pack tried often enough.
    tries: raw.tries === undefined ? 0 : Number.isSafeInteger(raw.tries) && Number(raw.tries) >= 0 ? Number(raw.tries) : MAX_TRIES,
    bad: Array.isArray(raw.bad) ? [...new Set(raw.bad.filter(isVersion))] : [],
  };
}

/** Written beside and renamed, so a start never reads half a file. */
export function writeState(userData: string, state: CodeState) {
  const file = join(codeDirOf(userData), 'state.json');
  mkdirSync(codeDirOf(userData), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { flush: true });
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** What the app's own package.json says about packs (`scripts/package.ts` writes it). */
export interface OwnApp {
  version: string;
  /** What a pack must be made for; null: this build takes none. */
  shell: string | null;
  /** What a pack must be signed with (a code requirement, `csreq(1)`). */
  requirement: string;
}

/**
 * The app's own package.json read. A release (`desktopUpdates`) takes only packs whose signature leads to Apple: with any
 * other requirement, such as the one local builds use for their ad hoc signatures, it takes none.
 */
export function ownApp(pkg: unknown, platform: NodeJS.Platform = process.platform): OwnApp {
  const { version, desktopUpdates, codePack } = Object(pkg) as Record<string, unknown>;
  const { shell, requirement } = Object(codePack) as Record<string, unknown>;
  const taken =
    platform === 'darwin' &&
    isVersion(version) &&
    typeof shell === 'string' &&
    shell !== '' &&
    typeof requirement === 'string' &&
    requirement !== '' &&
    (desktopUpdates !== true || requirement.startsWith('anchor apple generic and '));
  return { version: String(version), shell: taken ? shell : null, requirement: taken ? requirement : '' };
}

/**
 * Whether a pack is whole and signed as `requirement` asks: `broken` when codesign says it is not (1: a file changed,
 * gone or added; 3: another signer), `unknown` when it gave no answer. About 20 ms.
 */
export function checkSeal(bundle: string, requirement: string): 'ok' | 'broken' | 'unknown' {
  const { status, error } = spawnSync('/usr/bin/codesign', ['--verify', '--strict', '-R', `=${requirement}`, bundle], { stdio: 'ignore', timeout: 15_000 });
  if (error || status === null) return 'unknown';
  return status === 0 ? 'ok' : status === 1 || status === 3 ? 'broken' : 'unknown';
}

/** A pack's own package.json (`null`: there is none to read). */
export function readPack(bundle: string): { version: unknown; shell: unknown } | null {
  try {
    const { version, shell } = Object(JSON.parse(readFileSync(join(packCodeOf(bundle), 'package.json'), 'utf8')));
    return { version, shell };
  } catch {
    return null;
  }
}

export interface Choice {
  /** The pack to run; null: the app's own code. */
  pack: string | null;
  /** For the log: why. */
  why: string;
  /** The state from now on, when this start changes it. */
  state?: CodeState;
  /** A pack to delete. */
  remove?: string;
}

/**
 * The code this start runs. `seal` and `read` look at the pack and are asked only when nothing cheaper decided; what the
 * pack says of itself counts only once its signature holds. `handsOver`: another start of the app runs in this folder, so
 * this one only gives it its arguments: it proves nothing about the pack, and changes nothing.
 */
export function chooseCode({
  own,
  state,
  exists,
  seal,
  read,
  handsOver = false,
}: {
  own: OwnApp;
  state: CodeState;
  exists: (version: string) => boolean;
  seal: (version: string) => ReturnType<typeof checkSeal>;
  read: (version: string) => ReturnType<typeof readPack>;
  handsOver?: boolean;
}): Choice {
  const { version } = state;
  const appRuns = (why: string, rest: Partial<Choice> = {}): Choice => ({ pack: null, why, ...(handsOver ? {} : rest) });
  if (own.shell === null) return appRuns('this build takes no code pack');
  if (version === null) return appRuns('no code pack');
  if (state.bad.includes(version)) return appRuns(`code pack ${version} did not start here`);
  if (!isNewer(version, own.version)) return appRuns(`code pack ${version} is not newer`);
  if (state.status === 'waiting') return appRuns(`code pack ${version} waits for a newer runtime`);
  if (state.status !== 'good' && state.tries >= MAX_TRIES)
    return appRuns(`code pack ${version} never came up in ${state.tries} starts`, { state: markBad(state, version) });
  if (!exists(version)) return appRuns(`code pack ${version} is gone`);
  const sealed = seal(version);
  if (sealed === 'unknown') return appRuns(`the signature of code pack ${version} could not be checked`);
  // Not `bad`: the download or the disk damaged it, and the next update brings it again.
  if (sealed === 'broken') return appRuns(`code pack ${version} is not as it was signed`, { remove: version, state: { ...state, version: null, status: 'staged', tries: 0 } });
  const pack = read(version);
  if (pack?.version !== version) return appRuns(`code pack ${version} says it is ${JSON.stringify(pack?.version)}`);
  if (pack.shell !== own.shell) return appRuns(`code pack ${version} is for another app`);
  if (state.status === 'good') return { pack: version, why: 'it works here' };
  if (handsOver) return { pack: version, why: 'another start runs: not counted' };
  return { pack: version, why: `start ${state.tries + 1} of ${MAX_TRIES}`, state: { ...state, tries: state.tries + 1 } };
}

/** The state once `version` is known not to start here. */
export const markBad = (state: CodeState, version: string): CodeState => ({
  version: state.version === version ? null : state.version,
  status: state.version === version ? 'staged' : state.status,
  tries: state.version === version ? 0 : state.tries,
  bad: [...new Set([...state.bad, version])],
});

/**
 * Electron's folder (`userData`) of this start, as the packaged app sets it once it runs (`profile.ts`): a test run's is
 * in the Open Artifacts home it was given (null when it was given none: that run does not start), a person's is the
 * default for the app's name, or the one of before the rename while that one is still in use (`legacy.ts`).
 */
export function userDataOf({
  argv,
  env,
  appData,
  name,
  userHome = homedir(),
  exists = existsSync,
}: {
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  appData: string;
  name: string;
  userHome?: string;
  exists?: (path: string) => boolean;
}): string | null {
  if (argv.includes('--test-mode') || /^(1|true|yes|on)$/i.test(env.OA_DESKTOP_TEST ?? '')) {
    let given = env.OPEN_ARTIFACTS_HOME ?? env.OPEN_ARTIFACT_HOME;
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === '--home' && i + 1 < argv.length) given = argv[++i];
      else if (argv[i]!.startsWith('--home=')) given = argv[i]!.slice('--home='.length);
    }
    if (!given) return null;
    const home = given === '~' ? userHome : resolve(given.startsWith('~/') ? join(userHome, given.slice(2)) : given);
    return join(home, 'desktop', 'user-data');
  }
  const userData = join(appData, name);
  const before = join(appData, 'Open Artifact');
  return !exists(userData) && exists(before) ? before : userData;
}

/**
 * Whether the app runs in Electron folder `dir` already: Chromium's lock there is a link to `<host>-<pid>`. After a crash
 * the pid may be another program's by now; then this start is taken for one that hands over, which costs it nothing but
 * its place in the count.
 */
export function runsIn(dir: string, { alive = processAlive, host = hostname() }: { alive?: (pid: number) => boolean; host?: string } = {}) {
  let target: string;
  try {
    target = readlinkSync(join(dir, 'SingletonLock'));
  } catch {
    return false;
  }
  const match = /^(.+)-(\d+)$/.exec(target);
  return !!match && match[1] === host && alive(Number(match[2]));
}

function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
