/**
 * When a snapshot's link ends by itself, as the Share panel shows and asks it: the lengths of time it lists, a custom
 * one (a whole number of hours or days), and the time each ends at. The lengths and their limits are the protocol's
 * (`share-expiry.ts`); this file only words them.
 */

import { SHARE_EXPIRY_MAX, SHARE_EXPIRY_PRESETS, shareExpiryAmount, shareExpiryFits, shareExpirySeconds, type ShareExpiryUnit } from '@openartifactsai/protocol';
import { locale } from './i18n.ts';
import type { Said } from './publish.ts';

/** A length of time being typed: `amount` is `null` while the field is empty. */
export interface ExpiryDraft {
  amount: number | null;
  unit: ShareExpiryUnit;
}

/** What Custom starts from. */
export const EXPIRY_DRAFT: ExpiryDraft = { amount: 3, unit: 'days' };

/** The lengths of time the menu lists on a site that takes `max` seconds at most. */
export function expiryPresets(max: number = SHARE_EXPIRY_MAX): number[] {
  return SHARE_EXPIRY_PRESETS.filter((seconds) => seconds <= max);
}

/** What was typed, in seconds; `null`: not a length of time the site takes. */
export function draftSeconds(draft: ExpiryDraft, max: number = SHARE_EXPIRY_MAX): number | null {
  const seconds = draft.amount === null ? null : shareExpirySeconds(draft.amount, draft.unit);
  return seconds !== null && shareExpiryFits(seconds, max) ? seconds : null;
}

/** "7 days", "1 hour". */
export function durationWords(seconds: number): Said {
  const { amount, unit } = shareExpiryAmount(seconds);
  if (unit === 'days') return { key: amount === 1 ? 'wsExpiresDay' : 'wsExpiresDays', vars: { count: amount } };
  return { key: amount === 1 ? 'wsExpiresHour' : 'wsExpiresHours', vars: { count: amount } };
}

/** A time as a date with its hour, in the person's language and time zone: "Jan 7, 2027, 9:30 AM". */
export function timeText(at: number | string, lang: string = locale): string {
  const date = new Date(at);
  return Number.isFinite(date.getTime()) ? date.toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

/** When a link given `seconds` now ends. */
export function endsAtText(seconds: number, now: number = Date.now(), lang: string = locale): string {
  return timeText(now + seconds * 1000, lang);
}
