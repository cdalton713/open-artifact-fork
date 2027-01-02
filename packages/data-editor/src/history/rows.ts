/** The rules of the version list: its order, titles, author names, names people give, and moving between rows. Pure. */

import { uiFormat } from '../i18n/locale.ts';
import type { UnknownRecord } from '@openartifactsai/data-core';
import {
  AGENT_VERSION_LABEL,
  IS_NOW_MESSAGE,
  SOMEONE_LABEL,
  describeDataVersion,
  formatShortDateTime,
  formatVersionDate,
  formatVersionDay,
  formatVersionTime,
  isDashboardPath,
  versionDiffSides,
  type DescribedVersion,
} from './describe.ts';

export type ListRow<V, D> = { kind: 'version'; version: V } | { kind: 'discarded'; draft: D };

/** Versions (newest first) with each discarded draft (newest first) before the first version older than it. */
export function orderRows<V extends { at: string }, D extends { at: number }>(versions: readonly V[], discarded: readonly D[]): ListRow<V, D>[] {
  const left = [...discarded];
  const rows: ListRow<V, D>[] = [];
  for (const version of versions) {
    const at = Date.parse(version.at);
    while (left[0] !== undefined && left[0].at >= at) rows.push({ kind: 'discarded', draft: left.shift()! });
    rows.push({ kind: 'version', version });
  }
  return [...rows, ...left.map((draft): ListRow<V, D> => ({ kind: 'discarded', draft }))];
}

export interface RowTitle {
  text: string;
  /** The title is the time itself, so the line under it leaves the time out. */
  kind: 'name' | 'restored' | 'time';
}

/** A version row's title: its name, else what it restored, else when it was made. */
export function rowTitle(version: DescribedVersion & { name?: string }, options: { restoredAt?: number; now: number }): RowTitle {
  if (version.name) return { text: version.name, kind: 'name' };
  if (version.restoredFrom !== undefined && options.restoredAt !== undefined)
    return { text: describeDataVersion(version, options), kind: 'restored' };
  return { text: formatVersionDay(Date.parse(version.at), options.now), kind: 'time' };
}

/** The time written after the authors: the clock alone today, else with the date. */
export function rowTime(at: number, now: number): string {
  return formatVersionDate(at, now) === formatVersionDate(now, now) ? formatVersionTime(at) : formatShortDateTime(at, now);
}

/** "Agent", "{a}", "{a} + Agent", "{a}, {b}", "{a}, {b}, {n} more"; "Someone" for no one known. */
export function authorNames(people: readonly string[], agent: boolean): string {
  const [first, second] = people.map((name) => name || SOMEONE_LABEL);
  if (first === undefined) return agent ? AGENT_VERSION_LABEL : SOMEONE_LABEL;
  let named = first;
  if (second !== undefined) named = people.length > 2 ? uiFormat`${first}, ${second}, ${people.length - 2} more` : `${first}, ${second}`;
  return agent ? `${named} + ${AGENT_VERSION_LABEL}` : named;
}

/** Why a version has no Restore although the viewer may restore: it already is what the artifact holds. */
export function rowTooltip(description: string, isNow: boolean): string {
  return isNow ? IS_NOW_MESSAGE : description;
}

export const NAME_MAX_LENGTH = 80;

/** The longest a name field lets `current` grow. */
export function nameMaxLength(current: string | undefined): number {
  return Math.max(NAME_MAX_LENGTH, current?.length ?? 0);
}

/** The name to save from what the field holds (`""` removes it), or null when nothing changes. */
export function nameToSave(typed: string, current: string | undefined): string | null {
  const held = current ?? '';
  if (typed === held) return null;
  const next = typed.trim();
  return next === held ? null : next;
}

/** The row ↑ or ↓ moves to from row `index` of `count`; null at an end or for another key. */
export function stepRow(index: number, count: number, key: string): number | null {
  const step = key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0;
  const next = index + step;
  return step === 0 || index < 0 || next < 0 || next >= count ? null : next;
}

function dashboardPaths(documents: ReadonlyMap<string, UnknownRecord>): string[] {
  return [...documents.keys()].filter(isDashboardPath);
}

/** Whether two sets of dashboard documents differ by nothing but their edit stamps. */
export function sameDashboard(left: ReadonlyMap<string, UnknownRecord>, right: ReadonlyMap<string, UnknownRecord>): boolean {
  const paths = dashboardPaths(left);
  if (paths.length !== dashboardPaths(right).length) return false;
  return paths.every((path) => {
    const other = right.get(path);
    if (other === undefined) return false;
    const [was, now] = versionDiffSides(path, JSON.stringify(left.get(path)), JSON.stringify(other));
    return was === now;
  });
}
