/**
 * Opening an existing owner session (or bringing its app to the front) on this computer (`artifacts.open_session`).
 *
 * Like `AppLinks` (`app-links.ts`), how a harness opens a session is read only from a profile file on disk that ships
 * with the daemon or is the person's own (`openSessionOf` in `harness-profiles.ts`), never from an adapter:
 *
 * - `url` (`codex://threads/${session}`): opened when this computer has a handler for its scheme (`mode: 'session'`).
 * - `app.darwinBundleId` (`com.google.antigravity` on macOS): activates the app when it is installed (`mode: 'app'`).
 *
 * Respects `$OPEN_ARTIFACTS_APP_LINKS` (`off` disables opening external apps; a program path runs that program in
 * tests instead of the system opener, receiving the URL or `bundle:<bundleId>`).
 */

import { execFile, spawn } from 'node:child_process';
import {
  LINK_STARTERS_TTL_MS,
  LINK_STARTERS_WAIT_MS,
  hasScreen,
  type HarnessOpenSession,
  type SessionRef,
} from '@openartifactsai/protocol';
import { appLinksSetting, systemHandled, systemOpenLink, type LinkOpener, type SchemeCheck } from './app-links.ts';
import { openSessionOf, openSessionScheme } from './harness-profiles.ts';
import { nudgeableSession } from './nudge.ts';

/** Which of `bundleIds` macOS Launch Services has an application for. */
export type BundleCheck = (bundleIds: string[]) => Promise<ReadonlySet<string>>;

/** Activates a macOS application by bundle id: true once the system took it. */
export type AppOpener = (bundleId: string) => Promise<boolean>;

export interface SessionOpenerOptions {
  handled?: SchemeCheck;
  hasBundle?: BundleCheck;
  openLink?: LinkOpener;
  openApp?: AppOpener;
  openSessionOf?: (harness: string) => HarnessOpenSession | null;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  log?: (line: string) => void;
}

const SYSTEM_TIMEOUT_MS = 10_000;
const OPENER_WAIT_MS = 5_000;

const output = (command: string, args: string[]): Promise<string | null> =>
  new Promise((done) => {
    execFile(command, args, { timeout: SYSTEM_TIMEOUT_MS, windowsHide: true, shell: false }, (error, stdout) => done(error ? null : String(stdout)));
  });

/** Prints the bundle ids, of the ones it is given, that macOS Launch Services has an application for, one per line. */
const MAC_BUNDLES = `ObjC.import('AppKit');
function run(ids) {
  return ids.filter((id) => !$.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(id).isNil()).join('\\n');
}`;

/** {@link BundleCheck} of this computer. */
export const systemHasBundle: BundleCheck = async (bundleIds) => {
  if (!bundleIds.length || process.platform !== 'darwin') return new Set();
  const said = await output('osascript', ['-l', 'JavaScript', '-e', MAC_BUNDLES, ...bundleIds]);
  const found = new Set((said ?? '').split(/\s+/));
  return new Set(bundleIds.filter((id) => found.has(id)));
};

/** Activates a macOS app by bundle id (`open -b <bundleId>`), or runs `program` with `bundle:<bundleId>` in tests. */
export function systemOpenApp(bundleId: string, program: string | null = null): Promise<boolean> {
  if (!program && process.platform !== 'darwin') return Promise.resolve(false);
  const [command, args] = program ? [program, [`bundle:${bundleId}`]] : ['open', ['-b', bundleId]];
  return new Promise((done) => {
    try {
      const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true, shell: false });
      const waited = setTimeout(() => done(true), OPENER_WAIT_MS);
      waited.unref();
      child.on('error', () => {
        clearTimeout(waited);
        done(false);
      });
      child.on('exit', (code) => {
        clearTimeout(waited);
        done(code === 0);
      });
      child.unref();
    } catch {
      done(false);
    }
  });
}

/** The URL that opens `session` using `template`. */
export const sessionLinkUrl = (template: string, session: string): string => template.replace('${session}', () => encodeURIComponent(session));

/** Opens or focuses an artifact's owner session on this computer when its profile says how and the app is installed. */
export class SessionOpener {
  readonly #options: SessionOpenerOptions;
  readonly #schemes = new Map<string, { at: number; ok: boolean }>();
  readonly #askingScheme = new Map<string, Promise<boolean>>();
  readonly #bundles = new Map<string, { at: number; ok: boolean }>();
  readonly #askingBundle = new Map<string, Promise<boolean>>();

  constructor(options: SessionOpenerOptions = {}) {
    this.#options = options;
  }

  get #env(): NodeJS.ProcessEnv {
    return this.#options.env ?? process.env;
  }

  get #platform(): NodeJS.Platform {
    return this.#options.platform ?? process.platform;
  }

  #spec(harness: string): HarnessOpenSession | null {
    return this.#options.openSessionOf ? this.#options.openSessionOf(harness) : openSessionOf(harness, this.#options.log);
  }

  #enabled(): { ok: false } | { ok: true; program: string | null } {
    const setting = appLinksSetting(this.#env);
    if (setting.off) return { ok: false };
    if (!setting.program && !this.#options.handled && !this.#options.hasBundle && !hasScreen(this.#platform, this.#env)) return { ok: false };
    return { ok: true, program: setting.program };
  }

  #schemeCached(scheme: string): boolean | null {
    const enabled = this.#enabled();
    if (!enabled.ok) return false;
    if (!this.#options.handled && enabled.program) return true;
    const now = this.#options.now ?? Date.now;
    const kept = this.#schemes.get(scheme);
    return kept && now() - kept.at < LINK_STARTERS_TTL_MS ? kept.ok : null;
  }

  #checkScheme(scheme: string): Promise<boolean> {
    const cached = this.#schemeCached(scheme);
    if (cached !== null) return Promise.resolve(cached);
    const existing = this.#askingScheme.get(scheme);
    if (existing) return existing;
    const now = this.#options.now ?? Date.now;
    const promise = (this.#options.handled ?? systemHandled)([scheme])
      .then((found) => found.has(scheme))
      .catch((error: unknown) => {
        this.#options.log?.(`open session: could not check scheme ${scheme}: ${String(error)}`);
        return false;
      })
      .then((ok) => {
        this.#schemes.set(scheme, { at: now(), ok });
        this.#askingScheme.delete(scheme);
        return ok;
      });
    this.#askingScheme.set(scheme, promise);
    return promise;
  }

  #bundleCached(bundleId: string): boolean | null {
    const enabled = this.#enabled();
    if (!enabled.ok) return false;
    if (this.#platform !== 'darwin' && !enabled.program && !this.#options.hasBundle) return false;
    if (!this.#options.hasBundle && enabled.program) return true;
    const now = this.#options.now ?? Date.now;
    const kept = this.#bundles.get(bundleId);
    return kept && now() - kept.at < LINK_STARTERS_TTL_MS ? kept.ok : null;
  }

  #checkBundle(bundleId: string): Promise<boolean> {
    const cached = this.#bundleCached(bundleId);
    if (cached !== null) return Promise.resolve(cached);
    const existing = this.#askingBundle.get(bundleId);
    if (existing) return existing;
    const now = this.#options.now ?? Date.now;
    const promise = (this.#options.hasBundle ?? systemHasBundle)([bundleId])
      .then((found) => found.has(bundleId))
      .catch((error: unknown) => {
        this.#options.log?.(`open session: could not check app ${bundleId}: ${String(error)}`);
        return false;
      })
      .then((ok) => {
        this.#bundles.set(bundleId, { at: now(), ok });
        this.#askingBundle.delete(bundleId);
        return ok;
      });
    this.#askingBundle.set(bundleId, promise);
    return promise;
  }

  /** Synchronous check against already-cached scheme/app availability; returns `null` when unknown or unavailable. */
  peek(owner: SessionRef | null | undefined): 'session' | 'app' | null {
    if (!owner) return null;
    const spec = this.#spec(owner.harness);
    if (!spec) return null;
    if (spec.url && nudgeableSession(owner.session)) {
      const scheme = openSessionScheme(spec.url);
      if (scheme && this.#schemeCached(scheme) === true) return 'session';
    }
    const bundle = spec.app?.darwinBundleId;
    if (bundle && this.#bundleCached(bundle) === true) return 'app';
    return null;
  }

  /**
   * Checks availability for `owner` (warming the cache if cold), waiting at most `waitMs`.
   * Returns `'session'` for a per-session deep link, `'app'` for app activation, or `null`.
   */
  async warm(owner: SessionRef | null | undefined, waitMs = LINK_STARTERS_WAIT_MS): Promise<'session' | 'app' | null> {
    if (!owner) return null;
    const spec = this.#spec(owner.harness);
    if (!spec) return null;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((done) => {
      timer = setTimeout(() => done(null), waitMs);
    });
    const resolve = async (): Promise<'session' | 'app' | null> => {
      if (spec.url && nudgeableSession(owner.session)) {
        const scheme = openSessionScheme(spec.url);
        if (scheme && (await this.#checkScheme(scheme))) return 'session';
      }
      const bundle = spec.app?.darwinBundleId;
      if (bundle && (await this.#checkBundle(bundle))) return 'app';
      return null;
    };
    return Promise.race([resolve(), late]).finally(() => clearTimeout(timer));
  }

  /** Opens `owner`'s session (or activates its app) on this computer. */
  async open(owner: SessionRef): Promise<{ opened: true; mode: 'session' | 'app' } | { opened: false; reason: string }> {
    const enabled = this.#enabled();
    if (!enabled.ok) return { opened: false, reason: 'opening apps is turned off here' };
    const spec = this.#spec(owner.harness);
    if (!spec) return { opened: false, reason: 'this app does not support opening sessions from here' };
    if (spec.url && nudgeableSession(owner.session)) {
      const scheme = openSessionScheme(spec.url);
      if (scheme && (await this.#checkScheme(scheme))) {
        const url = sessionLinkUrl(spec.url, owner.session);
        const ok = await (this.#options.openLink ? this.#options.openLink(url) : systemOpenLink(url, enabled.program));
        return ok ? { opened: true, mode: 'session' } : { opened: false, reason: 'the app did not open the session link' };
      }
    }
    const bundle = spec.app?.darwinBundleId;
    if (bundle && (await this.#checkBundle(bundle))) {
      const ok = await (this.#options.openApp ? this.#options.openApp(bundle) : systemOpenApp(bundle, enabled.program));
      return ok ? { opened: true, mode: 'app' } : { opened: false, reason: 'the app could not be opened' };
    }
    return { opened: false, reason: 'the app is not installed on this computer' };
  }
}
