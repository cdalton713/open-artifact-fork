/**
 * `--sandbox <dir>`: an instance of Open Artifacts of its own, kept whole in one folder, for trying a type or a change
 * without touching the person's library. Every command given the flag works against that instance: its daemon, its
 * artifacts, its types.
 *
 * What it moves, all under `dir`:
 *  - `home/`: the instance's own home (its daemon, library, settings, installed types);
 *  - `type-servers/`: where the built-in types' servers keep their files;
 *  - `workspace/`: where new artifacts go when nothing says otherwise;
 *  - `types/`: the types being tried (`--types <dir>` names another folder, such as a type's own source).
 * And what it turns off: no page opens in a browser or in the desktop app by itself, and no statistics are counted.
 * The flag wins over the same settings in the environment: an instance that were only partly its own would write
 * into the person's.
 */

import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** The folders of a sandbox in `dir`. */
export const sandboxDirs = (dir: string): { home: string; typeServers: string; workspace: string; types: string } => ({
  home: join(dir, 'home'),
  typeServers: join(dir, 'type-servers'),
  workspace: join(dir, 'workspace'),
  types: join(dir, 'types'),
});

/** The environment of a sandbox in `dir` (absolute): what to set, and what to take out (`undefined`). */
export function sandboxEnv(dir: string, types?: string): Record<string, string | undefined> {
  const at = sandboxDirs(dir);
  return {
    OPEN_ARTIFACTS_HOME: at.home,
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: at.typeServers,
    OPEN_ARTIFACTS_HOME_WORKSPACE: at.workspace,
    OPEN_ARTIFACTS_USER_TYPES: types ? resolve(types) : at.types,
    // Its installed types are in its home, and no other folder adds types to it.
    OPEN_ARTIFACTS_INSTALLED_TYPES: undefined,
    OPEN_ARTIFACTS_EXTRA_TYPES: undefined,
    OPEN_ARTIFACTS_BROWSER: 'none',
    OPEN_ARTIFACTS_DESKTOP_LAUNCH: 'off',
    OPEN_ARTIFACTS_STATISTICS: 'off',
  };
}

/** Makes the sandbox's folders and puts its environment in `env` (this process's, which a daemon it starts inherits). */
export function useSandbox(dir: string, types?: string, env: NodeJS.ProcessEnv = process.env): void {
  const at = sandboxDirs(dir);
  for (const folder of [at.home, at.typeServers, at.workspace, ...(types ? [] : [at.types])]) mkdirSync(folder, { recursive: true });
  for (const [name, value] of Object.entries(sandboxEnv(dir, types))) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
}
