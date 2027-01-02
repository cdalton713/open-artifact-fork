/**
 * Anonymous statistics: what a computer sends about itself, word for word (`docs/statistics.md`), and the rules the
 * daemon builds it with.
 *
 * There are two requests, both to {@link STATISTICS_ENDPOINT}, both only once the person was told, and neither while
 * statistics are off:
 *
 * - `POST /api/v1/stats/installs` ({@link InstallStatistic}): a template of the official marketplace was installed.
 * - `POST /api/v1/stats/usage` ({@link UsageStatistic}): what was counted here on one finished UTC day, at most once a
 *   day.
 *
 * And one that sends nothing: `GET /api/v1/stats/templates` ({@link TemplateStatistics}), how often each official
 * template was installed, which the home page shows on their cards.
 *
 * Every name in a report comes from a list in this file or from the official marketplace; any other one (a type or a
 * template of the person's own, an agent app this version does not ship a profile for) is {@link STATISTICS_OTHER}
 * before it is counted ({@link countedType}, {@link countedAgent}, {@link countedPlatform}). Nothing identifies the
 * computer: how many there are comes from {@link UsageStatistic.first}, which the computer works out from the last day
 * it reported ({@link firstOf}).
 *
 * Platform neutral, and pure: the daemon (`statistics.ts` there) keeps the files and sends.
 */

import { OFFICIAL_MARKETPLACE } from './marketplace.ts';
import { DEFAULT_SHARE_ENDPOINT } from './share.ts';
import { BUILTIN_TYPE_IDS } from './type-authoring.ts';

/** The version of every body here. */
export const STATISTICS_SCHEMA = 1;

/**
 * Where statistics go: the official service, whatever share service the person's settings name (`share.endpoint`).
 * `OPEN_ARTIFACTS_STATISTICS_ENDPOINT` replaces it, for tests.
 */
export const STATISTICS_ENDPOINT = DEFAULT_SHARE_ENDPOINT;

/** `POST`: an install of an official template ({@link InstallStatistic}). */
export const STATISTICS_INSTALLS_PATH = '/api/v1/stats/installs';
/** `POST`: one finished day's counts ({@link UsageStatistic}). */
export const STATISTICS_USAGE_PATH = '/api/v1/stats/usage';
/** `GET`: how often each official template was installed ({@link TemplateStatistics}). */
export const STATISTICS_TEMPLATES_PATH = '/api/v1/stats/templates';

/** The page with the public numbers. */
export const STATISTICS_PAGE = `${STATISTICS_ENDPOINT}/stats/`;

/** The name of everything that is not in the lists below. */
export const STATISTICS_OTHER = 'other';
/** The agent of an artifact a person made from the home page. */
export const STATISTICS_NO_AGENT = 'none';

/** The largest count a report carries: more is written as this. */
export const STATISTICS_COUNT_MAX = 1000;
/** A finished day not sent after this many days is dropped. */
export const STATISTICS_DAYS_MAX = 35;
/** The first report goes this long after the person was told. */
export const STATISTICS_HOLD_MS = 24 * 60 * 60 * 1000;
/** How many of the requests sent are kept to read. */
export const STATISTICS_LOG_MAX = 100;

/** `process.platform` and `process.arch` of the computers the runtime is built for; any other one is `other`. */
export const STATISTICS_PLATFORMS: readonly string[] = Object.freeze(['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64']);

/** The agent apps, by the name of the profile this version ships for each (`packages/daemon/harnesses/`). */
export const STATISTICS_AGENTS: readonly string[] = Object.freeze([
  'antigravity', 'chatgpt', 'claude-code', 'codex', 'copilot', 'cursor', 'devin', 'doubao', 'dsh', 'gemini', 'grok', 'grok-bot', 'hermes', 'kimi',
  'minimax', 'omp', 'opencode', 'orca', 'pi', 'trae', 'workbuddy', 'zcode',
]);

/** The longer periods a report can be the computer's first of, in the order it lists them. */
export const STATISTICS_PERIODS = ['ever', 'month', 'week'] as const;
export type StatisticsPeriod = (typeof STATISTICS_PERIODS)[number];

/** The body of {@link STATISTICS_INSTALLS_PATH}: nothing but the template's name and version. */
export interface InstallStatistic {
  schema: typeof STATISTICS_SCHEMA;
  /** The official marketplace's name: installs from any other source are never sent. */
  marketplace: string;
  /** The template's slug in it. */
  template: string;
  version: string;
}

/** The artifacts made on a day, counted three times over: by type, by agent app, and by official template. */
export interface CreatedCounts {
  /** A built-in type's id, or `other`. */
  type: Record<string, number>;
  /** An agent app of {@link STATISTICS_AGENTS}, `none` (made from the home page), or `other`. */
  agent: Record<string, number>;
  /** A template of the official marketplace, or `other`; an artifact made without a template is not in it. */
  template: Record<string, number>;
}

/** The body of {@link STATISTICS_USAGE_PATH}. */
export interface UsageStatistic {
  schema: typeof STATISTICS_SCHEMA;
  /** The day counted, in UTC (`YYYY-MM-DD`). */
  day: string;
  /** The runtime's version, `x.y.z`. */
  version: string;
  /** One of {@link STATISTICS_PLATFORMS}, or `other`. */
  platform: string;
  /** The periods this is the computer's first report of ({@link firstOf}). */
  first: StatisticsPeriod[];
  created: CreatedCounts;
  /** Comments the person sent to an agent; left out when there were none (a count is never 0). */
  comments?: number;
}

/** What was counted on one day, as the computer keeps it until it is sent. */
export interface DayCounts {
  version: string;
  platform: string;
  created: CreatedCounts;
  comments: number;
}

/** `GET` {@link STATISTICS_TEMPLATES_PATH}: the public totals, as far as the daemon reads them. */
export interface TemplateStatistics {
  schema: typeof STATISTICS_SCHEMA;
  marketplaces: Record<string, { templates: Record<string, { installs: number }> }>;
}

/** Why nothing is sent, or `on`. */
export type StatisticsReason =
  | 'on'
  /** Nobody was told yet: no notice was on the home page or in a terminal. */
  | 'notice'
  /** The person turned it off (`statistics: false`). */
  | 'setting'
  /** `DO_NOT_TRACK` is set in the daemon's environment. */
  | 'do_not_track'
  /** `OPEN_ARTIFACTS_STATISTICS=off` is set in the daemon's environment. */
  | 'environment'
  /** `CI` is set: continuous integration. */
  | 'ci'
  /** The marketplaces are read from another address than GitHub's (`OPEN_ARTIFACTS_GITHUB_API`, `_RAW`, `_GIT`). */
  | 'redirected';

/** Whether anything is sent, and why not. */
export interface StatisticsGate {
  on: boolean;
  reason: StatisticsReason;
}

/** One request that was sent, as it was sent. */
export interface SentStatistic {
  /** When, ISO 8601. */
  at: string;
  /** Where to: the whole address. */
  url: string;
  /** The body, word for word. */
  body: string;
  /** The answer's HTTP status; null when none came. */
  status: number | null;
  /** The answer, cut; or why there was none. */
  answer: string;
}

/** Where the person was told. */
export type StatisticsNoticePlace = 'home' | 'terminal' | 'settings';

/** `GET /api/open-artifacts.statistics`, and what each of the other `statistics.*` routes answers. */
export interface StatisticsView extends StatisticsGate {
  /** The person's setting; null when they never chose. */
  setting: boolean | null;
  /**
   * An install of an official template from a dialog that says so (`types.install` with `counted: true`) is sent: true
   * while {@link StatisticsGate.on}, and before anybody was told of the rest.
   */
  installs: boolean;
  /** When and where the person was first told; null: not yet. */
  notice: { at: string; where: StatisticsNoticePlace } | null;
  /** Before this moment no usage report goes (a day after the notice); null before the notice. */
  startsAt: string | null;
  /** The address both requests go to. */
  endpoint: string;
  /** What was counted and not sent yet, the oldest day first, each as it will be sent. The last one may be today's, still counting. */
  pending: UsageStatistic[];
  /** The last {@link STATISTICS_LOG_MAX} requests sent, the newest first. */
  sent: SentStatistic[];
}

/** `POST /api/open-artifacts.statistics.notice`: the notice is on a page or a terminal a person looks at. */
export interface StatisticsNoticeRequest {
  where: StatisticsNoticePlace;
}

/** `POST /api/open-artifacts.statistics.set`. */
export interface StatisticsSetRequest {
  on: boolean;
  /** Where the person turned them on: choosing it is being told of them. Default `settings`. */
  where?: StatisticsNoticePlace;
}

// ---- days -------------------------------------------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The UTC day of a time (`YYYY-MM-DD`). */
export const dayOf = (time: number | Date): string => new Date(time).toISOString().slice(0, 10);

/** The start of a day, in milliseconds; NaN for anything that is not a day. */
export function dayStart(day: string): number {
  if (!DAY.test(day)) return NaN;
  const at = Date.parse(`${day}T00:00:00.000Z`);
  return Number.isFinite(at) && dayOf(at) === day ? at : NaN;
}

/** The ISO 8601 week a day is in (`2026-W52`): weeks start on Monday, and the year is the one its Thursday is in. */
export function weekOf(day: string): string {
  const at = dayStart(day);
  // Monday is 0. The week's Thursday says which year's week it is.
  const weekday = (new Date(at).getUTCDay() + 6) % 7;
  const thursday = at + (3 - weekday) * DAY_MS;
  const year = new Date(thursday).getUTCFullYear();
  const week = 1 + Math.floor((thursday - Date.UTC(year, 0, 1)) / DAY_MS / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The month a day is in (`2026-12`). */
export const monthOf = (day: string): string => day.slice(0, 7);

/**
 * The periods `day`'s report is the computer's first of, from the last day it reported (`last`, null: none yet). This is
 * all the service learns about a computer over time, and it needs no id for it.
 */
export function firstOf(day: string, last: string | null): StatisticsPeriod[] {
  if (last === null) return [...STATISTICS_PERIODS];
  // A day before the last one reported (a clock set back): its periods had a report already.
  if (day <= last) return [];
  return [...(monthOf(day) !== monthOf(last) ? (['month'] as const) : []), ...(weekOf(day) !== weekOf(last) ? (['week'] as const) : [])];
}

/** How many days `day` lies before `today` (negative: after it). */
export const daysBefore = (day: string, today: string): number => Math.round((dayStart(today) - dayStart(day)) / DAY_MS);

// ---- names and counts -------------------------------------------------------------------------------------------------

/** A type as it is counted: a built-in one's id, else `other`. */
export const countedType = (type: string): string => (BUILTIN_TYPE_IDS.includes(type) ? type : STATISTICS_OTHER);

/** An agent app as it is counted: one this version ships a profile for, `none` for null, else `other`. */
export const countedAgent = (harness: string | null): string => (harness === null ? STATISTICS_NO_AGENT : STATISTICS_AGENTS.includes(harness) ? harness : STATISTICS_OTHER);

/** A computer as it is counted: one of {@link STATISTICS_PLATFORMS}, else `other`. */
export const countedPlatform = (platform: string, arch: string): string => (STATISTICS_PLATFORMS.includes(`${platform}-${arch}`) ? `${platform}-${arch}` : STATISTICS_OTHER);

/** A version as it is sent: `x.y.z`, without a pre-release or build suffix; `0.0.0` for one that is not a version. */
export const countedVersion = (version: string): string => /^\d{1,4}\.\d{1,4}\.\d{1,4}(?=$|[-+])/.exec(version)?.[0] ?? '0.0.0';

/** A count as it is sent: a whole number, at most {@link STATISTICS_COUNT_MAX}; 0 for anything else. */
export const clampCount = (count: unknown): number => (typeof count === 'number' && Number.isFinite(count) && count >= 1 ? Math.min(Math.floor(count), STATISTICS_COUNT_MAX) : 0);

/** A day nothing was counted on yet. */
export const emptyDay = (version: string, platform: string): DayCounts => ({ version, platform, created: { type: {}, agent: {}, template: {} }, comments: 0 });

/** Counts by name as they are sent: whole numbers from 1, zeros left out, by name. */
function counts(given: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const name of Object.keys(given).sort()) {
    const n = clampCount(given[name]);
    if (n) out[name] = n;
  }
  return out;
}

/** The report of a day, given the last day reported before it. */
export function usageStatistic(day: string, counted: DayCounts, last: string | null): UsageStatistic {
  const comments = clampCount(counted.comments);
  return {
    schema: STATISTICS_SCHEMA,
    day,
    version: counted.version,
    platform: counted.platform,
    first: firstOf(day, last),
    created: { type: counts(counted.created.type), agent: counts(counted.created.agent), template: counts(counted.created.template) },
    ...(comments ? { comments } : {}),
  };
}

/** The reports of several days as they will go, the oldest first: each one's `first` as if the ones before it were counted. */
export function usageStatistics(days: Readonly<Record<string, DayCounts>>, last: string | null): UsageStatistic[] {
  const out: UsageStatistic[] = [];
  let before = last;
  for (const day of Object.keys(days).sort()) {
    out.push(usageStatistic(day, days[day]!, before));
    if (before === null || day > before) before = day;
  }
  return out;
}

/** The body of an install of an official template. */
export const installStatistic = (template: string, version: string): InstallStatistic => ({ schema: STATISTICS_SCHEMA, marketplace: OFFICIAL_MARKETPLACE.name, template, version });

/** The installs of each official template in the service's answer, by slug; null when it is not one. */
export function installsOf(answer: unknown): Record<string, number> | null {
  const object = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
  const templates = object(object(object(object(answer)?.marketplaces)?.[OFFICIAL_MARKETPLACE.name])?.templates);
  if (!templates) return null;
  const out: Record<string, number> = {};
  for (const [slug, value] of Object.entries(templates)) {
    const installs = object(value)?.installs;
    if (typeof installs === 'number' && Number.isSafeInteger(installs) && installs >= 0) out[slug] = installs;
  }
  return out;
}

// ---- the environment ----------------------------------------------------------------------------------------------------

/** A variable that says yes: set, and not `0`, `false`, `no` or `off`. */
const says = (value: string | undefined): boolean => value !== undefined && !/^\s*(|0|false|no|off)\s*$/i.test(value);

/**
 * What the environment says about statistics: the reason it turns them off, or null. Every one of these wins over the
 * person's setting.
 */
export function statisticsEnvironment(env: Readonly<Record<string, string | undefined>>): Exclude<StatisticsReason, 'on' | 'notice' | 'setting'> | null {
  if (says(env.DO_NOT_TRACK)) return 'do_not_track';
  if (env.OPEN_ARTIFACTS_STATISTICS !== undefined && /^\s*(0|false|no|off)\s*$/i.test(env.OPEN_ARTIFACTS_STATISTICS)) return 'environment';
  if (says(env.CI)) return 'ci';
  // Marketplaces read from somewhere else are a test's or a mirror's: what is installed from them is not the official one.
  if ((env.OPEN_ARTIFACTS_GITHUB_API || env.OPEN_ARTIFACTS_GITHUB_RAW || env.OPEN_ARTIFACTS_GITHUB_GIT) && !env.OPEN_ARTIFACTS_STATISTICS_ENDPOINT) return 'redirected';
  return null;
}
