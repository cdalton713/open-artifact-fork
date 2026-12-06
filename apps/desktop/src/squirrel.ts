// The Windows installer's events (Squirrel.Windows, `scripts/windows-distribution.ts`). Setup.exe installs the app
// under %LOCALAPPDATA%\OpenArtifacts\app-<version>\ and starts it once with `--squirrel-install <version>`, an update
// with `--squirrel-updated`, the uninstall with `--squirrel-uninstall`, and an old version with `--squirrel-obsolete`.
// The app answers each and quits, before anything else starts: it asks Squirrel's `Update.exe` (the folder above its
// own) for the Start menu and desktop shortcuts, or to remove them. `--squirrel-firstrun` (the start right after
// installing) is an ordinary start. Pure: `main.ts` runs what it returns.
import { win32 } from 'node:path';

const { basename, dirname, resolve } = win32;

/** What a start with `argv` (the arguments after the executable) is for Squirrel: `null` for an ordinary start. */
export function squirrelEvent(argv: readonly string[], platform: NodeJS.Platform = process.platform) {
  if (platform !== 'win32') return null;
  const event = /^--squirrel-(install|updated|uninstall|obsolete)$/.exec(argv[0] ?? '')?.[1];
  return (event as 'install' | 'updated' | 'uninstall' | 'obsolete' | undefined) ?? null;
}

/**
 * The `Update.exe` run that answers `event` (`null`: nothing to run, only quit). The shortcuts are named for the
 * executable, so they say "Open Artifacts".
 */
export function squirrelCommand(event: NonNullable<ReturnType<typeof squirrelEvent>>, execPath: string) {
  const update = resolve(dirname(execPath), '..', 'Update.exe');
  const exe = basename(execPath);
  if (event === 'install' || event === 'updated') return { program: update, args: [`--createShortcut=${exe}`] };
  if (event === 'uninstall') return { program: update, args: [`--removeShortcut=${exe}`] };
  return null;
}
