/**
 * OMP: its plugin is the npm package `omp-open-artifacts` (before 0.23, `omp-open-artifact`), installed with `omp plugin
 * install npm:omp-open-artifacts`, so this only detects it and gives the steps.
 *
 * INFERRED, not measured (OMP is not installed on the machine this was written on): its plugins are kept as the
 * dependencies of `~/.omp/plugins/package.json`, installed in `~/.omp/plugins/node_modules/<name>`; a `link:` or `file:`
 * dependency (`omp plugin install ./plugins/omp`) is a link to a folder elsewhere (`dev`). When OMP keeps them
 * elsewhere the plugin simply shows as not installed.
 */

import { join } from 'node:path';
import type { AgentsContext } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection } from '../driver.ts';
import { dependencyAt, runStep } from './shared.ts';

const PACKAGE = 'omp-open-artifacts';
const LEGACY_PACKAGE = 'omp-open-artifact';

const configDir = (ctx: AgentsContext): string => join(ctx.userHome, '.omp');

function detect(ctx: AgentsContext): Detection {
  const detection = nothingFound();
  const plugins = join(configDir(ctx), 'plugins');
  detection.current = dependencyAt(plugins, PACKAGE);
  detection.legacy = dependencyAt(plugins, LEGACY_PACKAGE);
  return detection;
}

export const omp: AgentDriver = {
  id: 'omp',
  title: 'OMP',
  method: 'guide',
  program: 'omp',
  configDir,
  detect,
  guide: (ctx, status) => {
    const { state, path } = status.plugin;
    if (state === 'dev') return [{ code: 'guide-dev-link', args: { path: path ?? '' }, ...(path ? { path } : {}) }];
    const steps: ReturnType<AgentDriver['guide']> = [];
    if (status.plugin.legacy || state === 'legacy') steps.push(runStep(['omp', 'plugin', 'uninstall', LEGACY_PACKAGE], ctx.platform));
    if (state === 'outdated') steps.push(runStep(['omp', 'plugin', 'upgrade'], ctx.platform));
    else if (state !== 'current' && state !== 'newer') steps.push(runStep(['omp', 'plugin', 'install', `npm:${PACKAGE}`], ctx.platform));
    steps.push({ code: 'guide-restart-app', args: { title: status.title } });
    return steps;
  },
};
