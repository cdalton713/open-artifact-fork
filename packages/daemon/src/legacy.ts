/**
 * Names on disk from before 0.23, when Open Artifacts was "Open Artifact", that the daemon still reads. The new names
 * are the only ones it writes (except into a file that only has the old name, which stays where it is); these go away
 * once no install uses them. The home folder, the person's Open Artifacts folder and the environment variables are in
 * `@openartifactsai/harness-kit/legacy`, shared with the apps.
 */

import { existsSync } from 'node:fs';
import { join, win32 } from 'node:path';

/**
 * A project's settings file before 0.23. Repositories keep it (it is checked in): it is read when the project has no
 * `.agents/open-artifacts/settings.json`, and `config set --project` writes to it then, never moving a file in a
 * person's repository.
 */
export const LEGACY_PROJECT_SETTINGS_FILE = '.agents/open-artifact/settings.json';

/** The marker of a project's folder under the Open Artifacts folder before 0.23: folders made then carry it. */
export const LEGACY_HOME_PROJECT_MARKER = '.open-artifact-project.json';

/** The machine policy file before 0.23, which an administrator may have placed and not moved. */
export function legacyMachinePolicyFile(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return '/Library/Application Support/Open Artifact/policy.json';
  if (platform === 'win32') return win32.join(env.ProgramData || 'C:\\ProgramData', 'Open Artifact', 'policy.json');
  return '/etc/open-artifact/policy.json';
}

/** `file`, unless it is missing and `legacy` (its name before 0.23) is there. */
export function newOrLegacy(file: string, legacy: string): string {
  return !existsSync(file) && existsSync(legacy) ? legacy : file;
}

/** The project settings file in `dir`: the new name when it is there, else the old one when that is, else `null`. */
export function projectSettingsFileIn(dir: string, newName: string, isFile: (path: string) => boolean): string | null {
  const file = join(dir, newName);
  if (isFile(file)) return file;
  const legacy = join(dir, LEGACY_PROJECT_SETTINGS_FILE);
  return isFile(legacy) ? legacy : null;
}
