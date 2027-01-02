/**
 * How model use is said in words, the same in the Shell (its AI mark and AI models panel) and in the settings view: compact numbers, whether token numbers are exact, estimated or not reported, a source's name, which
 * tier of permission applies and what "Stop allowing" takes back, and the usage table with its sorting and export.
 * No DOM, no store, so it runs under `node --test`.
 */

import {
  MEDIA_KINDS,
  parseProviderRef,
  type ArtifactUsageSummary,
  type GrantScope,
  type GrantsRevokeRequest,
  type HarnessSourceView,
  type HarnessWay,
  type MediaKind,
  type MediaUsageTotals,
  type ModelsListResponse,
  type ProviderRef,
  type SampleGrantLookup,
  type SampleUsageRecord,
  type SampleUsageTotals,
} from '@openartifactsai/protocol';
import type { SettingsKey } from '../words.ts';

/**
 * The words of a page, by key, with `{name}` filled. A page's own wider `t` (more keys, numbers too) may be passed as
 * it is; numbers are made strings here first.
 */
export type Say = (key: SettingsKey, vars?: Record<string, string>) => string;

/** Totals with nothing counted. */
export const NO_USAGE: Readonly<SampleUsageTotals> = Object.freeze({ calls: 0, input: 0, output: 0, estimated: 0, unreported: 0 });

/** `12`, `3.4K`, `34K`, `1.2M` (English); `3.4万` (Chinese). Not a finite number: `0`. */
export function compactNumber(n: number, lang: string = 'en'): string {
  const value = Number.isFinite(n) ? Math.max(0, n) : 0;
  return new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: value < 1000 ? 0 : 1 }).format(value);
}

/** `12,345` (grouped as the locale does). */
export function exactNumber(n: number, lang: string = 'en'): string {
  return new Intl.NumberFormat(lang).format(Number.isFinite(n) ? Math.max(0, n) : 0);
}

/**
 * A token total as a table cell: the number; with `~` when some of it was estimated or some calls reported nothing;
 * `—` when no call reported any (only the calls are known) or there were no calls.
 */
export function tokenCell(totals: SampleUsageTotals, field: 'input' | 'output', lang: string): string {
  const accuracy = accuracyOf(totals);
  if (accuracy === 'none' || accuracy === 'unreported') return '—';
  return `${accuracy === 'exact' ? '' : '~'}${exactNumber(totals[field], lang)}`;
}

/**
 * How a period's token numbers were obtained:
 * - `none`: no calls;
 * - `exact`: every call's numbers came from the source;
 * - `estimated`: some were estimated, none missing;
 * - `partial`: some calls reported nothing, so the total counts the others only;
 * - `unreported`: no call reported numbers: only the calls are known.
 */
export type TokenAccuracy = 'none' | 'exact' | 'estimated' | 'partial' | 'unreported';

/** The {@link TokenAccuracy} of totals. */
export function accuracyOf(totals: SampleUsageTotals): TokenAccuracy {
  if (!totals.calls) return 'none';
  if (totals.unreported >= totals.calls) return 'unreported';
  if (totals.unreported > 0) return 'partial';
  if (totals.estimated > 0) return 'estimated';
  return 'exact';
}

/**
 * The tokens of totals as a mark shows them: `34K tokens`, `~34K tokens` when any number is estimated or missing, or
 * `null` when there is nothing true to show (no calls, no numbers at all, or none spent).
 */
export function tokensText(totals: SampleUsageTotals, say: Say, lang: string): string | null {
  const accuracy = accuracyOf(totals);
  const tokens = totals.input + totals.output;
  if (accuracy === 'none' || accuracy === 'unreported' || tokens <= 0) return null;
  const count = compactNumber(tokens, lang);
  return say(accuracy === 'exact' ? 'usageTokens' : 'usageTokensApprox', { count });
}

/**
 * The sentences that say how far totals' numbers can be trusted, for a tooltip or under a table: none when they are
 * all exact. `nameOf` names a source: the note says who did not report only when one source did not
 * ({@link SampleUsageTotals.unreportedBy}); calls of several sources, or totals that do not say, name nobody.
 */
export function accuracyNotes(totals: SampleUsageTotals, say: Say, nameOf?: (ref: ProviderRef) => string): string[] {
  const notes: string[] = [];
  if (totals.estimated > 0) notes.push(say('usageEstimatedNote', { count: String(totals.estimated), calls: String(totals.calls) }));
  if (totals.unreported > 0) {
    const source = unreportedSourceOf(totals, nameOf);
    notes.push(source ? say('usageUnreportedNote', { count: String(totals.unreported), calls: String(totals.calls), source }) : say('usageUnreportedNoteAny', { count: String(totals.unreported), calls: String(totals.calls) }));
  }
  return notes;
}

/** The name of the one source whose calls reported no numbers, or `''` (none, several, or totals that do not say). */
export function unreportedSourceOf(totals: SampleUsageTotals, nameOf?: (ref: ProviderRef) => string): string {
  const by = totals.unreportedBy;
  return by?.length === 1 && nameOf ? nameOf(by[0]!) : '';
}

/** A source's name: the key source's label, the Harness's title, else what the ref says. */
export function sourceLabelOf(ref: ProviderRef | null | undefined, models: Pick<ModelsListResponse, 'providers' | 'harnesses'> | null | undefined): string {
  if (!ref) return '';
  const key = models?.providers.find((p) => p.name === ref);
  if (key) return key.label || key.name;
  const harness = (models?.harnesses ?? []).find((h) => h.provider === ref);
  if (harness) return harness.title;
  const parsed = parseProviderRef(ref);
  return parsed?.kind === 'harness' ? parsed.harness : ref;
}

/** The agent app a ref names, as `models.list` shows it now, or `undefined` (a key source, or an app not listed). */
export function harnessOf(ref: ProviderRef | null | undefined, models: Pick<ModelsListResponse, 'harnesses'> | null | undefined): HarnessSourceView | undefined {
  if (!ref) return undefined;
  return (models?.harnesses ?? []).find((h) => h.provider === ref);
}

/** How an agent app answers, in a few words: through the app (its adapter), through it over MCP, or its command line. */
export function viaWords(way: HarnessWay | undefined, say: Say): string {
  return say(way === 'cli' ? 'sourceViaCli' : way === 'mcp' ? 'sourceViaAppMcp' : 'sourceViaApp');
}

/** The tooltip sentence of the AI mark for an agent app, by how it answers. */
export function viaSentence(way: HarnessWay | undefined, app: string, say: Say): string {
  return say(way === 'cli' ? 'usageBadgeViaCli' : way === 'mcp' ? 'usageBadgeViaAppMcp' : 'usageBadgeViaApp', { app });
}

/**
 * What is said beside an agent app's name wherever it is listed: how it answers (through the app, over MCP, or its
 * command line), its note, and why it cannot answer now. Empty for a key source.
 */
export function harnessDetailOf(harness: HarnessSourceView | undefined, say: Say): string[] {
  if (!harness) return [];
  return [viaWords(harness.way, say), harnessNoteOf(harness, say), harness.available ? '' : harness.reason || say('grantUnavailable')].filter(Boolean);
}

/** A Harness's note in the Shell's words: by its code (`noteCode`) when it has one, else the daemon's English. */
export function harnessNoteOf(harness: Pick<HarnessSourceView, 'title' | 'note' | 'noteCode'>, say: Say): string {
  if (harness.noteCode === 'plan') return say('grantNotePlan', { app: harness.title });
  if (harness.noteCode === 'cli-read-only') return say('grantNoteCliReadOnly', { app: harness.title });
  return harness.note ?? '';
}

/** A Harness source answers on the person's own plan of that app: what is left of it is not known here. */
export function isSubscription(ref: ProviderRef | null | undefined): boolean {
  return !!ref && parseProviderRef(ref)?.kind === 'harness';
}

/** A duration as the recent calls show it: `850 ms`, `1.2 s`, `2 min 5 s`. */
export function durationText(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
}

/** Each media kind's short name in a usage line. */
const MEDIA_USAGE_WORDS: Readonly<Record<MediaKind, SettingsKey>> = Object.freeze({
  speech: 'usageMediaSpeech',
  transcript: 'usageMediaTranscript',
  image: 'usageMediaImage',
  music: 'usageMediaMusic',
  sfx: 'usageMediaSfx',
  video: 'usageMediaVideo',
});

/**
 * One period's media use as one short line, the kinds in their order: `Speech 3 calls · 42 s · Image 2 pictures` (a
 * speech, transcript, music, sound-effect or video kind its calls and the seconds made or heard, an image kind its
 * pictures); '' when there was none.
 */
export function mediaUsageText(totals: Partial<Record<MediaKind, MediaUsageTotals>> | null | undefined, say: Say, lang: string): string {
  const parts: string[] = [];
  for (const kind of MEDIA_KINDS) {
    const used = totals?.[kind];
    if (!used || !(used.calls > 0)) continue;
    const name = say(MEDIA_USAGE_WORDS[kind]);
    if (kind === 'image' && used.images > 0) {
      parts.push(`${name} ${say('usageMediaPictures', { count: compactNumber(used.images, lang) })}`);
      continue;
    }
    parts.push(`${name} ${say('modelsCellCalls', { count: compactNumber(used.calls, lang) })}`);
    if (used.seconds > 0) parts.push(used.seconds < 60 ? `${used.seconds.toLocaleString(lang, { maximumFractionDigits: 2 })} s` : durationText(used.seconds * 1000));
  }
  return parts.join(' · ');
}

/** The web searches of a call or of totals: `web searches: 3`, or `null` when there were none. */
export function searchesText(searches: number | undefined, say: Say, lang: string): string | null {
  return searches ? say('usageSearchCount', { count: compactNumber(searches, lang) }) : null;
}

/** The tokens of one recent call: `1.2K in · 340 out`, with `estimated`, or `not reported`, then its web searches; cached calls say so. */
export function recordTokensText(record: SampleUsageRecord, say: Say, lang: string): string {
  if (record.cached) return say('usageCached');
  return [tokensOfRecord(record, say, lang), searchesText(record.searches, say, lang)].filter(Boolean).join(' · ');
}

function tokensOfRecord(record: SampleUsageRecord, say: Say, lang: string): string {
  if (record.tokens === 'unreported' || (record.input === undefined && record.output === undefined)) return say('usageNotReported');
  const text = say('usageTokensInOut', { input: compactNumber(record.input ?? 0, lang), output: compactNumber(record.output ?? 0, lang) });
  return record.tokens === 'estimated' ? `${text} · ${say('usageEstimatedShort')}` : text;
}

/** When a recent call started: the time today, else the date and time. */
export function recordTimeText(at: string, now: number, lang: string): string {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return '';
  const date = new Date(ms);
  const today = new Date(now);
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  const time = date.toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
  return sameDay ? time : `${date.toLocaleDateString(lang, { month: 'short', day: 'numeric' })} ${time}`;
}

/** The hour's calls against the limit: `12 / 60 this hour`, or without a limit (`perArtifactPerHour: 0`). */
export function hourText(hour: { calls: number; limit: number }, say: Say): string {
  return hour.limit > 0 ? say('usageHour', { calls: String(hour.calls), limit: String(hour.limit) }) : say('usageHourNoLimit', { calls: String(hour.calls) });
}

// ---- which permission applies, and what taking it back does ----------------------------------------------------------

/** The permission that governs a page, as the panel says it. */
export type TierState = { kind: 'granted'; scope: GrantScope; provider: ProviderRef } | { kind: 'denied' } | { kind: 'none' };

/** The {@link TierState} of `grants.list?id=`'s `effective`. */
export function tierOf(effective: SampleGrantLookup | null | undefined): TierState {
  if (!effective) return { kind: 'none' };
  if (effective.state === 'granted') return { kind: 'granted', scope: effective.scope, provider: effective.grant.provider };
  if (effective.state === 'denied') return { kind: 'denied' };
  return { kind: 'none' };
}

/** The words of the tier that allowed a page (`{type}` is its type's name). */
export const TIER_LABELS: Readonly<Record<GrantScope, SettingsKey>> = Object.freeze({
  artifact: 'usageTierArtifact',
  type: 'usageTierType',
  all: 'usageTierAll',
});

/** "Stop allowing": what it takes back (the tier that applies), its button's words, and the sentence under it. */
export interface StopAllowing {
  request: GrantsRevokeRequest;
  label: SettingsKey;
  hint: SettingsKey;
}

/** What "Stop allowing" does for a page, or `null` when nothing allows it. */
export function stopAllowingOf(tier: TierState, target: { artifactId: string; typeId: string }): StopAllowing | null {
  if (tier.kind !== 'granted') return null;
  if (tier.scope === 'artifact') return { request: { scope: 'artifact', artifactId: target.artifactId }, label: 'usageStopPage', hint: 'usageStopHintPage' };
  if (tier.scope === 'type') return { request: { scope: 'type', typeId: target.typeId }, label: 'usageStopType', hint: 'usageStopHintType' };
  return { request: { scope: 'all' }, label: 'usageStopAll', hint: 'usageStopHintAll' };
}

/** "Not this page": the refusal that holds over the type and all tiers. */
export function notThisPageOf(artifactId: string): GrantsRevokeRequest {
  return { scope: 'artifact', artifactId, deny: true };
}

/** Change source, from the panel: this page's own permission, recorded with the source picked (other pages keep theirs). */
export function changeSourceOf(artifactId: string, provider: ProviderRef): GrantsRevokeRequest {
  return { scope: 'artifact', artifactId, provider };
}

/** A source a picker offers: a key source, or a Harness (one that cannot answer now is listed, but cannot be picked). */
export interface SourceOption {
  value: ProviderRef;
  label: string;
  disabled?: boolean;
}

/**
 * The sources a picker offers: every key source, then the Harnesses by their name (`Claude Code · through the app`),
 * those that cannot answer now last, with the reason, not to be picked. `say` words the Harness rows; without it they
 * show their name only.
 */
export function sourceOptions(
  models: Pick<ModelsListResponse, 'providers' | 'harnesses'> | null | undefined,
  say?: Say,
  options: { broad?: boolean } = {},
): SourceOption[] {
  if (!models) return [];
  const harnesses = models.harnesses ?? [];
  const note = (h: HarnessSourceView): string => (say ? harnessNoteOf(h, say) : (h.note ?? ''));
  // A tier wider than one artifact (`broad`) cannot take a source that may be allowed for one artifact only.
  const shut = (h: HarnessSourceView): boolean => !h.available || (options.broad === true && h.artifactOnly === true);
  const harnessRow = (h: HarnessSourceView): SourceOption => ({
    value: h.provider,
    label: say ? [h.title, ...harnessDetailOf(h, say).filter((line) => line !== note(h))].join(' · ') : h.title,
    ...(shut(h) ? { disabled: true } : {}),
  });
  return [
    ...models.providers.map((p) => ({ value: p.name, label: p.host ? `${p.label || p.name} · ${p.host}` : p.label || p.name })),
    ...harnesses.filter((h) => !shut(h)).map(harnessRow),
    ...harnesses.filter(shut).map(harnessRow),
  ];
}

// ---- the usage table of every artifact, its sorting and its export -------------------------------------------------

/** One row of the settings view's usage table. */
export interface UsageRow {
  artifactId: string;
  /** The artifact's title, or `''` when it is not in the library any more. */
  title: string;
  /** The source of its newest call, by name. */
  source: string;
  today: SampleUsageTotals;
  month: SampleUsageTotals;
  total: SampleUsageTotals;
  /** Its media calls by kind, per period (absent when it made none): the table's cells say them under the model's. */
  media?: ArtifactUsageSummary['media'];
}

/** The rows: one per artifact of the summary, titled from the library, the source of its newest call named. */
export function usageRows(
  summaries: readonly ArtifactUsageSummary[],
  titles: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
  models: Pick<ModelsListResponse, 'providers' | 'harnesses'> | null | undefined,
): UsageRow[] {
  const titleOf = (id: string): string => (titles instanceof Map ? titles.get(id) : (titles as Record<string, string>)[id]) ?? '';
  return summaries.map((s) => ({
    artifactId: s.artifactId,
    title: titleOf(s.artifactId),
    source: sourceLabelOf(s.recent[0]?.provider, models),
    today: s.today,
    month: s.month,
    total: s.total,
    ...(s.media ? { media: s.media } : {}),
  }));
}

/** What the table sorts by: calls or tokens, of a period; most first. */
export interface UsageSort {
  by: 'calls' | 'tokens';
  period: 'today' | 'month' | 'total';
}

/** The default order: most tokens of all time first. */
export const DEFAULT_USAGE_SORT: Readonly<UsageSort> = Object.freeze({ by: 'tokens', period: 'total' });

function metric(row: UsageRow, period: UsageSort['period'], by: UsageSort['by']): number {
  const totals = row[period];
  if (by === 'tokens') return totals.input + totals.output;
  const media = row.media?.[period];
  return media ? MEDIA_KINDS.reduce((calls, kind) => calls + (media[kind]?.calls ?? 0), totals.calls) : totals.calls;
}

/** The rows sorted, most first; ties by the other measure, then by title. A new list. */
export function sortUsageRows(rows: readonly UsageRow[], sort: UsageSort): UsageRow[] {
  const other: UsageSort['by'] = sort.by === 'calls' ? 'tokens' : 'calls';
  return [...rows].sort((a, b) =>
    metric(b, sort.period, sort.by) - metric(a, sort.period, sort.by)
    || metric(b, sort.period, other) - metric(a, sort.period, other)
    || (a.title || a.artifactId).localeCompare(b.title || b.artifactId));
}

/** "Export usage" as JSON: the rows with the time of export (never a prompt or an answer: the summary has none). */
export function usageJson(rows: readonly UsageRow[], exportedAt: string): string {
  return `${JSON.stringify({ exportedAt, artifacts: rows }, null, 2)}\n`;
}

const PERIODS = ['today', 'month', 'total'] as const;
const FIELDS = ['calls', 'input', 'output', 'estimated', 'unreported'] as const;
const MEDIA_FIELDS: Record<MediaKind, readonly (keyof MediaUsageTotals)[]> = {
  speech: ['calls', 'chars', 'seconds'],
  transcript: ['calls', 'seconds'],
  image: ['calls', 'images'],
  music: ['calls', 'seconds'],
  sfx: ['calls', 'seconds'],
  video: ['calls', 'seconds', 'pixels'],
};

/** One CSV field: quoted when it holds a comma, a quote or a line break; a leading formula character is defused. */
export function csvField(value: string | number): string {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** "Export usage" as CSV: one line per artifact, a header first (`today_calls`, `month_input`, …). */
export function usageCsv(rows: readonly UsageRow[]): string {
  // Leave the model columns in place and append the same media columns to every row.
  const kinds = MEDIA_KINDS.filter((kind) => rows.some((row) => row.media?.total[kind]?.calls));
  const columns = PERIODS.flatMap((period) => kinds.flatMap((kind) => MEDIA_FIELDS[kind].map((field) => ({ period, kind, field }))));
  const header = ['artifact_id', 'title', 'source', ...PERIODS.flatMap((p) => FIELDS.map((f) => `${p}_${f}`))];
  header.push(...columns.map(({ period, kind, field }) => `${period}_media_${kind}_${field}`));
  const searched = rows.some((row) => row.total.searches) ? PERIODS : [];
  header.push(...searched.map((period) => `${period}_searches`));
  const lines = rows.map((row) => [
    row.artifactId, row.title, row.source,
    ...PERIODS.flatMap((p) => FIELDS.map((f) => row[p][f])),
    ...columns.map(({ period, kind, field }) => row.media?.[period][kind]?.[field] ?? 0),
    ...searched.map((period) => row[period].searches ?? 0),
  ].map(csvField).join(','));
  return `${[header.join(','), ...lines].join('\r\n')}\r\n`;
}

/** The file name of an export: `open-artifacts-usage-2026-11-28.csv`. */
export function usageFileName(format: 'json' | 'csv', now: Date): string {
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return `open-artifacts-usage-${day}.${format}`;
}

/**
 * A type's short name, as the consent dialog, the AI models panel and the model settings say it: its title without
 * the description in brackets a listing adds (`Page (free HTML pages)` → `Page`), else its id.
 */
export function typeNameOf(title: string | null | undefined, id: string): string {
  const short = (title ?? '').replace(/\s*[(（][^()（）]*[)）]\s*$/, '').trim();
  return short || (title ?? '').trim() || id;
}
