/**
 * Orca's command line, as the daemon runs it: showing an agent's page (`orca-open.ts`) and waking an idle agent in an
 * Orca terminal (`orca-wake.ts`).
 *
 * - Where it is: {@link hostProgram} (`OPEN_ARTIFACTS_ORCA`, a path or `off`, which turns every Orca call off; else
 *   `PATH` and where Orca installs it; `orca-ide` first on Linux, never GNOME's screen reader).
 * - What it runs with: this process's environment less {@link ORCA_CONTEXT_ENV}, the variables that point the command
 *   line at one terminal, pane, workspace or machine. The daemon may have them from whichever agent's terminal started
 *   it. `ORCA_USER_DATA_PATH`, which says which Orca, is kept.
 * - How: without a shell, each value one argument, with a time limit.
 * - What it said: its `--json` envelope (`{ok, result}` or `{ok: false, error}`), read by {@link envelopeOf}.
 */

import { defaultRun, envelopeOf, failure, hostProgram, type HostRun, type HostRunResult } from './host-starters.ts';

export { envelopeOf, failure, type HostRun, type HostRunResult };

/** The variables of an Orca terminal that point Orca's command line at a terminal, pane, workspace or other machine. */
export const ORCA_CONTEXT_ENV = ['ORCA_CLI_CWD', 'ORCA_WORKTREE_ID', 'ORCA_WORKSPACE_ID', 'ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY', 'ORCA_TAB_ID', 'ORCA_ENVIRONMENT'] as const;

/** Orca's command line on this computer, or `null` (`OPEN_ARTIFACTS_ORCA` is `off`, or none was found). */
export function orcaProgram(env: NodeJS.ProcessEnv = process.env): string | null {
  return hostProgram('orca', { env });
}

/** `env` without {@link ORCA_CONTEXT_ENV}: what Orca's command line runs with. `env` itself is not changed. */
export function orcaEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...env };
  for (const name of ORCA_CONTEXT_ENV) delete clean[name];
  return clean;
}

/** Runs Orca's command line with `args`, in the folder `cwd` (none: the daemon's), for at most `timeoutMs`. */
export type OrcaRun = (args: string[], options: { cwd?: string; timeoutMs: number }) => Promise<HostRunResult>;

/** An {@link OrcaRun} of `program`, through `run` (default: no shell), with `env` less {@link ORCA_CONTEXT_ENV}. */
export function orcaRunner(program: string, { run = defaultRun, env = process.env }: { run?: HostRun; env?: NodeJS.ProcessEnv } = {}): OrcaRun {
  const childEnv = orcaEnv(env);
  return (args, { cwd, timeoutMs }) => run(program, args, { ...(cwd ? { cwd } : {}), env: childEnv, timeoutMs });
}

/** What Orca said when it refused, in a line (empty when it answered `ok`). */
export function saidBy(run: HostRunResult): string {
  const envelope = envelopeOf(run);
  if (envelope) return envelope.ok ? '' : envelope.message || envelope.code || 'it failed';
  return failure(run) || 'it printed nothing to read';
}

/** A refusal that says the command line does not know `--<flag>` (an Orca older than the flag). */
export function unknownFlag(run: HostRunResult, flag: string): boolean {
  if (envelopeOf(run)?.ok) return false;
  const said = saidBy(run);
  return said.toLowerCase().includes(flag) && /unknown|not allowed|unexpected|invalid/i.test(said);
}

/** The longest pane key Orca takes (its hook listener's `MAX_PANE_KEY_LEN`). */
export const ORCA_PANE_KEY_MAX = 200;

/**
 * An Orca pane key (`ORCA_PANE_KEY`, a `worktree ps` row's `paneKey`): `<tab id>:<leaf>`, the tab id without `:`, the
 * leaf a UUID (or the number of an older Orca's pane); at most {@link ORCA_PANE_KEY_MAX} characters. `null` for
 * anything else.
 */
export function orcaPaneKey(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > ORCA_PANE_KEY_MAX) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*:(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|\d{1,12})$/.test(value) ? value : null;
}
