/**
 * The anonymous statistics as the page says them (`docs/statistics.md`): what the daemon's `statistics` routes answer,
 * read with care, how often a template was installed in words, and when an install says that it is counted. No DOM, no
 * React.
 */
import { STATISTICS_LOG_MAX, type SentStatistic, type StatisticsReason, type StatisticsView } from '@openartifactsai/protocol';
import type { Translate } from './i18n.ts';
import { compactNumber, exactNumber } from './settings/logic/usage.ts';

const REASONS: readonly StatisticsReason[] = ['on', 'notice', 'setting', 'do_not_track', 'environment', 'ci', 'redirected'];

/** From this many on, a count is written compactly (`12.3K`, `1.2万`). */
const COMPACT_FROM = 10_000;

/** What `docs/statistics.md` says, on the web, in the page's language. */
export const statisticsDocs = (lang: string): string =>
  `https://github.com/openartifactsai/open-artifacts/blob/main/docs/statistics${lang.toLowerCase().startsWith('zh') ? '.zh-CN' : ''}.md`;

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** A `statistics*` route's answer; null for anything else (an older daemon's, a site's). */
export function statisticsOf(value: unknown): StatisticsView | null {
  const v = record(value);
  if (!v || typeof v.on !== 'boolean' || !REASONS.includes(v.reason as StatisticsReason)) return null;
  const notice = record(v.notice);
  const sent = (Array.isArray(v.sent) ? v.sent : []).filter((e): e is SentStatistic => typeof record(e)?.at === 'string' && typeof (e as SentStatistic).body === 'string' && typeof (e as SentStatistic).url === 'string');
  return {
    on: v.on,
    reason: v.reason as StatisticsReason,
    setting: typeof v.setting === 'boolean' ? v.setting : null,
    installs: v.installs === true,
    notice: typeof notice?.at === 'string' ? (notice as unknown as StatisticsView['notice']) : null,
    startsAt: typeof v.startsAt === 'string' ? v.startsAt : null,
    endpoint: typeof v.endpoint === 'string' ? v.endpoint : '',
    pending: (Array.isArray(v.pending) ? v.pending : []).filter((e) => record(e) !== null) as StatisticsView['pending'],
    sent: sent.slice(0, STATISTICS_LOG_MAX),
  };
}

/** How often a template was installed, in the page's words ("1,234 installs"); '' for none, or when it is not known. */
export function installsText(installs: number | null | undefined, t: Translate): string {
  if (!installs || !Number.isFinite(installs) || installs < 1) return '';
  if (installs === 1) return t('gallery.installsOne');
  const lang = t('time.locale');
  // Chinese writes the unit with the words after it, not with the digits: "1.2 万次安装".
  return t('gallery.installs', { count: installs < COMPACT_FROM ? exactNumber(installs, lang) : compactNumber(installs, lang) }).replace(/(\d)([万亿]) /, '$1 $2');
}

/** The same with every digit, for a tooltip on a count written compactly; undefined when the text has them all. */
export function installsTitle(installs: number | null | undefined, t: Translate): string | undefined {
  return installs && Number.isFinite(installs) && installs >= COMPACT_FROM ? t('gallery.installs', { count: exactNumber(installs, t('time.locale')) }) : undefined;
}

/** Whether installing this adds one to its public count: an official template that is not here yet, while installs are sent. */
export const installCounts = (view: StatisticsView | null, official: boolean, standing: string): boolean => view?.installs === true && official && (standing === 'new' || standing === 'clash');
