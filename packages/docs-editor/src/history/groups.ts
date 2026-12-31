/**
 * The history list's rows: a tab's versions (newest first) folded into what the panel shows. The newest version is the
 * current row; a restore stands alone, and so do edits made offline and the version before them; otherwise consecutive
 * versions by the same author on the same day fold into one row that opens to show them.
 */
import { FIRST_REV, MAX_VERSIONS } from '@openartifactsai/docs-core';
import type { DocVersion } from '@openartifactsai/runtime/doc-api';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { askerName, nameOfPerson } from '../app/people.ts';
import { dateLocale } from '../i18n/dates.ts';

export type RowKind = 'current' | 'single' | 'restore' | 'offline' | 'group';

export interface VersionRow {
  kind: RowKind;
  /** Stable while the list changes: `current`, else the (oldest) member's rev. */
  key: string;
  /** Newest first. */
  versions: DocVersion[];
  day: string;
}

/** Who made a version, as a key two versions share when the same author made both. */
export const authorKey = (version: DocVersion): string => (version.by === 'human' ? `person:${version.user ?? ''}` : version.by);

const isRestore = (version: DocVersion) => version.restoredFrom !== undefined;

/** Whether a version is edits made offline, or the last one before them (`after` is the one that came next). */
const isOfflineStop = (version: DocVersion, after: DocVersion | undefined) => !!(version.typedOffline ?? after?.typedOffline);

/** Folds versions (newest first) into rows; `dayOf` names the day a time falls on (a key, e.g. `2026-11-18`). */
export function foldVersions(versions: readonly DocVersion[], dayOf: (at: string) => string): VersionRow[] {
  const rows: VersionRow[] = [];
  versions.forEach((version, index) => {
    const day = dayOf(version.at);
    if (index === 0) {
      rows.push({ kind: 'current', key: 'current', versions: [version], day });
      return;
    }
    if (isRestore(version)) {
      rows.push({ kind: 'restore', key: `r${version.rev}`, versions: [version], day });
      return;
    }
    if (isOfflineStop(version, versions[index - 1])) {
      rows.push({ kind: 'offline', key: `r${version.rev}`, versions: [version], day });
      return;
    }
    const last = rows[rows.length - 1];
    if (last && (last.kind === 'single' || last.kind === 'group') && last.day === day && authorKey(last.versions[0]!) === authorKey(version)) {
      last.versions.push(version);
      last.kind = 'group';
      last.key = `g${version.rev}`;
      return;
    }
    rows.push({ kind: 'single', key: `r${version.rev}`, versions: [version], day });
  });
  return rows;
}

/** The version just before `rev` in the list (newest first), the one a version is compared with. */
export function versionBefore(versions: readonly DocVersion[], rev: number): DocVersion | null {
  const index = versions.findIndex(version => version.rev === rev);
  return index >= 0 ? (versions[index + 1] ?? null) : null;
}

/**
 * What a version is compared with: the version just before it, else the tab as first saved, at FIRST_REV, for an oldest
 * version written after the tab's first rev on a tab that was blank (not kept from before the history began, and with
 * no older versions let go); `null` when there is nothing earlier.
 */
export function compareBase(versions: readonly DocVersion[], rev: number): number | null {
  const before = versionBefore(versions, rev);
  if (before) return before.rev;
  const oldest = versions.at(-1);
  return oldest?.rev === rev && rev > FIRST_REV && oldest.by !== 'system' && versions.length < MAX_VERSIONS ? FIRST_REV : null;
}

// ---- words ----------------------------------------------------------------------------------------------------------

export interface Person {
  id: string;
  name: string;
}

/** Who made a version: a person by name, the agent, or auto-save for what the tab held before its history began. */
export function whoOf(version: DocVersion, me: Person | null): string {
  if (version.by === 'agent') return uiText('Agent');
  if (version.by === 'system') return uiText('auto-save');
  if (!version.user) return uiText('Someone');
  if (me && me.id === version.user) return me.name;
  // An id that is an address still says who; an opaque one (a guest's) doesn't.
  return version.name || nameOfPerson(version.user) || (version.user.includes('@') ? version.user : uiText('Someone'));
}

/** Who the agent made a row's versions for, by name; `null` when they are not the agent's, were made for several people, or for the person looking. */
export function madeFor(versions: readonly DocVersion[], me: Person | null): string | null {
  const [first] = versions;
  if (!first || !versions.every(version => version.by === 'agent' && version.user === first.user)) return null;
  return askerName(first.user, first.name || nameOfPerson(first.user), me);
}

export const versionsLabel = (count: number) => (count === 1 ? uiFormat`${count} version` : uiFormat`${count} versions`);

/** The local calendar day of a time, as a key. */
export function dayKey(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('en-CA');
}

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** A day by name: Today, Yesterday, a weekday within the week, else its date (with the year when not this one). */
export function dayLabel(at: string, now: Date = new Date(), locale: string | undefined = dateLocale()): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (days <= 0) return uiText('Today');
  if (days === 1) return uiText('Yesterday');
  if (days < 7) return date.toLocaleDateString(locale, { weekday: 'long' });
  if (date.getFullYear() === now.getFullYear()) return date.toLocaleDateString(locale, { month: 'long', day: 'numeric' });
  return date.toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function timeLabel(at: string, locale: string | undefined = dateLocale()): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
}

/** "Today at 3:04 PM", "Monday at 9:12 AM", "March 5 at 10:00 AM". */
export function whenLabel(at: string, now: Date = new Date(), locale: string | undefined = dateLocale()): string {
  const day = dayLabel(at, now, locale);
  const time = timeLabel(at, locale);
  return day && time ? uiFormat`${day} at ${time}` : time;
}

/** The full date and time, for a tooltip. */
export function fullTime(at: string, locale: string | undefined = dateLocale()): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(locale);
}

/** What a restore row says it brought back: the version's time when it is in the list, else its rev. */
export function restoredLabel(version: DocVersion, versions: readonly DocVersion[], now: Date = new Date(), locale: string | undefined = dateLocale()): string | null {
  if (version.restoredFrom === undefined) return null;
  const source = versions.find(item => item.rev === version.restoredFrom);
  return source ? uiFormat`Restored from ${whenLabel(source.at, now, locale)}` : uiFormat`Restored from rev ${version.restoredFrom}`;
}

/** What the row of edits made offline says, and the row of the version just before them. */
export function offlineLabel(version: DocVersion, versions: readonly DocVersion[], locale: string | undefined = dateLocale()): string | null {
  if (version.typedOffline) {
    const when = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).formatRange(...version.typedOffline);
    return uiFormat`Edited offline ${when}`;
  }
  const after = versions[versions.findIndex(item => item.rev === version.rev) - 1];
  return after?.typedOffline ? uiText('Before offline edits') : null;
}
