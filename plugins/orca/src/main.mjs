/**
 * The worker Orca starts (`main` in `orca-plugin.json`): its default export is `activate(orca)`.
 *
 * Orca keeps it running while the plugin is enabled, because the plugin has a status bar item. It loads this file as
 * it is, with no dependencies, so `node scripts/build-plugins.mjs` bundles it, with `@openartifactsai/harness-kit`, into
 * `dist/main.mjs`; in the repository it imports the kit from the workspace.
 */

import { api, createHarness, ensureDaemon, readDaemon } from '@openartifactsai/harness-kit';
import { findCli, runCli } from './cli.mjs';
import { createWorker } from './worker.mjs';

let worker = null;

export default async function activate(orca) {
  let cliPath = '';
  try {
    cliPath = (await orca.host.call('settings.get', {}))?.settings?.cliPath ?? '';
  } catch {
    // the defaults
  }
  const bin = findCli({ setting: cliPath });
  orca.log(`open-artifacts: ${bin ? `Orca's command line: ${bin}` : "Orca's command line was not found: pages open in the system browser"}`);
  worker = createWorker(orca, {
    createHarness,
    ensureDaemon,
    readDaemon,
    api,
    runCli: bin ? (args) => runCli(bin, args) : null,
    cli: bin,
  });
  worker.activate();
}

export async function deactivate() {
  await worker?.deactivate();
  worker = null;
}
