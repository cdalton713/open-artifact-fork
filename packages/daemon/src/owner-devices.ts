/**
 * The browsers signed in to the owner's library over HTTPS (`owner-access.ts`). A sign-in is a random ticket in the
 * browser's cookie. The daemon keeps only its SHA-256, so nothing it stores or logs signs anyone in.
 *
 * - A sign-in for a visit lasts twelve hours at most, in memory: the daemon stopping ends it.
 * - One the person chose to keep ("Stay signed in on this device") lasts until 30 days pass without use, as a site's
 *   does. It is in `owner-devices.json` too, so it goes on after a restart. A use is written, and the browser's cookie
 *   sent again, at most once an hour.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { Duplex } from 'node:stream';
import type { RemoteDevice } from '@openartifactsai/protocol';
import { files, writeJson } from './paths.ts';

/** How long a sign-in for a visit lasts. */
const VISIT_MS = 12 * 60 * 60_000;
/** How long one that is kept lasts without use. */
const KEPT_MS = 30 * 24 * 60 * 60_000;
/** A use of one that is kept is written, and its cookie sent again, at most this often. */
const TOUCH_MS = 60 * 60_000;

/** One browser's sign-in. */
export interface SignIn {
  readonly id: string;
  /** The SHA-256 of its ticket. */
  readonly hash: string;
  readonly browser?: string;
  readonly system?: string;
  readonly kept: boolean;
  readonly since: number;
  used: number;
  /** The last use on disk (0: none yet). */
  written: number;
  /** When its browser was last given the cookie; 0 after a restart, which only sends it once more. */
  cookieAt: number;
  readonly sockets: Set<Duplex>;
  timer?: NodeJS.Timeout;
}

/** What `owner-devices.json` holds of a sign-in that is kept. */
interface Saved {
  id: string;
  hash: string;
  browser?: string;
  system?: string;
  since: string;
  used: string;
}

const hashOf = (ticket: string): string => createHash('sha256').update(ticket).digest('hex');

/** The first name whose pattern `text` has. */
const named = (text: string, names: ReadonlyArray<readonly [RegExp, string]>): string | undefined => names.find(([pattern]) => pattern.test(text))?.[1];

// In this order: the others also say they are Chrome or Safari, and a phone's system also says Mac or Linux.
const BROWSERS = [
  [/\b(?:Edg|EdgA|EdgiOS)\//, 'Edge'], [/\b(?:OPR|OPiOS|OPT)\//, 'Opera'], [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'], [/\b(?:Chrome|CriOS|Chromium)\//, 'Chrome'], [/\bSafari\//, 'Safari'],
] as const;
const SYSTEMS = [
  [/\biPhone\b/, 'iPhone'], [/\biPad\b/, 'iPad'], [/\bAndroid\b/, 'Android'], [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows\b/, 'Windows'], [/\bMac OS X\b|\bMacintosh\b/, 'Mac'], [/\bLinux\b/, 'Linux'],
] as const;

/** The browser and the system a `User-Agent` names, of those known here: its own words go nowhere else. */
export function deviceOf(userAgent: string | undefined): Pick<RemoteDevice, 'browser' | 'system'> {
  const text = userAgent ?? '';
  const browser = named(text, BROWSERS);
  const system = named(text, SYSTEMS);
  return { ...(browser ? { browser } : {}), ...(system ? { system } : {}) };
}

/** The saved sign-ins, without any that is not whole. A damaged file keeps none: those browsers sign in again. */
function readSaved(log: (line: string) => void): SignIn[] {
  const file = files.ownerDevices();
  if (!existsSync(file)) return [];
  let list: unknown;
  try {
    list = (JSON.parse(readFileSync(file, 'utf8')) as { devices?: unknown } | null)?.devices;
  } catch {
    // Said below.
  }
  if (!Array.isArray(list)) {
    log(`owner access: cannot read ${file}: the browsers that stayed signed in have to sign in again`);
    return [];
  }
  const now = Date.now();
  return (list as Array<Partial<Saved> | null>).flatMap((saved) => {
    const since = Date.parse(saved?.since ?? '');
    const used = Date.parse(saved?.used ?? '');
    if (!saved || typeof saved.id !== 'string' || !/^[\da-f]{64}$/.test(saved.hash ?? '') || !Number.isFinite(since) || !Number.isFinite(used)) return [];
    const { id, hash, browser, system } = saved as Saved;
    // A clock set back since then does not make the 30 days longer.
    const last = Math.min(used, now);
    return [{ id, hash, ...(browser ? { browser } : {}), ...(system ? { system } : {}), kept: true, since, used: last, written: last, cookieAt: 0, sockets: new Set<Duplex>() }];
  });
}

/** Every browser that is signed in. */
export class OwnerDevices {
  private readonly all = new Map<string, SignIn>();
  private readonly log: (line: string) => void;
  private readonly changed: () => void;

  /** `changed`: a browser signed in or was signed out. */
  constructor(log: (line: string) => void, changed: () => void) {
    this.log = log;
    this.changed = changed;
    for (const one of readSaved(log)) {
      this.all.set(one.hash, one);
      this.watch(one);
    }
  }

  private endsAt(one: SignIn): number {
    return one.kept ? one.used + KEPT_MS : one.since + VISIT_MS;
  }

  /** Ends a sign-in, and what its browser has open, when its time is up. */
  private watch(one: SignIn): void {
    const left = this.endsAt(one) - Date.now();
    if (left <= 0) {
      this.all.delete(one.hash);
      this.drop(one);
      if (one.kept) this.tryWrite();
      return;
    }
    // A timer holds 24.8 days at most, and a use moves the end: look again in between.
    one.timer = setTimeout(() => this.watch(one), Math.min(left, VISIT_MS));
    one.timer.unref();
  }

  private write(): void {
    const kept = [...this.all.values()].filter((one) => one.kept);
    if (!kept.length && !existsSync(files.ownerDevices())) return;
    const devices: Saved[] = kept.map(({ id, hash, browser, system, since, used }) => ({ id, hash, browser, system, since: new Date(since).toISOString(), used: new Date(used).toISOString() }));
    writeJson(files.ownerDevices(), { v: 1, devices }, 0o600);
    for (const one of kept) one.written = one.used;
  }

  /** {@link write} where nothing hangs on it: a use not written is tried again at the next one, an end shows by its time. */
  private tryWrite(): void {
    try {
      this.write();
    } catch (error) {
      this.log(`owner access: cannot write ${files.ownerDevices()}: ${(error as Error).message}`);
    }
  }

  private drop(one: SignIn, spare?: Duplex): void {
    clearTimeout(one.timer);
    for (const socket of one.sockets) if (socket !== spare) socket.destroy();
    this.changed();
  }

  /** Signs a browser in: the ticket for its cookie. `keep`: until 30 days without use, over restarts. */
  add(userAgent: string | undefined, keep: boolean): { ticket: string; one: SignIn } {
    const ticket = randomBytes(24).toString('base64url');
    const now = Date.now();
    const one: SignIn = { id: randomBytes(4).toString('hex'), hash: hashOf(ticket), ...deviceOf(userAgent), kept: keep, since: now, used: now, written: 0, cookieAt: now, sockets: new Set() };
    this.all.set(one.hash, one);
    try {
      if (keep) this.write();
    } catch (error) {
      this.all.delete(one.hash);
      throw error;
    }
    this.watch(one);
    this.changed();
    return { ticket, one };
  }

  /** The sign-in of a ticket, now used; `undefined` when it is none, or it ended. */
  use(ticket: string): SignIn | undefined {
    const one = ticket ? this.all.get(hashOf(ticket)) : undefined;
    const now = Date.now();
    if (!one || this.endsAt(one) <= now) return undefined;
    one.used = now;
    if (one.kept && now - one.written >= TOUCH_MS) this.tryWrite();
    return one;
  }

  /** The `Max-Age` (seconds) to send a browser its cookie again with, or `null` while the one it has will do. */
  renew(one: SignIn): number | null {
    if (!one.kept || one.used - one.cookieAt < TOUCH_MS) return null;
    one.cookieAt = one.used;
    return this.maxAge(one);
  }

  maxAge(one: SignIn): number {
    return (one.kept ? KEPT_MS : VISIT_MS) / 1000;
  }

  /**
   * Signs a browser out and closes what it has open, but for `spare` (the connection that asked). When that cannot be
   * written it throws and the browser stays signed in: a restart would bring it back.
   */
  end(one: SignIn, spare?: Duplex): void {
    if (!this.all.delete(one.hash)) return;
    try {
      if (one.kept) this.write();
    } catch (error) {
      this.all.set(one.hash, one);
      throw error;
    }
    this.drop(one, spare);
  }

  find(id: string): SignIn | undefined {
    return [...this.all.values()].find((one) => one.id === id);
  }

  /** The last used first. */
  list(): RemoteDevice[] {
    const now = Date.now();
    return [...this.all.values()]
      .filter((one) => this.endsAt(one) > now)
      // One with something open is in use now, whenever it last asked.
      .map((one) => ({ one, used: one.sockets.size ? now : one.used }))
      .sort((a, b) => b.used - a.used || b.one.since - a.one.since)
      .map(({ one: { id, browser, system, kept, since }, used }) => ({
        id, ...(browser ? { browser } : {}), ...(system ? { system } : {}), remembered: kept, signedInAt: new Date(since).toISOString(), lastUsedAt: new Date(used).toISOString(),
      }));
  }

  /** The daemon stops, or remote access was turned off: closes everything. The file stays as it is. */
  close(): void {
    for (const one of this.all.values()) clearTimeout(one.timer);
    this.all.clear();
  }
}
