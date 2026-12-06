/**
 * Devin: `devin plugins install --local <folder>` installs a local plugin folder on this computer only (it is read from
 * there, so a new version of the folder is the update). An install assembles the managed folder
 * `<home>/agent-plugins/devin` and runs `devin plugins install --local -y <folder>` (`-y`: the trust prompt is the
 * person's click); an update replaces the folder; an uninstall runs `devin plugins remove open-artifacts --local -y`.
 *
 * Devin's `plugins` commands work only for a signed-in person: signed out, each exits 1 with "You must be logged in to
 * manage plugins. Run `devin auth login` first." (measured, Devin CLI 3000.16.11), which is `sign_in_first`. Where Devin
 * records a plugin is not known (nothing of it was readable without signing in), so the plugin is `recorded`: what the
 * ledger says the engine installed (`detection-recorded`), else not reported (`detection-unknown`). Whether an install
 * of the same folder again, or a removal of what is not installed, succeeds is not measured: "already installed" is
 * taken as installed and "not installed" as removed.
 */

import { join } from 'node:path';
import type { AgentsContext, ExecResult } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection } from '../driver.ts';
import { AgentsError } from '../errors.ts';
import { agentText, type AgentCode } from '../contract.ts';
import { PLUGIN_NAME } from '../files.ts';
import { readLedger } from '../ledger.ts';
import { engineStep, folderSource, pluginAt, prepareSteps, preparedFolder, runStep } from './shared.ts';

const TITLE = 'Devin';
const LOGIN = 'devin auth login';

const said = (run: ExecResult): string => [run.stdout, run.stderr, run.error].filter(Boolean).join('\n');

/** The signed-out refusal, else the step's failure unless what Devin said is `fine`. */
const checked =
  (label: AgentCode, fine: RegExp) =>
  (run: ExecResult, command: string): AgentsError | null => {
    if (run.code === 0) return null;
    const out = said(run);
    if (/logged in|auth login|sign(?:ed)? in/i.test(out)) return new AgentsError('sign_in_first', { title: TITLE, command: LOGIN }, `Run ${LOGIN} in a terminal, then run again.`);
    if (fine.test(out)) return null;
    return new AgentsError('step_failed', { label: agentText({ code: label }), command });
  };

function detect(ctx: AgentsContext): Detection {
  const detection = nothingFound();
  const record = readLedger(ctx).apps.devin;
  if (record?.method === 'cli' && record.path) {
    detection.current = pluginAt(record.path, 'plugin.json', folderSource(ctx, record.path, 'devin'));
    detection.notes.push({ code: 'detection-recorded', args: { title: TITLE } });
  } else {
    detection.notes.push({ code: 'detection-unknown', args: { title: TITLE } });
  }
  return detection;
}

export const devin: AgentDriver = {
  id: 'devin',
  title: TITLE,
  method: 'cli',
  program: 'devin',
  bundles: ['Devin.app'],
  configDir: (ctx) => join(ctx.userHome, '.config', 'devin'),
  wrapper: 'devin',
  prepare: { manifest: 'plugin.json' },
  recorded: true,
  byHand: true,
  detect,
  cli: {
    async install(io) {
      await io.run('step-plugin-install', ['plugins', 'install', '--local', '-y', io.plugin], { tolerate: true, check: checked('step-plugin-install', /already installed/i) });
    },
    async update() {
      // Devin reads the folder it was given, which was just replaced.
    },
    async uninstall(io) {
      const gone = /not installed|no (?:such |installed )?plugin|not found/i;
      await io.run('step-plugin-uninstall', ['plugins', 'remove', PLUGIN_NAME, '--local', '-y'], { tolerate: true, check: checked('step-plugin-uninstall', gone) });
    },
    async removeLegacy() {
      // The old name was never read from Devin's files: nothing is known to remove.
    },
  },
  next: { install: ['devin-new-session'], uninstall: ['devin-new-session'] },
  guide: (ctx, status) => {
    const prepared = preparedFolder(ctx, devin)!;
    return [
      ...engineStep(devin.id, status),
      { code: 'guide-devin-login', args: { command: LOGIN }, command: LOGIN },
      ...(status.actions.includes('prepare') ? prepareSteps(devin.id, prepared) : []),
      runStep(['devin', 'plugins', 'install', '--local', prepared.path], ctx.platform, prepared.path),
      { code: 'guide-devin-trust' },
    ];
  },
};
