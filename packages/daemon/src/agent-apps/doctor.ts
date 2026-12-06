/**
 * `open-artifacts doctor --harness <app>`'s `harness-plugin` check: the app's Open Artifacts plugin, as
 * `open-artifacts agents list` finds it, and the `agents` command that fixes it.
 */

import type { DoctorCheck } from '../doctor.ts';
import { agentText } from './contract.ts';
import { defaultContext } from './context.ts';
import { inspect } from './engine.ts';
import { driverOf } from './registry.ts';

export const AGENT_PLUGIN_CHECKS: readonly DoctorCheck[] = [
  {
    id: 'harness-plugin',
    title: 'Agent app plugin',
    applies: ({ harness }) => !!harness && !!driverOf(harness),
    run: async ({ harness, home, env }) => {
      const driver = driverOf(harness!)!;
      const ctx = defaultContext({ home, env });
      const { status } = await inspect(ctx, driver, { profiles: null });
      const { state, version, path } = status.plugin;
      const at = path ? ` (${path})` : '';
      const fixFor = (action: string): string =>
        status.method === 'guide' ? `See the steps: open-artifacts agents guide ${driver.id}` : status.actions.includes(action as never) ? `open-artifacts agents ${action} ${driver.id}` : status.notes.map(agentText).join(' ') || `open-artifacts agents list`;
      if (!status.app.found) return { status: 'n/a', message: `${status.title} was not found on this computer` };
      if (status.notes.some((note) => note.code === 'detection-unknown')) return { status: 'n/a', message: `Whether ${status.title} has the Open Artifacts plugin cannot be read from its files`, fix: `See the steps: open-artifacts agents guide ${driver.id}` };
      switch (state) {
        case 'current':
          return { status: 'ok', message: `${status.title}'s Open Artifacts plugin ${version}${at}` };
        case 'dev':
          return { status: 'ok', message: `${status.title}'s Open Artifacts plugin is a development link${at}` };
        case 'newer':
          return { status: 'ok', message: `${status.title}'s Open Artifacts plugin ${version} is newer than this runtime (${ctx.version})${at}` };
        case 'outdated':
          return { status: 'warn', message: `${status.title}'s Open Artifacts plugin ${version} is older than ${ctx.version}${at}`, fix: fixFor('update') };
        case 'legacy':
          return { status: 'warn', message: `${status.title} has the plugin under its old name (open-artifact ${version ?? '?'})${at}`, fix: fixFor('migrate') };
        case 'broken':
          return { status: 'warn', message: `${status.title}'s Open Artifacts plugin is broken: ${status.notes.map(agentText).join(' ')}`, fix: fixFor('repair') };
        default:
          return { status: 'warn', message: `${status.title} has no Open Artifacts plugin`, fix: fixFor('install') };
      }
    },
  },
];
