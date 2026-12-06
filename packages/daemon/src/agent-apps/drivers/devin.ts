/**
 * Devin: `devin plugins install --local <folder>` links a local plugin folder (it is read from there, so a new version of
 * the folder is the update). The engine gives the steps and, with `agents prepare`, the folder: `<home>/agent-plugins/devin`.
 *
 * Where Devin records a local plugin is not known: its `plugins` commands work only for a signed-in person, and
 * nothing of its own was readable without one. So this only says whether Devin is here (its command line, `Devin.app`,
 * `~/.config/devin`), never whether the plugin is installed: `detection-unknown` says so.
 */

import { join } from 'node:path';
import { nothingFound, type AgentDriver } from '../driver.ts';
import { prepareSteps, preparedFolder, runStep } from './shared.ts';

const TITLE = 'Devin';

export const devin: AgentDriver = {
  id: 'devin',
  title: TITLE,
  method: 'guide',
  program: 'devin',
  bundles: ['Devin.app'],
  configDir: (ctx) => join(ctx.userHome, '.config', 'devin'),
  wrapper: 'devin',
  prepare: { manifest: 'plugin.json' },
  detect: () => {
    const detection = nothingFound();
    detection.notes.push({ code: 'detection-unknown', args: { title: TITLE } });
    return detection;
  },
  guide: (ctx) => {
    const prepared = preparedFolder(ctx, devin)!;
    const login = 'devin auth login';
    return [
      { code: 'guide-devin-login', args: { command: login }, command: login },
      ...prepareSteps(devin.id, prepared),
      runStep(['devin', 'plugins', 'install', '--local', prepared.path], ctx.platform, prepared.path),
      { code: 'guide-devin-trust' },
    ];
  },
};
