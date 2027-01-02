/**
 * The media rows of the AI models panel: by kind (speech, transcripts, pictures, music, sound effects, video), the source this artifact uses (its
 * own choice, else the default), the sources it may be switched to, whether its page was allowed, and what it made.
 * No DOM, no store, so it runs under `node --test`.
 */

import { MEDIA_KINDS as PROTOCOL_MEDIA_KINDS, type ArtifactUsageSummary, type GrantsListResponse, type MediaArtifactGrants, type MediaArtifactRequest, type MediaKind, type MediaListResponse, type MediaUsageTotals } from '@openartifactsai/protocol';
import type { MessageKey } from '../lib/i18n.ts';

type Say = (key: MessageKey, vars?: Record<string, string | number>) => string;

/** The kinds, in the panel's order: the protocol's own list. */
export const MEDIA_KINDS: readonly MediaKind[] = PROTOCOL_MEDIA_KINDS;

/** The name of each kind in the panel. */
export const MEDIA_KIND_LABELS: Readonly<Record<MediaKind, MessageKey>> = Object.freeze({
  speech: 'usageMediaSpeech',
  transcript: 'usageMediaTranscript',
  image: 'usageMediaImage',
  music: 'usageMediaMusic',
  sfx: 'usageMediaSfx',
  video: 'usageMediaVideo',
});

/** The value of the "Default (…)" choice: the artifact keeps no source of its own. */
export const MEDIA_DEFAULT = '';

/** One choice of a kind's source list. */
export interface MediaSourceOption {
  value: string;
  label: string;
  disabled?: boolean;
}

/** One kind's row. */
export interface MediaKindRow {
  kind: MediaKind;
  /** The artifact's own source (`MEDIA_DEFAULT`: none, the default answers). */
  value: string;
  options: MediaSourceOption[];
  /** The page may use it: the source it was allowed with, or null. */
  allowed: string | null;
  /** The person refused the artifact's media ("Don't allow"): every kind is refused until it is forgotten. */
  denied: boolean;
  /** Made with it today, this month, in all (absent: nothing yet). */
  usage?: { today?: MediaUsageTotals; month?: MediaUsageTotals; total?: MediaUsageTotals };
}

/** This artifact's media entry of `grants.json`, from `grants.list?id=`. */
export function mediaGrantsOf(grants: GrantsListResponse | null | undefined, artifactId: string): MediaArtifactGrants {
  return grants?.grants.artifacts?.[artifactId]?.media ?? {};
}

/** A source's name in lists, by its reference. */
export function mediaSourceLabel(name: string, media: MediaListResponse | null | undefined): string {
  return media?.sources.find((source) => source.name === name)?.label || name;
}

/**
 * A kind's choices: "Default (<its label>)", then each source that makes the kind (an agent app's `harness:<app>`
 * included); one that cannot answer now (no key set, its app gone) is listed but not to be picked, and the artifact's
 * own source stays listed even when it is no longer among them, so the field names it.
 */
export function mediaSourceOptions(kind: MediaKind, media: MediaListResponse | null | undefined, own: string | undefined, say: Say): MediaSourceOption[] {
  const fallback = media?.default[kind];
  const options: MediaSourceOption[] = [
    { value: MEDIA_DEFAULT, label: fallback ? say('usageMediaDefault', { source: mediaSourceLabel(fallback, media) }) : say('usageMediaDefaultNone') },
  ];
  for (const source of media?.sources ?? []) {
    if (!source.kinds.includes(kind)) continue;
    const unavailable = (source.keyEnv && !source.keyEnv.set) || source.available === false;
    options.push({ value: source.name, label: source.label || source.name, ...(unavailable ? { disabled: true } : {}) });
  }
  if (own && !options.some((option) => option.value === own)) options.push({ value: own, label: own, disabled: true });
  return options;
}

/** The panel's media rows: every kind a source makes, or the artifact used, or chose a source for. */
export function mediaRows(
  artifactId: string,
  media: MediaListResponse | null | undefined,
  grants: GrantsListResponse | null | undefined,
  summary: Pick<ArtifactUsageSummary, 'media'> | null | undefined,
  say: Say,
): MediaKindRow[] {
  const entry = mediaGrantsOf(grants, artifactId);
  const rows: MediaKindRow[] = [];
  for (const kind of MEDIA_KINDS) {
    const own = entry.sources?.[kind];
    const made = media?.sources.some((source) => source.kinds.includes(kind)) ?? false;
    const usage = summary?.media
      ? {
          ...(summary.media.today[kind] ? { today: summary.media.today[kind] } : {}),
          ...(summary.media.month[kind] ? { month: summary.media.month[kind] } : {}),
          ...(summary.media.total[kind] ? { total: summary.media.total[kind] } : {}),
        }
      : undefined;
    const used = !!usage && Object.keys(usage).length > 0;
    if (!made && !own && !used && !entry.allow?.[kind]) continue;
    rows.push({
      kind,
      value: own ?? MEDIA_DEFAULT,
      options: mediaSourceOptions(kind, media, own, say),
      allowed: entry.denied ? null : (entry.allow?.[kind]?.source ?? null),
      denied: !!entry.denied,
      ...(used ? { usage } : {}),
    });
  }
  return rows;
}

/** What a kind made, in a few words: calls and the units of the kind (characters, seconds, pictures). */
export function mediaUsageText(kind: MediaKind, totals: MediaUsageTotals | undefined, say: Say, locale?: string): string {
  if (!totals || !totals.calls) return '—';
  const n = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format;
  const calls = say('usageMediaCalls', { count: n(totals.calls) });
  if (kind === 'speech' && totals.chars) return `${calls} · ${say('usageMediaChars', { count: n(totals.chars) })}`;
  if (kind === 'transcript' && totals.seconds) return `${calls} · ${say('usageMediaSeconds', { count: n(totals.seconds) })}`;
  if (kind === 'image' && totals.images) return `${calls} · ${say('usageMediaImages', { count: n(totals.images) })}`;
  if ((kind === 'music' || kind === 'sfx') && totals.seconds) return `${calls} · ${say('usageMediaSeconds', { count: n(totals.seconds) })}`;
  if (kind === 'video' && totals.seconds) return `${calls} · ${say('usageMediaVideoSeconds', { count: n(totals.seconds) })}`;
  return calls;
}

/** `media.artifact`'s body for a change of a kind's source (`MEDIA_DEFAULT`: back to the default). */
export function mediaSourceChangeOf(artifactId: string, kind: MediaKind, value: string): MediaArtifactRequest {
  return { artifactId, kind, source: value === MEDIA_DEFAULT ? null : value };
}

/** `media.artifact`'s body that forgets what the artifact's page was allowed (or refused): it asks again. */
export function mediaForgetOf(artifactId: string, kind?: MediaKind): MediaArtifactRequest {
  return { artifactId, forget: true, ...(kind ? { kind } : {}) };
}
