/**
 * OMP: its plugin is the npm package `omp-open-artifacts` (before 0.23, `omp-open-artifact`). An install or an update
 * runs `omp plugin install omp-open-artifacts@<version carried here>` (pinned, like Pi's); an uninstall `omp plugin
 * uninstall omp-open-artifacts`; the old name `omp plugin uninstall omp-open-artifact`.
 *
 * NOT MEASURED (OMP is not installed on the machine this was written on); read from OMP 19.4.6's source
 * (`@oh-my-pi/pi-coding-agent`): `plugin install <name>@<version>` is an npm install (a version after the `@` is never
 * taken for a marketplace), done with `bun install` in `~/.omp/plugins` (its `package.json` dependencies and
 * `node_modules/<name>`), replacing an older entry of the same package; `plugin uninstall` of a package that is not
 * installed exits 1 (tolerated). A `link:` or `file:` dependency (`omp plugin install ./plugins/omp`) is a link to a
 * folder elsewhere (`dev`). When OMP keeps its plugins elsewhere (its XDG folders), the plugin shows as not installed.
 */

import { join } from 'node:path';
import type { AgentsContext } from '../context.ts';
import { nothingFound, type AgentDriver, type Detection } from '../driver.ts';
import { dependencyAt, engineStep, runStep } from './shared.ts';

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

/** The package pinned to the version carried here. */
const pinned = (ctx: AgentsContext): string => `${PACKAGE}@${ctx.version}`;

export const omp: AgentDriver = {
  id: 'omp',
  title: 'OMP',
  method: 'cli',
  program: 'omp',
  configDir,
  installs: 'npm',
  byHand: true,
  detect,
  cli: {
    install: async (io) => void (await io.run('step-plugin-install', ['plugin', 'install', pinned(io.ctx)])),
    update: async (io) => void (await io.run('step-plugin-update', ['plugin', 'install', pinned(io.ctx)])),
    uninstall: async (io) => void (await io.run('step-plugin-uninstall', ['plugin', 'uninstall', PACKAGE], { tolerate: true })),
    removeLegacy: async (io) => void (await io.run('step-legacy-uninstall', ['plugin', 'uninstall', LEGACY_PACKAGE], { tolerate: true })),
    repair: async (io) => void (await io.run('step-plugin-install', ['plugin', 'install', pinned(io.ctx)])),
    async migrate(io) {
      await io.run('step-plugin-install', ['plugin', 'install', pinned(io.ctx)]);
      await io.run('step-legacy-uninstall', ['plugin', 'uninstall', LEGACY_PACKAGE], { tolerate: true });
    },
  },
  next: { install: ['omp-new-session'], uninstall: ['omp-new-session'], 'remove-legacy': ['omp-new-session'] },
  guide: (ctx, status) => {
    const { state, path } = status.plugin;
    if (state === 'dev') return [{ code: 'guide-dev-link', args: { path: path ?? '' }, ...(path ? { path } : {}) }];
    const steps: ReturnType<AgentDriver['guide']> = [...engineStep(omp.id, status)];
    if (state !== 'current' && state !== 'newer') steps.push(runStep(['omp', 'plugin', 'install', pinned(ctx)], ctx.platform));
    if (status.plugin.legacy || state === 'legacy') steps.push(runStep(['omp', 'plugin', 'uninstall', LEGACY_PACKAGE], ctx.platform));
    steps.push({ code: 'guide-restart-app', args: { title: status.title } });
    return steps;
  },
};
