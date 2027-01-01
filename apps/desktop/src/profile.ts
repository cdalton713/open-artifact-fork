import { errorInfo } from './errors.ts';
import type { ArtifactAppManifest } from './types.ts';
/**
 * Where the app keeps things, decided before anything else runs.
 *
 * - The Open Artifacts home (the profile: the daemon, the library, the settings): `--home <dir>`, else
 *   `$OPEN_ARTIFACTS_HOME`, else `~/.agents/open-artifacts`. A run that may use the person's own home (a packaged app, a
 *   shared one) finds it with harness-kit's `resolveHome`: the home before 0.23, `~/.agents/open-artifact`, is moved
 *   there once, or used while both exist.
 * - The daemon's port: `--port <n>`, else `$OPEN_ARTIFACTS_PORT`, else the daemon's own setting (4800, or the next free one).
 * - Electron's own folders (`userData`, `sessionData`, `logs`, `crashDumps`): a packaged app run by the person,
 *   Electron's defaults; a development run, or any run in test mode (the packaged app's too), `<home>/desktop/…`, so it
 *   never writes beside the installed app and does not depend on HOME.
 * - The Open Artifacts folder new artifacts go into (`homeWorkspace`): the home's `settings.json`, else, in a guarded
 *   run, `$OPEN_ARTIFACTS_HOME_WORKSPACE` or `<home>-workspace` (passed to the daemon), else the daemon's default
 *   (`~/OpenArtifacts`). A guarded run never makes folders in the person's own one, where their agents' daemon writes.
 *
 * Guarded (not packaged, or in test mode: how the tests start the packaged app), two things refuse to start, before
 * the app connects to anything: the default home (`~/.agents/open-artifacts`, the person's own library), and port 4800
 * (the person's own daemon), or no port at all (the daemon would take 4800 when it is free).
 *
 * `--shared-home` (a development run only, never a packaged app or test mode) asks for the opposite on purpose: the
 * default home and whatever daemon serves it, so the app shows the person's own library. Electron's folders stay in
 * `<home>/desktop/…`; the launcher (`scripts/dev-desktop.mjs`) then never stops that daemon or pins its runtime.
 *
 * Pure functions: `main.ts` passes `process.argv`, `process.env` and `app.isPackaged`; the tests pass their own.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { DEFAULT_HOME, LEGACY_HOME, envValue, legacyEnvName, resolveHome } from '@openartifactsai/harness-kit/legacy';

/** The home the person's own agents use. */
export { DEFAULT_HOME };
/** The port the person's own daemon listens on by default. */
export const DEFAULT_PORT = 4800;

/** `~` and `~/…` against the home folder; everything else resolved. */
export function expandHome(path: string, home = homedir()) {
  if (path === '~') return home;
  return resolve(path.startsWith('~/') ? join(home, path.slice(2)) : path);
}

/** The value after `--name` (or of `--name=value`), the last one given; `undefined` when absent. */
export function argValue(argv: readonly string[], name: string) {
  let value: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === `--${name}` && i + 1 < argv.length) value = argv[++i];
    else if (arg.startsWith(`--${name}=`)) value = arg.slice(name.length + 3);
  }
  return value;
}

/** Every value of a repeated `--name`. */
export function argValues(argv: readonly string[], name: string) {
  const values: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === `--${name}` && i + 1 < argv.length) values.push(argv[++i]);
    else if (arg.startsWith(`--${name}=`)) values.push(arg.slice(name.length + 3));
  }
  return values;
}

/** The account's home folder from the user database, whatever HOME says. */
function accountHomeDir() {
  try {
    return userInfo().homedir || null;
  } catch {
    return null;
  }
}

const truthy = (value: unknown) => /^(1|true|yes|on)$/i.test(String(value ?? ''));

/**
 * The profile of this run. `problems` lists why it must not start (empty: it may); the app prints them and exits.
 *
 * `testMode` (`--test-mode` or `OA_DESKTOP_TEST=1`): the window is never shown, the Dock icon is hidden, links out are
 * only logged, and `debugPort` (`--devtools-port` or `OA_DESKTOP_DEBUG_PORT`) opens Chrome's remote debugging there.
 */
export interface ProfileOptions {
  argv?: readonly string[];
  env?: NodeJS.ProcessEnv;
  packaged?: boolean;
  userHome?: string;
  accountHome?: string | null;
  /**
   * The person's own home under the user folder `userHome`, for a run that uses it (a packaged app, a shared one):
   * harness-kit's `resolveHome`, which moves the home before 0.23 to the new place. Tests pass their own.
   */
  findHome?: (userHome: string) => string;
}
/** The person's own home under `userHome` (harness-kit's `resolveHome`, reading no variable). */
const findOwnHome = (userHome: string) => resolveHome({ env: {}, userHome });
export interface Profile {
  packaged: boolean;
  guarded: boolean;
  sharedHome: boolean;
  home: string;
  port: number | null;
  workspace: string | null;
  paths: { userData: string; sessionData: string; logs: string; crashDumps: string } | null;
  testMode: boolean;
  debugPort: number | null;
  open: string[];
  locale: 'en' | 'zh' | null;
  theme: 'light' | 'dark' | null;
  thumbnails: boolean;
  offline: boolean;
  appUpdate: string[] | null;
  problems: string[];
}
export function resolveProfile({
  argv = [],
  env = {},
  packaged = false,
  userHome = homedir(),
  accountHome = accountHomeDir(),
  findHome = findOwnHome,
}: ProfileOptions = {}): Profile {
  const problems: string[] = [];
  // The variables by either name: this runs before anything adopts the names from before 0.23.
  const homeArg = argValue(argv, 'home') ?? envValue(env, 'OPEN_ARTIFACTS_HOME');
  let home = expandHome(homeArg || DEFAULT_HOME, userHome);
  const defaultHome = expandHome(DEFAULT_HOME, userHome);
  // The default home under HOME, and under the account's real home folder (HOME may point elsewhere), each also by its
  // name before 0.23 (an older launcher or adapter names it).
  const userHomes = [userHome, ...(accountHome && accountHome !== userHome ? [accountHome] : [])];
  const ownHomeUnder = (path: string) => userHomes.find((dir) => path === expandHome(DEFAULT_HOME, dir) || path === expandHome(LEGACY_HOME, dir));
  const isOwnHome = (path: string) => ownHomeUnder(path) !== undefined;

  const portArg = argValue(argv, 'port') ?? envValue(env, 'OPEN_ARTIFACTS_PORT');
  let port: number | null = null;
  if (portArg !== undefined && portArg !== '') {
    port = Number(portArg);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      problems.push(`--port ${portArg}: not a port number.`);
      port = null;
    }
  }

  const testMode = truthy(env.OA_DESKTOP_TEST) || argv.includes('--test-mode');
  // Shared: a development run that asked for the person's own home (and its daemon), on purpose.
  const sharedAsked = argv.includes('--shared-home');
  const sharedRefusal = !sharedAsked
    ? null
    : testMode
      ? '--shared-home is not for test mode: a test run never uses the default home.'
      : packaged
        ? '--shared-home is for development runs: a packaged app uses the default home already.'
        : !isOwnHome(home)
          ? `--shared-home uses the default home (${defaultHome}): leave out --home and OPEN_ARTIFACTS_HOME.`
          : null;
  if (sharedRefusal) problems.push(sharedRefusal);
  const sharedHome = sharedAsked && !sharedRefusal;
  // Guarded: a development run, and any test-mode run (the packaged app's too, which tests start), never touches the
  // person's own home, port or Electron folders, unless it is a shared one.
  const guarded = (!packaged || testMode) && !sharedHome;
  if (guarded) {
    if (isOwnHome(home))
      problems.push(
        `This development or test run does not use the default home (${defaultHome}): pass --home <dir> or set OPEN_ARTIFACTS_HOME to a folder of its own.`,
      );
    if (port === DEFAULT_PORT)
      problems.push(
        `This development or test run does not use port ${DEFAULT_PORT}, the port of your own Open Artifacts daemon: pass --port <n> with another port.`,
      );
    else if (port === null && !problems.some((line) => line.startsWith('--port')))
      problems.push(`This development or test run needs a port of its own for its daemon: pass --port <n> (not ${DEFAULT_PORT}) or set OPEN_ARTIFACTS_PORT.`);
  } else {
    // The person's own home: where it is now (the home before 0.23 is moved to the new place, or used while both exist).
    const ownUnder = ownHomeUnder(home);
    if (ownUnder !== undefined) home = findHome(ownUnder);
  }

  const appDir = guarded || sharedHome ? join(home, 'desktop') : null;
  // The Open Artifacts folder (`homeWorkspace`, where new artifacts go) of a guarded run stays in its home too: the
  // daemon's default, ~/OpenArtifacts, is the person's own, which their agents' daemon also writes into.
  const workspaceEnv = envValue(env, 'OPEN_ARTIFACTS_HOME_WORKSPACE');
  const workspace = guarded ? (workspaceEnv ? expandHome(workspaceEnv, userHome) : `${home}-workspace`) : null;
  const debugRaw = argValue(argv, 'devtools-port') ?? env.OA_DESKTOP_DEBUG_PORT;
  const debugPort = debugRaw ? Number(debugRaw) : null;
  if (debugRaw && (!Number.isInteger(debugPort) || (debugPort ?? 0) < 1 || (debugPort ?? 0) > 65535))
    problems.push(`--devtools-port ${debugRaw}: not a port number.`);
  if (debugPort && !testMode) problems.push('--devtools-port is for test mode only (--test-mode or OA_DESKTOP_TEST=1).');

  // Test mode only: the language and the look a run uses instead of the system's, and thumbnails taken although the
  // window is not shown. Outside test mode these are refused, so a person's run always follows the system.
  const testOnly = { locale: argValue(argv, 'locale'), theme: argValue(argv, 'theme'), appUpdate: argValue(argv, 'app-update') };
  if (testOnly.locale !== undefined && !/^(en|zh)$/.test(testOnly.locale)) problems.push(`--locale ${testOnly.locale}: en or zh.`);
  if (testOnly.theme !== undefined && !/^(light|dark)$/.test(testOnly.theme)) problems.push(`--theme ${testOnly.theme}: light or dark.`);
  if (testOnly.appUpdate !== undefined && !/^(full:)?\d+\.\d+\.\d+(,(full:)?\d+\.\d+\.\d+)*$/.test(testOnly.appUpdate)) problems.push(`--app-update ${testOnly.appUpdate}: not a version.`);
  const thumbnails = argv.includes('--thumbnails');
  const offline = argv.includes('--offline');
  for (const [name, given] of [
    ['locale', testOnly.locale !== undefined],
    ['theme', testOnly.theme !== undefined],
    ['thumbnails', thumbnails],
    ['offline', offline],
    ['app-update', testOnly.appUpdate !== undefined],
  ]) {
    if (given && !testMode) problems.push(`--${name} is for test mode only (--test-mode or OA_DESKTOP_TEST=1).`);
  }

  return {
    packaged,
    /** A development or test-mode run: refuses the default home and port 4800, and keeps Electron's folders in the home. */
    guarded,
    /** A development run on the default home (`--shared-home`): the person's own library and daemon. */
    sharedHome,
    home,
    port,
    /**
     * A guarded run: the Open Artifacts folder its daemon takes while the home's `settings.json` names none,
     * `<home>-workspace` (or `$OPEN_ARTIFACTS_HOME_WORKSPACE`). null: the daemon's own default, `~/OpenArtifacts`.
     */
    workspace,
    /** Electron's folders (null: Electron's defaults, in a packaged app the person runs). */
    paths: appDir
      ? { userData: join(appDir, 'user-data'), sessionData: join(appDir, 'session'), logs: join(appDir, 'logs'), crashDumps: join(appDir, 'crash-dumps') }
      : null,
    testMode,
    debugPort: problems.length ? null : debugPort,
    /** Artifacts to open in tabs at start (`--open <id or open-artifacts:// link>`, repeatable). */
    open: argValues(argv, 'open'),
    /** Test mode: `--locale en|zh` (null: the system's language). */
    locale: testMode && (testOnly.locale === 'en' || testOnly.locale === 'zh') ? testOnly.locale : null,
    /** Test mode: `--theme light|dark` (null: the system's look). */
    theme: testMode && (testOnly.theme === 'light' || testOnly.theme === 'dark') ? testOnly.theme : null,
    /** Test mode: `--thumbnails` takes thumbnails although the window is never shown. */
    thumbnails: testMode && thumbnails,
    /** Test mode: `--offline` refuses (and logs) every request a page makes off this computer (`offline.mjs`). */
    offline: testMode && offline,
    /** Test mode: `--app-update [full:]<version>[,…]` stands in for newer releases of this app (`app-update-electron.ts`). */
    appUpdate: testMode ? (testOnly.appUpdate?.split(',') ?? null) : null,
    problems,
  };
}

/** The daemon a home's `daemon.json` names listens on 4800: the person's own, which a development build must not use. */
export function daemonOnDefaultPort(state: { url?: string } | null | undefined) {
  if (!state?.url) return false;
  try {
    const url = new URL(state.url);
    return Number(url.port || (url.protocol === 'https:' ? 443 : 80)) === DEFAULT_PORT;
  } catch {
    return false;
  }
}

/** What of a profile the daemon's environment comes from. */
export type DaemonProfile = Pick<Profile, 'home' | 'port'> & Partial<Pick<Profile, 'workspace'>>;

/**
 * The environment the daemon starts with: this app's, without what would point it elsewhere (another daemon's entry
 * or address, an agent's harness and session), plus the home, the port and (a guarded run) the Open Artifacts folder of
 * this profile.
 */
export function daemonEnv(env: NodeJS.ProcessEnv, profile: DaemonProfile) {
  const out = { ...env };
  for (const name of [
    'OPEN_ARTIFACTS_DAEMON_BIN',
    'OPEN_ARTIFACTS_DAEMON_URL',
    'OPEN_ARTIFACTS_DAEMON_PID',
    'OPEN_ARTIFACTS_APP_PID',
    'OPEN_ARTIFACTS_HARNESS',
    'OPEN_ARTIFACTS_SESSION',
    'ELECTRON_RUN_AS_NODE',
    'OA_DESKTOP_TEST',
    'OA_DESKTOP_DEBUG_PORT',
  ]) {
    delete out[name];
    // Its name before 0.23 too, which the daemon would otherwise take for the new one.
    const legacy = legacyEnvName(name);
    if (legacy) delete out[legacy];
  }
  out.OPEN_ARTIFACTS_HOME = profile.home;
  if (profile.port) out.OPEN_ARTIFACTS_PORT = String(profile.port);
  if (profile.workspace) out.OPEN_ARTIFACTS_HOME_WORKSPACE = profile.workspace;
  return out;
}

// ---- the single-artifact app: an artifact installed as an app of its own ----

/**
 * The file an artifact's app carries in its package (`Contents/Resources/artifact-app.json`, inside the package's
 * seal): `{ schemaVersion, installId, artifactId, home, templateVersion }`. The desktop app's own package has none.
 * Its presence alone decides the mode: present, this run is the single-artifact app whatever it holds (a file that
 * does not parse or lacks a field is that app's problem, never a desktop app); absent, the desktop app as always.
 * Only a packaged app reads it (a development run is always the desktop app).
 */
export const ARTIFACT_APP_FILE = 'artifact-app.json';
/** The version of `artifact-app.json` this code writes and reads. */
export const ARTIFACT_APP_SCHEMA = 1;
const INSTALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ARTIFACT_ID = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * The single-artifact app's file, or null when there is none (the desktop app). `{ manifest, problems }`: `manifest`
 * is the file's fields once they are all there and well formed (else null), `problems` why this app cannot start
 * (none: it may). `exists(path)`: whether the home folder is there (a test's own).
 */
export function readArtifactApp(
  resourcesPath: string,
  {
    packaged = true,
    read = (path) => readFileSync(path, 'utf8'),
    exists = (path) => existsSync(path),
  }: { packaged?: boolean; read?: (path: string) => string; exists?: (path: string) => boolean } = {},
) {
  if (!packaged || typeof resourcesPath !== 'string' || !resourcesPath) return null;
  const file = join(resourcesPath, ARTIFACT_APP_FILE);
  let text: string;
  try {
    text = read(file);
  } catch (error) {
    if (errorInfo(error).code === 'ENOENT') return null;
    return { file, manifest: null, problems: [`${ARTIFACT_APP_FILE} cannot be read: ${errorInfo(error).message ?? error}`] };
  }
  return { file, ...checkArtifactApp(text, { exists }) };
}

/** `artifact-app.json`'s text, checked: `{ manifest, problems }` (see {@link readArtifactApp}). Pure but for `exists`. */
export function checkArtifactApp(
  text: string,
  { exists = (path) => existsSync(path) }: { exists?: (path: string) => boolean } = {},
): { manifest: ArtifactAppManifest | null; problems: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { manifest: null, problems: [`${ARTIFACT_APP_FILE} is not JSON.`] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { manifest: null, problems: [`${ARTIFACT_APP_FILE} is not an object.`] };
  const raw = parsed as Record<string, unknown>;
  const problems: string[] = [];
  if (raw.schemaVersion !== ARTIFACT_APP_SCHEMA)
    problems.push(`${ARTIFACT_APP_FILE}: schemaVersion ${JSON.stringify(raw.schemaVersion)} is not ${ARTIFACT_APP_SCHEMA}.`);
  if (typeof raw.installId !== 'string' || !INSTALL_ID.test(raw.installId)) problems.push(`${ARTIFACT_APP_FILE}: installId is missing or not an install id.`);
  if (typeof raw.artifactId !== 'string' || !ARTIFACT_ID.test(raw.artifactId))
    problems.push(`${ARTIFACT_APP_FILE}: artifactId is missing or not an artifact id.`);
  if (typeof raw.home !== 'string' || !isAbsolute(raw.home) || normalize(raw.home) !== raw.home || raw.home.includes('\0'))
    problems.push(`${ARTIFACT_APP_FILE}: home is missing or not an absolute folder.`);
  else if (!exists(raw.home)) problems.push(`The Open Artifacts home of this app is not there: ${raw.home}`);
  if (typeof raw.templateVersion !== 'string' || !raw.templateVersion) problems.push(`${ARTIFACT_APP_FILE}: templateVersion is missing.`);
  if (problems.length) return { manifest: null, problems };
  return {
    manifest: {
      schemaVersion: raw.schemaVersion as number,
      installId: raw.installId as string,
      artifactId: raw.artifactId as string,
      home: raw.home as string,
      templateVersion: raw.templateVersion as string,
    },
    problems,
  };
}

/** `argv` without any `--name <value>` or `--name=value`. */
function withoutArg(argv: readonly string[], name: string) {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === `--${name}`) i++;
    else if (!argv[i].startsWith(`--${name}=`)) out.push(argv[i]);
  }
  return out;
}

/**
 * The profile of a single-artifact app's run (see {@link resolveProfile}): the same switches and the same guards, but
 * the home is the one its own `artifact-app.json` names, never `--home`, never `$OPEN_ARTIFACTS_HOME` (or its name
 * before 0.23, `$OPEN_ARTIFACT_HOME`), never the default (`ignoredHome` says what was given and not used). A file that
 * names the person's own home, by its name before 0.23 too (an app installed then), gets it where it is now. Electron's folders are this app's own,
 * `<home>/desktop/apps/<installId>/`, in every run (the person's too): Electron's single-instance lock is on that
 * folder, so the app never meets the desktop app's lock (which would make it a second desktop app) or another
 * artifact's. `--open` and links are not taken: this app shows its one artifact.
 */
export function resolveArtifactAppProfile({
  manifest,
  argv = [],
  env = {},
  packaged = true,
  userHome = homedir(),
  accountHome = accountHomeDir(),
  findHome = findOwnHome,
}: ProfileOptions & { manifest: ArtifactAppManifest }) {
  const ignoredHome = argValue(argv, 'home') ?? envValue(env, 'OPEN_ARTIFACTS_HOME') ?? null;
  const ownEnv = { ...env };
  for (const name of ['OPEN_ARTIFACTS_HOME', legacyEnvName('OPEN_ARTIFACTS_HOME')]) if (name) delete ownEnv[name];
  const base = resolveProfile({
    argv: [...withoutArg(withoutArg(argv, 'home'), 'open'), '--home', manifest.home],
    env: ownEnv,
    packaged,
    userHome,
    accountHome,
    findHome,
  });
  const appDir = artifactAppDir(manifest.home, manifest.installId);
  return {
    ...base,
    mode: 'artifact-app',
    installId: manifest.installId,
    artifactId: manifest.artifactId,
    ignoredHome: ignoredHome && ignoredHome !== manifest.home ? ignoredHome : null,
    open: [],
    paths: { userData: appDir, sessionData: join(appDir, 'session'), logs: join(appDir, 'logs'), crashDumps: join(appDir, 'crash-dumps') },
  };
}

/** An installed artifact app's own Electron folder: `<home>/desktop/apps/<installId>/`. */
export const artifactAppDir = (home: string, installId: string) => join(home, 'desktop', 'apps', installId);

/** The `.app` package an executable runs from (`<x>.app/Contents/MacOS/<exe>`), or null. */
export function bundleOfExecutable(execPath: string | null | undefined) {
  const contents = dirname(dirname(String(execPath ?? '')));
  const bundle = dirname(contents);
  return basename(contents) === 'Contents' && bundle.endsWith('.app') ? bundle : null;
}

/**
 * Where the desktop app keeps its settings (`settings.json`: the look and the language the artifact apps follow too):
 * its Electron `userData`. A guarded run (test mode) keeps it in the home (`<home>/desktop/user-data`); the person's
 * packaged run in Electron's default for the app's name (`defaultUserData`, read before the artifact app moves its own).
 */
export const desktopSettingsDir = ({ home, guarded, defaultUserData }: { home: string; guarded: boolean; defaultUserData: string }) =>
  guarded ? join(home, 'desktop', 'user-data') : defaultUserData;
