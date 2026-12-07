/**
 * The names of before the rename (0.23.0), when the product was "Open Artifact", and what keeps working what was made
 * under them: an app updated in place from 0.19.x keeps its settings, its sign-ins, the apps it installed and the
 * links people wrote down. The app writes only the new names; the old ones are spelled here and nowhere else in its
 * code. Each one, who still has it, and what is done with it:
 *
 * - **Electron's folder** `~/Library/Application Support/Open Artifact` (the person's run: `settings.json`, the
 *   sessions' sign-ins and site data, the single-instance lock). Electron names the folder after the app, so the
 *   renamed app would start empty. It is renamed to `Open Artifacts` before anything opens it, and a link is left at
 *   the old path for an older copy of the app and the artifact apps built by one, which still look there
 *   ({@link adoptLegacyUserData}).
 * - **The keychain item** "Open Artifact Safe Storage": Chromium encrypts the cookies of a session folder with a key
 *   it keeps in the keychain under the app's name. A folder made before the rename keeps using that item
 *   ({@link safeStorageName}); under the new name its sign-ins could no longer be read.
 * - **The partitions** `persist:open-artifact-pages` and `persist:open-artifact-servers` (the artifacts' pages and
 *   the servers' pages): their folders are renamed to the new partitions' ({@link adoptLegacyPartitions}).
 * - **The install folder** `~/Applications/Open Artifact Apps` of "install as app": the records of the apps installed
 *   there name it. It is read beside the new one; the apps there stay (the Dock, Launchpad and aliases know them by
 *   that path) and are rebuilt and uninstalled there, new installs go to the new folder, and the old folder is removed
 *   once it holds no app (`installed-apps.ts`).
 * - **The link scheme** `open-artifact://artifact/<id>`: links written down before. Taken as `open-artifacts://`
 *   (`links.ts`, `navigation.ts`, `artifact-app.ts`), and declared beside it when a package declares the scheme.
 * - **The app's package** `Open Artifact.app`: an update installs over the app where it is, so an app updated from
 *   0.19.x keeps that file name; artifact apps look for the desktop app there too.
 * - **The update feed 0.19.x apps read**: `desktop-updates-darwin-arm64.json` and `Open-Artifact-<v>-darwin-arm64.zip`
 *   in the releases of `JimLiu/open-artifact` (GitHub sends that address on to the renamed repository). Each release
 *   carries them beside its own ({@link legacyUpdateFeed}, `scripts/release.ts`).
 *
 * Pure functions on paths (no Electron): the unit tests check them in folders of their own.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { updateFeed } from './app-update-feed.ts';

/** The product's name: a package's `productName`, and so Electron's `app.name` in a package. */
export const PRODUCT_NAME = 'Open Artifacts';
/** Its name before 0.23.0. */
export const LEGACY_PRODUCT_NAME = 'Open Artifact';
/** Electron's `app.name` before the rename, by its name now: a package's, and a development run's (package.json `name`). */
const LEGACY_APP_NAMES: Readonly<Record<string, string>> = {
  [PRODUCT_NAME]: LEGACY_PRODUCT_NAME,
  'open-artifacts-desktop': 'open-artifact-desktop',
};
/** The app's name before the rename, for its name now (null: it had no other). */
export const legacyAppNameOf = (name: string) => (Object.hasOwn(LEGACY_APP_NAMES, name) ? LEGACY_APP_NAMES[name]! : null);

/** The link scheme before 0.23.0 (`open-artifact://artifact/<id>`), still taken. */
export const LEGACY_SCHEME = 'open-artifact';
/** The install folder's name before 0.23.0, in the account's Applications folder. */
export const LEGACY_INSTALL_DIR_NAME = 'Open Artifact Apps';
/** The install folder's old name beside the install folder of now. */
export const legacyInstallDirOf = (installDir: string) => join(dirname(installDir), LEGACY_INSTALL_DIR_NAME);
/** The desktop app's package and executable as 0.19.x installed it (an update keeps the package's file name). */
export const LEGACY_DESKTOP_BUNDLE = `${LEGACY_PRODUCT_NAME}.app`;
export const LEGACY_DESKTOP_EXECUTABLE = LEGACY_PRODUCT_NAME;
/** Where a desktop app of 0.19.x was usually put (and where an update left it). */
export const legacyDesktopBundles = (userHome = homedir()) => [
  join('/Applications', LEGACY_DESKTOP_BUNDLE),
  join(userHome, 'Applications', LEGACY_DESKTOP_BUNDLE),
];
/** The persistent partitions of before, and the ones that took their place. */
export const LEGACY_PARTITIONS: readonly (readonly [legacy: string, now: string])[] = [
  ['persist:open-artifact-pages', 'persist:open-artifacts-pages'],
  ['persist:open-artifact-servers', 'persist:open-artifacts-servers'],
];

/** The repository whose releases 0.19.x apps ask for updates (GitHub sends its addresses on to the renamed one). */
export const LEGACY_UPDATE_REPOSITORY = 'JimLiu/open-artifact';
/** The update feed 0.19.x apps look for in a release. */
export const LEGACY_UPDATE_FEED = 'desktop-updates-darwin-arm64.json';
/** The ZIP 0.19.x apps look for in a release: the release's own ZIP, byte for byte, under the old name. */
export const legacyUpdateZipOf = (version: string) => `Open-Artifact-${version}-darwin-arm64.zip`;
/**
 * Whether a release also carries the update of 0.19.x apps ({@link LEGACY_UPDATE_FEED} and
 * {@link legacyUpdateZipOf}). Turned off later, a 0.19.x app still updates, in two steps: to the newest release that
 * carries them, then from there.
 */
export const LEGACY_UPDATE_BRIDGE = true;

/**
 * The update feed of a release for 0.19.x apps: what their `validateFeed` asks for, the ZIP's address in the old
 * repository under its old name (`size` and `sha256`: that very ZIP's, which is the release's own).
 */
export function legacyUpdateFeed(version: string, size: number, sha256: string) {
  const feed = updateFeed(version, size, sha256, LEGACY_UPDATE_REPOSITORY);
  const entry = feed.releases[0]!;
  entry.updateTo.url = entry.updateTo.url.replace(/[^/]+$/, legacyUpdateZipOf(version));
  return feed;
}

/** Whether `pid` is a live process (`kill(pid, 0)`; EPERM: another user's, alive too). */
function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

const lstat = (path: string) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};
/** A folder that is a folder of its own (not a link, not a file). */
const realDir = (path: string) => !!lstat(path)?.isDirectory();
/** A folder with nothing in it but the Finder's `.DS_Store`. */
const emptyDir = (path: string) => {
  try {
    return readdirSync(path).every((name) => name === '.DS_Store');
  } catch {
    return false;
  }
};

/**
 * Whether an app runs in Electron folder `dir`: Chromium's lock there (`SingletonLock`, a link to `<host>-<pid>`)
 * names a live process of this computer. A lock left by a crash names a dead one (or another host's name, which a
 * Mac's name changing makes too): not running.
 */
export function instanceRunsIn(dir: string, { alive = processAlive, host = hostname() }: { alive?: (pid: number) => boolean; host?: string } = {}) {
  let target: string;
  try {
    target = readlinkSync(join(dir, 'SingletonLock'));
  } catch {
    return false;
  }
  const match = /^(.+)-(\d+)$/.exec(target);
  return !!match && match[1] === host && alive(Number(match[2]));
}

/** Electron's folder of before for the app's default folder now (`<appData>/Open Artifacts`), or null for another. */
export const legacyUserDataOf = (userData: string) => (basename(userData) === PRODUCT_NAME ? join(dirname(userData), LEGACY_PRODUCT_NAME) : null);

export interface UserDataChoice {
  /** The folder to run in (userData and sessionData). */
  userData: string;
  /**
   * `new`: nothing of before (or only a link to the new folder); `moved`: the old folder renamed to the new one;
   * `legacy-running`: the old folder, as it is, because an app of before runs in it (its lock hands this start over to
   * it); `legacy-kept`: the old folder, as it is, because it could not be renamed (tried again at the next start);
   * `both`: the new folder, with something in it, beside an old one, which is left.
   */
  outcome: 'new' | 'moved' | 'legacy-running' | 'legacy-kept' | 'both';
  /** The old folder (null for another name). */
  legacy: string | null;
  /** What went wrong, when something did (the rename, the link at the old path). */
  detail?: string;
}

/**
 * Electron's folder for the person's run, decided before anything opens it (Electron's lock, the settings, the
 * sessions). `userData`: the default folder for the app's name now (`<appData>/Open Artifacts`, worked out without
 * asking Electron, which would make it). With a folder of the old name there (a real folder, not a link):
 *
 * - no new folder (or an empty one: Electron makes it when an artifact app asks for its default): an app of before
 *   that runs in the old folder keeps it (`legacy-running`); otherwise the old folder is renamed to the new one, and a
 *   link to it left at the old path (`moved`); a rename that fails leaves the old folder in use (`legacy-kept`).
 * - a new folder with something in it: that one (`both`). Only this app makes it with something in it, after the move
 *   or on a computer that had nothing of before; an old folder beside it was made since by an older copy of the app.
 */
export function adoptLegacyUserData(
  userData: string,
  { alive = processAlive, host = hostname() }: { alive?: (pid: number) => boolean; host?: string } = {},
): UserDataChoice {
  const legacy = legacyUserDataOf(userData);
  if (!legacy || !realDir(legacy)) return { userData, outcome: 'new', legacy };
  if (lstat(userData)) {
    if (!realDir(userData) || !emptyDir(userData)) return { userData, outcome: 'both', legacy };
    try {
      removeEmptyDir(userData);
    } catch (error) {
      return { userData, outcome: 'both', legacy, detail: `${userData}: ${(error as Error).message}` };
    }
  }
  if (instanceRunsIn(legacy, { alive, host })) return { userData: legacy, outcome: 'legacy-running', legacy };
  try {
    renameSync(legacy, userData);
  } catch (error) {
    return { userData: legacy, outcome: 'legacy-kept', legacy, detail: (error as Error).message };
  }
  try {
    symlinkSync(basename(userData), legacy);
  } catch (error) {
    return { userData, outcome: 'moved', legacy, detail: `the link at ${legacy}: ${(error as Error).message}` };
  }
  return { userData, outcome: 'moved', legacy };
}

/** Removes an empty folder (and the `.DS_Store` that may be all there is in it). */
function removeEmptyDir(dir: string) {
  try {
    unlinkSync(join(dir, '.DS_Store'));
  } catch {
    // Not there.
  }
  rmdirSync(dir);
}

/**
 * The desktop app's Electron folder for an artifact app to read its settings from (`userData`: the default for the
 * app's name now): that one, or, while it is not there, the one of before (the desktop app had not renamed it yet).
 */
export function desktopUserDataOf(userData: string) {
  const legacy = legacyUserDataOf(userData);
  return legacy && !existsSync(userData) && existsSync(legacy) ? legacy : userData;
}

/** The folder Electron keeps a persistent partition's data in, in a session folder. */
export const partitionDirOf = (sessionData: string, partition: string) => join(sessionData, 'Partitions', partition.replace(/^persist:/, ''));

/**
 * The partitions of before in session folder `sessionData`, renamed to the ones that took their place (each only when
 * the new one is not there yet). Before any session opens them. Answers what was moved and what could not be.
 */
export function adoptLegacyPartitions(sessionData: string) {
  const moved: string[] = [];
  const failed: string[] = [];
  for (const [legacy, now] of LEGACY_PARTITIONS) {
    const from = partitionDirOf(sessionData, legacy);
    const to = partitionDirOf(sessionData, now);
    if (!realDir(from) || lstat(to)) continue;
    try {
      renameSync(from, to);
      moved.push(`${legacy} → ${now}`);
    } catch (error) {
      failed.push(`${legacy}: ${(error as Error).message}`);
    }
  }
  return { moved, failed };
}

/** The file in a session folder that says which keychain item its cookies are encrypted with: `{ name }`. */
export const SAFE_STORAGE_FILE = 'safe-storage.json';
/** What Chromium leaves in a session folder it has used: the cookies, and the sessions' other data. */
const SESSION_ENTRIES = ['Cookies', 'Network', 'Partitions', 'Local Storage', 'Session Storage', 'IndexedDB', 'Preferences'];

/**
 * The app's name for the keychain item of session folder `sessionData` ("<name> Safe Storage"), for an app named
 * `appName` now. The folder's own word ({@link SAFE_STORAGE_FILE}) when it has one; else, the first time: a folder
 * with sessions in it was made before the rename, under the old name (`legacy: true`); an empty or new one is the new
 * name's. That answer is written down, so that a folder keeps its item.
 */
export function safeStorageName(sessionData: string, appName: string): { name: string; legacy: boolean; written: boolean } {
  const legacyName = legacyAppNameOf(appName);
  const file = join(sessionData, SAFE_STORAGE_FILE);
  try {
    const said = JSON.parse(readFileSync(file, 'utf8'))?.name;
    if (typeof said === 'string' && said && said.length <= 200) return { name: said, legacy: said !== appName, written: false };
  } catch {
    // Not said yet.
  }
  const before = !!legacyName && SESSION_ENTRIES.some((entry) => !!lstat(join(sessionData, entry)));
  const name = before ? legacyName! : appName;
  let written = false;
  try {
    mkdirSync(sessionData, { recursive: true });
    writeFileSync(file, `${JSON.stringify({ name }, null, 2)}\n`);
    written = true;
  } catch {
    // Said again next time, the same way while the folder is as it is.
  }
  return { name, legacy: name !== appName, written };
}

/** What {@link useSafeStorageName} needs of Electron's `app`. */
export interface NamedApp {
  name: string;
  setName(name: string): void;
  whenReady(): Promise<unknown>;
}

/**
 * Makes Electron take the keychain item of session folder `sessionData` ({@link safeStorageName}). Electron names the
 * item after `app.name` once, after the app's code first ran and before it is ready: so the old name is set now, and
 * the name of now is put back once the app is ready (the menus, the About panel and the user agent say it). Called
 * after Electron's folders are set (`app.setPath`: their defaults would follow the old name too), before ready.
 */
export function useSafeStorageName(app: NamedApp, sessionData: string, log: (line: string) => void = () => {}) {
  const now = app.name;
  const said = safeStorageName(sessionData, now);
  if (!said.legacy) return said;
  log(`keychain: the sessions in ${sessionData} keep the item "${said.name} Safe Storage" (made before the rename)`);
  app.setName(said.name);
  void app.whenReady().then(() => app.setName(now));
  return said;
}
