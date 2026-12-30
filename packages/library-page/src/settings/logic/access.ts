/**
 * Settings → Access, as logic: the "Always allow" state, the per-type allowances, which source the
 * switch records when it is turned on, and the limits form. No DOM, no store, so it runs under `node --test`.
 */

import {
  MEDIA_KINDS,
  type GrantsFile,
  type GrantsRevokeRequest,
  type MediaKind,
  type MediaListResponse,
  type MediaSetRequest,
  type ModelsListResponse,
  type ModelsSetRequest,
  type ProviderRef,
} from '@openartifactsai/protocol';
import type { SettingsKey } from '../words.ts';

/** "Always allow": on with its source, or off. */
export type AlwaysAllow = { on: true; provider: ProviderRef } | { on: false };

/** The state of "Always allow" in `grants.json`. */
export function alwaysAllowOf(grants: GrantsFile | null | undefined): AlwaysAllow {
  const provider = grants?.all?.sample?.provider;
  return typeof provider === 'string' && provider ? { on: true, provider } : { on: false };
}

/** One type allowed as a whole. */
export interface TypeAllowance {
  typeId: string;
  /** The type's name, or its id when it is not installed here. */
  title: string;
  provider: ProviderRef;
}

/** The types allowed as a whole, by name. */
export function typeAllowancesOf(grants: GrantsFile | null | undefined, titles: ReadonlyMap<string, string>): TypeAllowance[] {
  return Object.entries(grants?.types ?? {})
    .filter(([, entry]) => typeof entry?.sample?.provider === 'string')
    .map(([typeId, entry]) => ({ typeId, title: titles.get(typeId) || typeId, provider: entry.sample!.provider }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** The source "Always allow" records when it is turned on: the default, else the first key source, else an available Harness. */
export function alwaysSourceOf(models: Pick<ModelsListResponse, 'default' | 'providers' | 'harnesses'> | null | undefined): ProviderRef | null {
  if (!models) return null;
  if (models.default && models.providers.some((p) => p.name === models.default)) return models.default;
  // Never a source that may be allowed for one artifact only (a read-only command line): "every page" is not its tier.
  return models.providers[0]?.name ?? (models.harnesses ?? []).find((h) => h.available && !h.artifactOnly)?.provider ?? null;
}

/** The switch turned on (recording a source) or off. */
export function alwaysAllowRequest(on: boolean, provider: ProviderRef | null): GrantsRevokeRequest | null {
  if (!on) return { scope: 'all' };
  return provider ? { scope: 'all', provider } : null;
}

/** The limits as typed. */
export interface LimitsDraft {
  perArtifactPerHour: string;
  perSourcePerDay: string;
  maxOutputTokens: string;
}

/** A limit as typed: a whole number, `least` or more; null when it is not. */
function limitOf(text: string, least: number): number | null {
  const n = Number(text.trim());
  return text.trim() !== '' && Number.isInteger(n) && n >= least ? n : null;
}

/** `models.set`'s body for the limits, or which field is wrong. */
export function limitsRequestOf(draft: LimitsDraft): { request: ModelsSetRequest } | { problem: keyof LimitsDraft } {
  const perArtifactPerHour = limitOf(draft.perArtifactPerHour, 0);
  if (perArtifactPerHour === null) return { problem: 'perArtifactPerHour' };
  const perSourcePerDay = limitOf(draft.perSourcePerDay, 0);
  if (perSourcePerDay === null) return { problem: 'perSourcePerDay' };
  const maxOutputTokens = limitOf(draft.maxOutputTokens, 1);
  if (maxOutputTokens === null) return { problem: 'maxOutputTokens' };
  return { request: { limits: { perArtifactPerHour, maxOutputTokens, perSourcePerDay } } };
}

/** A source's calls today against its daily limit (`0`: none), as `models.list` and `media.list` say them. */
export interface DayCount {
  name: string;
  /** What the lists call it. */
  label: string;
  calls: number;
  limit: number;
}

/** From how much of the limit on the count warns. */
const NEAR = 0.8;

/** A source's day in words, and how it stands: `near` from 80% of the limit, `spent` once nothing is left. */
export function dayCountWords(day: DayCount): { state: 'ok' | 'near' | 'spent'; key: SettingsKey; params: Record<string, string> } {
  const params = { source: day.label, calls: String(day.calls), limit: String(day.limit) };
  if (day.limit <= 0) return { state: 'ok', key: 'limitTodayNoLimit', params };
  if (day.calls >= day.limit) return { state: 'spent', key: 'limitTodaySpent', params };
  return day.calls >= day.limit * NEAR ? { state: 'near', key: 'limitTodayNear', params } : { state: 'ok', key: 'limitToday', params };
}

/** The day of every model source with a key of the person's. */
export const modelDayCounts = (models: Pick<ModelsListResponse, 'providers'>): DayCount[] =>
  models.providers.flatMap((p) => (p.day ? [{ name: p.name, label: p.label || p.name, ...p.day }] : []));

/** The limits of one kind of media: calls per artifact per hour, and per source with a key per day when one makes it. */
export interface MediaLimitRow {
  kind: MediaKind;
  hour: number;
  day: number;
  days: DayCount[];
}

/** The kinds a source of the person's makes (an agent app's own are not theirs to limit here), in {@link MEDIA_KINDS}' order. */
export function mediaLimitRows(media: Pick<MediaListResponse, 'sources' | 'limits' | 'dailyLimits'>): MediaLimitRow[] {
  return MEDIA_KINDS.flatMap((kind) => {
    const sources = media.sources.filter((s) => !s.harness && s.kinds.includes(kind));
    if (!sources.length) return [];
    const days = sources.flatMap((s) => (s.day?.[kind] ? [{ name: s.name, label: s.label || s.name, ...s.day[kind] }] : []));
    return [{ kind, hour: media.limits[kind], day: media.dailyLimits[kind], days }];
  });
}

/** The media limits as typed, of the kinds shown. */
export type MediaLimitsDraft = Partial<Record<MediaKind, { hour: string; day: string }>>;

/** {@link MediaLimitsDraft} of what is saved. */
export const mediaLimitsDraftOf = (rows: readonly MediaLimitRow[]): MediaLimitsDraft =>
  Object.fromEntries(rows.map((row) => [row.kind, { hour: String(row.hour), day: String(row.day) }]));

/** `media.set`'s body for the limits that changed (null: none did), or which one is wrong. */
export function mediaLimitsRequestOf(draft: MediaLimitsDraft, rows: readonly MediaLimitRow[]): { request: MediaSetRequest | null } | { problem: { kind: MediaKind; field: 'hour' | 'day' } } {
  const limits: Partial<Record<MediaKind, number>> = {};
  const dailyLimits: Partial<Record<MediaKind, number>> = {};
  for (const row of rows) {
    const typed = draft[row.kind];
    if (!typed) continue;
    const hour = limitOf(typed.hour, 0);
    if (hour === null) return { problem: { kind: row.kind, field: 'hour' } };
    const day = limitOf(typed.day, 0);
    if (day === null) return { problem: { kind: row.kind, field: 'day' } };
    if (hour !== row.hour) limits[row.kind] = hour;
    if (day !== row.day) dailyLimits[row.kind] = day;
  }
  const request: MediaSetRequest = { ...(Object.keys(limits).length ? { limits } : {}), ...(Object.keys(dailyLimits).length ? { dailyLimits } : {}) };
  return { request: Object.keys(request).length ? request : null };
}
