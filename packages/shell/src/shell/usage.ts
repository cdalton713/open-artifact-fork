/**
 * The Shell's AI mark and its notice, as logic: whether the mark shows and what it says, and the life of the notice
 * that a page started using a model without a dialog. No DOM, no store, so it runs under `node --test`.
 */

import type { ArtifactUsageSummary, GrantScope, HarnessSourceView, ModelsListResponse, SampleUsageTotals, SampleUsedEvent, ShellToHost } from '@openartifactsai/protocol';
import type { Locale } from '../lib/i18n.ts';
import { NO_USAGE, accuracyNotes, compactNumber, harnessOf, sourceLabelOf, tokensText, unreportedSourceOf, viaSentence, type Say } from '../lib/usage.ts';

/** What the AI mark draws from. */
export interface Badge {
  /** The source of the newest call, by name. */
  source: string;
  /** Today's calls and tokens of the artifact. */
  today: SampleUsageTotals;
  /** Today's calls across media kinds when this artifact has only used media. */
  mediaCalls?: number;
  /** A call runs now. */
  running: boolean;
  /** The agent app the source is, as `models.list` shows it now (its note, whether it can answer). */
  harness?: Pick<HarnessSourceView, 'available' | 'note' | 'reason' | 'way'>;
  /** The one source whose calls today reported no token numbers, by name (absent: none, or several). */
  unreportedSource?: string;
}

/**
 * The AI mark of an artifact, or `null` when it never called a model. It shows once the usage summary read at load
 * counts a call, or a `sample/used` came; the newest event's numbers win over the summary's.
 */
export function badgeOf(
  summary: ArtifactUsageSummary | null | undefined,
  live: SampleUsedEvent | null | undefined,
  models?: Pick<ModelsListResponse, 'providers' | 'harnesses'> | null,
): Badge | null {
  if (!live && !summary?.total.calls) {
    const media = summary?.media;
    if (!media || !Object.values(media.total).some((kind) => kind.calls > 0)) return null;
    const mediaCalls = Object.values(media.today).reduce((sum, kind) => sum + kind.calls, 0);
    return { source: '', today: { ...NO_USAGE }, mediaCalls, running: false };
  }
  // The newest call that reached a source (a refused one reached none).
  const newest = summary?.recent.find((r) => r.provider);
  const provider = live?.provider ?? newest?.provider;
  const harness = harnessOf(provider, models);
  // How it answered the newest call, else how it answers now.
  const way = newest?.provider === provider ? (newest?.way ?? harness?.way) : harness?.way;
  const today = live?.today ?? summary?.today ?? { ...NO_USAGE };
  const source = live?.source || sourceLabelOf(provider, models);
  // The newest source's name as the event says it; another one's from the list.
  const unreportedSource = unreportedSourceOf(today, (ref) => (ref === provider && source ? source : sourceLabelOf(ref, models)));
  return {
    source,
    today,
    running: (live?.running ?? 0) > 0,
    ...(harness ? { harness: { available: harness.available, ...(harness.note ? { note: harness.note } : {}), ...(harness.reason ? { reason: harness.reason } : {}), ...(way ? { way } : {}) } } : {}),
    ...(unreportedSource ? { unreportedSource } : {}),
  };
}

/** The mark's words: the whole line, the short one for a narrow bar, and the tooltip. */
export interface BadgeText {
  /** `AI · Claude Code · 12 today · 34K tokens`. */
  full: string;
  /** `AI · 12`. */
  short: string;
  /** What the mark shows after `AI`, wide (`Claude Code · 12 today · 34K tokens`) and narrow (`12`). */
  detail: string;
  count: string;
  /** What it is, that a call runs, and how far its numbers can be trusted. */
  title: string;
}

/** The words of a {@link Badge}. Token numbers that are not all exact carry `~`; none are shown when none were reported. */
export function badgeText(badge: Badge, say: Say, lang: Locale | string): BadgeText {
  const calls = compactNumber(badge.mediaCalls ?? badge.today.calls, lang);
  const tokens = tokensText(badge.today, say, lang);
  const source = badge.mediaCalls === undefined ? badge.source : say('mediaHeading');
  const detail = [source, say('usageToday', { count: calls }), tokens].filter(Boolean).join(' · ');
  const full = `${say('usageMark')} · ${detail}`;
  const short = `${say('usageMark')} · ${calls}`;
  if (badge.mediaCalls !== undefined) return { full, short, title: say('usageMediaBadgeTitle'), detail, count: calls };
  const first = badge.source ? say(badge.running ? 'usageBadgeRunning' : 'usageBadgeTitle', { source: badge.source }) : say(badge.running ? 'usageBadgeRunningAny' : 'usageBadgeTitleAny');
  // An agent app: that it answers through the app, its note, and why it cannot answer now.
  const app = badge.harness
    ? [viaSentence(badge.harness.way, badge.source || say('modelsAgentApp'), say), badge.harness.note ?? '', badge.harness.available ? '' : badge.harness.reason || say('grantUnavailable')]
    : [];
  const sentence = (line: string): string => (/[.!?。！？]$/.test(line) ? line : `${line}.`);
  const title = [first, ...app.filter(Boolean).map(sentence), ...accuracyNotes(badge.today, say, badge.unreportedSource ? () => badge.unreportedSource! : undefined)].join(' ');
  return { full, short, title, detail, count: calls };
}

// ---- the notice: a page started using a model without a dialog ------------------------------------------------------

/** The notice under the bar, while it shows. */
export interface UsageNotice {
  artifactId: string;
  /** The source, by name. */
  source: string;
  /** The tier that let the call through without a dialog. */
  scope: Exclude<GrantScope, 'artifact'>;
  /** `shown`; `busy` while "Not this page" is sent; `denied` once it went through; `failed` when it did not. */
  state: 'shown' | 'busy' | 'denied' | 'failed';
  error?: string;
}

/**
 * The notice after a `sample/used`: one with `firstUnasked` for this artifact opens it (a notice already up stays as
 * it is); anything else leaves it.
 */
export function noticeOnEvent(notice: UsageNotice | null, event: SampleUsedEvent, artifactId: string): UsageNotice | null {
  if (event.artifactId !== artifactId || !event.firstUnasked) return notice;
  if (notice && notice.state !== 'denied') return notice;
  return { artifactId, source: event.source, scope: event.firstUnasked, state: 'shown' };
}

/** What happens to the notice. */
export type NoticeStep = { kind: 'dismiss' } | { kind: 'manage' } | { kind: 'deny' } | { kind: 'denied' } | { kind: 'failed'; error: string };

/**
 * The notice after a step: Dismiss and Manage close it; "Not this page" makes it busy, then says it went through
 * (it stays, confirming in place, until dismissed) or why it did not (its actions offered again).
 */
export function noticeAfter(notice: UsageNotice | null, step: NoticeStep): UsageNotice | null {
  if (!notice) return null;
  switch (step.kind) {
    case 'dismiss':
    case 'manage':
      return null;
    case 'deny':
      return notice.state === 'busy' || notice.state === 'denied' ? notice : { ...notice, state: 'busy', error: undefined };
    case 'denied':
      return { ...notice, state: 'denied', error: undefined };
    case 'failed':
      return { ...notice, state: 'failed', error: step.error };
  }
}

// ---- a view without the bar: the mark and the notice go to the host ------------------------------------------------

/**
 * The host's `model_use` for a `sample/used` of the artifact (sent on each call's start and end, when the Shell bar is
 * hidden): the source by name, calls running, today's calls and tokens (`null` when none were reported), and whether
 * some of those numbers are not exact. `artifact` is filled in as it is sent.
 */
export function modelUseMessage(event: SampleUsedEvent): Extract<ShellToHost, { openArtifacts: 'model_use' }> {
  const today = event.today ?? NO_USAGE;
  const tokens = today.input + today.output;
  const reported = today.calls > today.unreported && tokens > 0;
  return {
    openArtifacts: 'model_use',
    artifact: '',
    source: event.source,
    running: Math.max(0, event.running),
    calls: today.calls,
    tokens: reported ? tokens : null,
    approx: today.estimated > 0 || (today.unreported > 0 && reported),
  };
}

/** The host's `model_notice` when the notice opens (the page started using a model without a dialog); else `null`. */
export function modelNoticeMessage(before: UsageNotice | null, after: UsageNotice | null, artifactId: string): Extract<ShellToHost, { openArtifacts: 'model_notice' }> | null {
  if (!after || after.artifactId !== artifactId || after.state !== 'shown') return null;
  if (before && before.artifactId === after.artifactId && before.state !== 'denied') return null;
  return { openArtifacts: 'model_notice', artifact: '', source: after.source, scope: after.scope };
}

/** Whether the host takes the mark and the notice: a declared one, while the bar is hidden. */
export function hostTakesUsage(state: { host: { declared: boolean } | null }, barHidden: boolean): boolean {
  return barHidden && !!state.host?.declared;
}

/** Whether the notice shows over the page: the bar is hidden and no host takes it. */
export function noticeInPage(state: { host: { declared: boolean } | null }, barHidden: boolean): boolean {
  return barHidden && !state.host?.declared;
}
