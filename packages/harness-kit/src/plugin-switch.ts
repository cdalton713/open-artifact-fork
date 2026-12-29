/**
 * The switch that turns the Open Artifacts plugin off in one session of an agent app: `OPEN_ARTIFACTS_PLUGIN=off` in the
 * environment the app is started with. It is for an app that starts another agent app and gives it Open Artifacts itself
 * (through this kit): the person may have the agent app's own plugin installed, and its tools, which go to the person's
 * own library, would stand beside the app's.
 *
 * With it off, a plugin gives the session no tools, no comments and no prompt, and starts no daemon. Nothing is written
 * down: the person's next session has the plugin as before.
 */

/** The environment variable. */
export const PLUGIN_SWITCH = 'OPEN_ARTIFACTS_PLUGIN';

/** Whether the plugin is off here: `off`, `none`, `0` or `false`, as `OPEN_ARTIFACTS_BROWSER` reads them. */
export function pluginOff(env: Record<string, string | undefined> = process.env): boolean {
  return /^(none|off|0|false)$/i.test((env[PLUGIN_SWITCH] ?? '').trim());
}
