/**
 * `open-artifacts statistics [show | on | off]`: the command line of the anonymous statistics (`statistics.ts`,
 * `docs/statistics.md`), the one-time notice a person sees at their terminal, and the line of an install that is
 * counted. An agent's session never sees the notice (it is for a person), and changes the switch only with full access.
 */
import { LIBRARY_ROUTES, STATISTICS_PAGE, STATISTICS_USAGE_PATH, statisticsEnvironment, type SentStatistic, type StatisticsReason, type StatisticsView, type TypePackagePreview } from '@openartifactsai/protocol';
import type { ShareCommandIo } from './cli-share.ts';
import { loadSettings } from './settings.ts';
import { Statistics } from './statistics.ts';

const USAGE_LINE = 'statistics [show] [--json] | on | off';
/** How many of the requests sent `show` prints; `--json` has them all. */
const SENT_SHOWN = 5;

/** The notice, at a terminal: what the home page's says, with the commands that show more and turn it off. */
export const STATISTICS_NOTICE = `Anonymous statistics: from tomorrow, this computer sends a few counts once a day, to help decide what to
improve: how many artifacts were made, and with which built-in types, official templates and agent apps.
Installing an official template also adds one to its public count. Nothing you made or named, and no identifier.
  See what is sent: open-artifacts statistics
  Turn it off:      open-artifacts statistics off
`;

/** Said before the question of an install that adds one to the template's public count. */
export const INSTALL_COUNTED = "Installing adds one to this template's public count. Only its name and version are sent (open-artifacts statistics).";

/** Why nothing is sent, or that it is. */
const REASONS: Record<StatisticsReason, string> = {
  on: 'on',
  notice: 'on, not started: it starts a day after the notice was first shown, on the home page or in a terminal',
  setting: 'off: you turned it off (open-artifacts statistics on turns it on)',
  do_not_track: 'off: DO_NOT_TRACK is set where Open Artifacts was started',
  environment: 'off: OPEN_ARTIFACTS_STATISTICS=off is set where Open Artifacts was started',
  ci: 'off: this is an automated build (CI is set)',
  redirected: 'off: the marketplaces are read from somewhere other than GitHub',
};

/**
 * Shows the notice once, at a person's own terminal, before the command they typed: from then on this computer counts.
 * Read and written in this process (no daemon is started for it). Nothing where it could be missed or is not wanted: no
 * terminal, an agent's session, output for a program (`--json`), or statistics that are off anyway.
 */
export function terminalNotice(o: { interactive: boolean; agent: boolean; json: boolean; version: string; say: (text: string) => void }): boolean {
  if (!o.interactive || o.agent || o.json) return false;
  try {
    const statistics = new Statistics({ settings: () => loadSettings(), version: o.version, log: () => undefined });
    if (statistics.sending().reason !== 'notice') return false;
    o.say(STATISTICS_NOTICE);
    statistics.told('terminal');
    return true;
  } catch {
    // A home that cannot be written keeps no notice, and nothing is counted: the command itself goes on.
    return false;
  }
}

/**
 * What `types install` says and sends about the count. `line`: said when this install adds one to an official
 * template's public count; `counted`: what the daemon is told (`types.install`): true once the person was asked with
 * that line above the question, false where this terminal's environment says no, else nothing (the daemon decides by
 * whether the person was told of the statistics).
 */
export function installCounting(preview: Pick<TypePackagePreview, 'marketplace' | 'replaces'>, view: StatisticsView | null, asking: boolean, env: Readonly<Record<string, string | undefined>> = process.env): { line: string | null; counted?: boolean } {
  if (!preview.marketplace?.official || preview.replaces) return { line: null };
  if (statisticsEnvironment(env)) return { line: null, counted: false };
  if (!view?.installs || (!view.on && !asking)) return { line: null };
  return { line: INSTALL_COUNTED, ...(asking ? { counted: true } : {}) };
}

function sentText(e: SentStatistic): string {
  const what = e.url.endsWith(STATISTICS_USAGE_PATH) ? 'daily report' : 'install';
  return `  ${e.at.slice(0, 16).replace('T', ' ')} UTC  ${what}  ${e.status === null ? `no answer${e.answer ? ` (${e.answer})` : ''}` : `HTTP ${e.status}`}\n    ${e.body}`;
}

/** `open-artifacts statistics`, as text. */
export function statisticsText(view: StatisticsView, env: Readonly<Record<string, string | undefined>> = process.env): string {
  const lines = [`Anonymous statistics: ${REASONS[view.reason]}`];
  if (view.on && view.startsAt && Date.parse(view.startsAt) > Date.now()) lines.push(`The first daily report goes after ${view.startsAt.slice(0, 16).replace('T', ' ')} UTC.`);
  // The daemon has the environment it was started with, which is not always this terminal's.
  if (view.installs && statisticsEnvironment(env) === 'do_not_track') lines.push('DO_NOT_TRACK is set in this terminal, but not where Open Artifacts was started: open-artifacts statistics off turns it off there too.');
  lines.push('', 'What will be sent next:');
  if (view.pending.length) for (const report of view.pending) lines.push(`  ${JSON.stringify(report)}`);
  else lines.push('  nothing');
  lines.push('', `What was sent${view.sent.length > SENT_SHOWN ? ` (the last ${SENT_SHOWN} of ${view.sent.length}; --json has them all)` : ''}:`);
  if (view.sent.length) for (const e of view.sent.slice(0, SENT_SHOWN)) lines.push(sentText(e));
  else lines.push('  nothing yet');
  lines.push('', `Every field: https://github.com/openartifactsai/open-artifacts/blob/main/docs/statistics.md`, `The public numbers: ${STATISTICS_PAGE}`);
  return lines.join('\n');
}

/** `open-artifacts statistics …`; answers the exit code. */
export async function statisticsCommand(sub: string | undefined, io: ShareCommandIo): Promise<number> {
  const args = [...(sub !== undefined ? [sub] : []), ...io.args];
  const at = args.indexOf('--json');
  if (at >= 0) args.splice(at, 1);
  const json = at >= 0;
  const [act = 'show', ...rest] = args;
  if (rest.length || !['show', 'on', 'off'].includes(act)) {
    io.say(`open-artifacts: ${USAGE_LINE}`);
    return 1;
  }
  let view: StatisticsView;
  if (act === 'show') view = await io.call<StatisticsView>(LIBRARY_ROUTES.statistics);
  else {
    io.personOnly('config-set', `open-artifacts statistics ${act}`);
    view = await io.call<StatisticsView>(LIBRARY_ROUTES.statisticsSet, { on: act === 'on', where: 'terminal' });
  }
  if (json) io.out(view);
  else if (act === 'show') io.out(statisticsText(view));
  else if (act === 'off') io.out('Anonymous statistics are off. Nothing is counted or sent, and what was waiting is deleted.');
  else io.out(`Anonymous statistics: ${REASONS[view.reason]}${view.on && view.startsAt && Date.parse(view.startsAt) > Date.now() ? `. The first daily report goes after ${view.startsAt.slice(0, 16).replace('T', ' ')} UTC` : ''}.`);
  return 0;
}
