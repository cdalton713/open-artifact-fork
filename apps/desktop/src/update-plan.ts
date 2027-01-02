/**
 * What an update is made of. To the person there is one update: one version, one button, one restart. Underneath, three
 * things change at their own pace, and only what changed is downloaded:
 *
 * - `runtime`: the service and the built-in types (npm), usually a small delta;
 * - `code`: this app's own code, a signed pack of about 1 MB;
 * - `full`: the whole app (Electron, the boot code and a runtime), for what a code pack cannot change.
 *
 * {@link planUpdate} decides which, from what is installed and what was found. It downloads nothing and keeps nothing.
 */
import { compareRuntimeVersions as compareVersions } from '@openartifactsai/protocol';
import type { DesktopManifest } from './desktop-manifest.ts';

export type UpdatePart = 'runtime' | 'code' | 'full';

export interface Installed {
  /** The version of the app's code that runs (a code pack's, else the app's own). */
  code: string;
  /** The app around it (`DesktopManifest.shell`); null in a build that takes no code pack. */
  shell: string | null;
  /** The newest runtime on this computer that may start; null while it is not known. */
  runtime: string | null;
  /** Code packs that did not start here: their version comes as the whole app. */
  badCode: readonly string[];
}

/** What the runtime's own check says (`runtime.status`). */
export interface RuntimeOffer {
  /** Whether the runtime may be updated here: not when updates are off or set to `bundled`. */
  allowed: boolean;
  /** The person holds the runtime at a version: what is available is within that, and the one an app needs may never be. */
  pinned?: boolean;
  available: { version: string; size: number | null; important: boolean; minDesktop: string | null } | null;
}

export interface UpdatePlan {
  /** What to download, in the order it is put in place. */
  parts: UpdatePart[];
  /** The one version the person is shown: the newest of the parts'. */
  version: string;
  /** The bytes to download; null when a part's size is not known. */
  size: number | null;
  /** Told at once rather than with the next daily notice. */
  important: boolean;
  /** What finishes it: the app starts again, or only the service behind it does. */
  restart: 'app' | 'service';
}

export interface PlanResult {
  /** null: nothing to offer. */
  plan: UpdatePlan | null;
  /**
   * A newer app whose code needs a runtime the registry does not list yet (npm and its mirrors are behind GitHub for a
   * while after a release): it waits for the next check instead of falling back to the whole app.
   */
  waiting: string | null;
}

export interface PlanOptions {
  /** The app waited long enough for that runtime (`waiting`): take the whole app, which carries one. */
  waited?: boolean;
}

const atLeast = (a: string | null, b: string) => a !== null && compareVersions(a, b) >= 0;
const newest = (...versions: (string | null)[]) => versions.reduce<string | null>((a, b) => (a && (!b || compareVersions(a, b) >= 0) ? a : b), null);

export function planUpdate(installed: Installed, desktop: DesktopManifest | null, runtime: RuntimeOffer, { waited = false }: PlanOptions = {}): PlanResult {
  const offered = runtime.allowed ? runtime.available : null;
  const app = desktop && compareVersions(desktop.version, installed.code) > 0 ? desktop : null;
  const important = (since: string | null) => since !== null && compareVersions(installed.code, since) < 0;

  let part: 'code' | 'full' | null = null;
  let waiting: string | null = null;
  if (app) {
    const fits = app.code !== null && installed.shell !== null && app.shell === installed.shell && !installed.badCode.includes(app.version);
    // The runtime the code would find: the one here, or the one this update brings.
    const reached = newest(installed.runtime, offered?.version ?? null);
    if (!fits) part = 'full';
    else if (atLeast(reached, app.minRuntime)) part = 'code';
    else if (runtime.allowed && !runtime.pinned && !waited) waiting = app.version;
    else part = 'full';
  }

  const code = part && app ? app.version : installed.code;
  // The whole app brings its own runtime: another is downloaded only when it is newer still.
  const after = part === 'full' && app ? newest(installed.runtime, app.version) : installed.runtime;
  // One older than the code would be an update to an older version: the registry is behind, and has the code's soon. A
  // runtime the person holds at a version has no other to wait for.
  const older = offered !== null && !runtime.pinned && compareVersions(offered.version, code) < 0;
  const service = offered && !older && !(after && compareVersions(offered.version, after) <= 0) && !(offered.minDesktop && compareVersions(code, offered.minDesktop) < 0) ? offered : null;

  const parts: UpdatePart[] = [...(service ? (['runtime'] as const) : []), ...(part ? [part] : [])];
  if (!parts.length) return { plan: null, waiting };
  const file = part === 'full' ? app!.full.size : part === 'code' ? app!.code!.size : 0;
  return {
    waiting,
    plan: {
      parts,
      version: newest(part ? app!.version : null, service?.version ?? null)!,
      size: service && service.size === null ? null : file + (service?.size ?? 0),
      important: (!!part && important(app!.importantSince)) || !!service?.important,
      restart: part ? 'app' : 'service',
    },
  };
}

/**
 * The version the app says it is, from the code and the runtime that run: the newer one. While an update waits
 * (`offered`: the versions offered or in place) it is the newest that is older than that: with the service moved first,
 * the app is still the version it was, not one it asks to be updated to.
 */
export function shownVersion(running: Pick<Installed, 'code' | 'runtime'>, offered: readonly string[] = []): string {
  const older = [running.code, running.runtime].filter((version) => version && offered.every((one) => compareVersions(version, one) < 0));
  return newest(...older) ?? newest(running.code, running.runtime)!;
}

// ---- when the person is told ----

/** A new update is brought up at most this often. An important one, and one the person asked for, always is. */
export const NOTICE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** When an update was last brought up (ms since 1970; 0: never) and which version it was. */
export interface LastNotice {
  at: number;
  version: string;
}

/**
 * Whether an update is shown now. One already on show stays, also when a newer version takes its place: that is the same
 * notice, not another one. A clock set back does not silence it.
 */
export function shouldNotify(plan: Pick<UpdatePlan, 'version' | 'important'>, last: LastNotice, options: { now: number; asked: boolean; onShow: boolean }): boolean {
  if (options.asked || options.onShow || plan.important) return true;
  if (!last.at || last.at > options.now) return true;
  return plan.version === last.version || options.now - last.at >= NOTICE_INTERVAL_MS;
}
