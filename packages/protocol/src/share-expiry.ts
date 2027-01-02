/**
 * When a snapshot's link ends by itself (`docs/spec/share-service.md`): how long the person gives it, as the command
 * line and the Share panel read it. What goes to the service is a length of time in seconds (`expires_in`), so a wrong
 * clock on this computer moves nothing; what comes back is the time the service set (`expires_at`).
 */

const HOUR = 3600;
const DAY = 24 * HOUR;

/** The shortest time a link can be given: one hour. */
export const SHARE_EXPIRY_MIN = HOUR;

/** The longest, on a site that names no limit of its own (`SyncExpiryCaps.max`): 3650 days. */
export const SHARE_EXPIRY_MAX = 3650 * DAY;

/** The choices the Share panel lists: 1 hour, 1 day, 7 days, 30 days. Any other whole number of hours or days is typed. */
export const SHARE_EXPIRY_PRESETS: readonly number[] = [HOUR, DAY, 7 * DAY, 30 * DAY];

/** What a length of time is counted in. */
export type ShareExpiryUnit = 'hours' | 'days';

/** `amount` hours or days in seconds, or `null` when it is not a whole number of at least one. */
export function shareExpirySeconds(amount: number, unit: ShareExpiryUnit): number | null {
  if (!Number.isSafeInteger(amount) || amount < 1) return null;
  const seconds = amount * (unit === 'days' ? DAY : HOUR);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

/** Seconds as whole days when they are, else as hours (rounded up). */
export function shareExpiryAmount(seconds: number): { amount: number; unit: ShareExpiryUnit } {
  return seconds % DAY === 0 ? { amount: seconds / DAY, unit: 'days' } : { amount: Math.ceil(seconds / HOUR), unit: 'hours' };
}

/**
 * What the person typed for `--expires`: `12h`, `7d` (seconds) or `never` (`null`). `undefined`: none of these. The
 * limits are {@link shareExpiryFits}'s to check.
 */
export function parseShareExpiry(text: string): number | null | undefined {
  const value = text.trim().toLowerCase();
  if (value === 'never') return null;
  const match = /^(\d{1,9})\s*(h|d)$/.exec(value);
  if (!match) return undefined;
  return shareExpirySeconds(Number(match[1]), match[2] === 'd' ? 'days' : 'hours') ?? undefined;
}

/** `max`: the site's (`SyncExpiryCaps.max`). */
export function shareExpiryFits(seconds: number, max: number = SHARE_EXPIRY_MAX): boolean {
  return Number.isSafeInteger(seconds) && seconds >= SHARE_EXPIRY_MIN && seconds <= max;
}

/** `7 days`, `1 hour`: for a sentence in English (the command line, an error). */
export function shareExpiryWords(seconds: number): string {
  const { amount, unit } = shareExpiryAmount(seconds);
  return `${amount} ${amount === 1 ? unit.slice(0, -1) : unit}`;
}

/** Whether a link's time is over by this computer's clock. The service's word counts: it is asked again then. */
export function shareLapsed(expiresAt: string | null | undefined, now: number = Date.now()): boolean {
  const at = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  return Number.isFinite(at) && at <= now;
}
