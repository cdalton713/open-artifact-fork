/**
 * What an app's driver is: everything the engine knows about one agent app, in one file per app (`drivers/`). The
 * engine (`engine.ts`) finds the app, asks the driver what is installed, works out the state and the actions, and runs
 * the driver's steps; the driver never decides whether an action worked: the engine detects again.
 *
 * Detection only reads files: never the app's command line (the list must be quick and change nothing). The steps run
 * the app's own command line (method `cli`); the engine itself copies a folder into the app's plugin folder (method
 * `copy`); a `guide` app only gets its steps.
 */

import type { AgentAction, AgentAppStatus, AgentCode, AgentGuide, AgentMessage, AgentMethod, AgentPluginSource } from './contract.ts';
import type { AgentsContext, ExecResult } from './context.ts';
import type { PluginFolder } from './files.ts';

/** One install of the plugin, as the app's files show it. */
export interface FoundPlugin {
  version: string | null;
  /** The folder the app runs it from (or, for a registration whose plugin is gone, where it pointed). */
  path: string | null;
  source: AgentPluginSource;
  /** A link to a folder elsewhere (a symbolic link, a `link:` dependency): never changed. */
  dev?: boolean;
  /** Why it is broken, when it is. */
  problem?: AgentMessage;
  /** Installed but turned off in the app. */
  disabled?: boolean;
  /** Only a registration is left (a marketplace with no plugin): `what` it is and where it points. */
  leftover?: { what: string; path: string };
  /** Enabled in the app, but its folder or its plugin there is gone. */
  dangling?: boolean;
  /** The folder holds another plugin (its manifest names it): never changed. */
  foreign?: { path: string; name: string };
}

/** What a driver found. */
export interface Detection {
  /** The plugin under its name, `open-artifacts`. */
  current: FoundPlugin | null;
  /** The plugin under its name before 0.23, `open-artifact`. */
  legacy: FoundPlugin | null;
  /** A registration of the name that points at a folder other than the managed one (an install replaces it). */
  conflict: { path: string; source: AgentPluginSource } | null;
  /** More folders the app may run the plugin from (its caches): the daemon may run from one. */
  folders: string[];
  notes: AgentMessage[];
}

/** An empty detection. */
export const nothingFound = (): Detection => ({ current: null, legacy: null, conflict: null, folders: [], notes: [] });

/** What a step of a `cli` driver is given. */
export interface StepIo {
  ctx: AgentsContext;
  /** The app's command line (absolute). */
  cli: string;
  /** `<home>/agent-plugins`: the marketplace folder the app is pointed at. */
  managed: string;
  /** `<home>/agent-plugins/<wrapper>`: the plugin folder there. */
  plugin: string;
  /** The person agreed to replace an install from elsewhere (`--replace`). */
  replace: boolean;
  /** What was found before the action. */
  before: Detection;
  /**
   * Runs the app's command line with `args`, recorded as a step labelled `label`. Unless `tolerate`, an exit code
   * other than 0 stops the action (`step_failed`); a tolerated one goes on, and detection decides.
   */
  run(label: AgentCode, args: string[], options?: { tolerate?: boolean }): Promise<ExecResult>;
}

/** The steps of a `cli` driver. */
export interface CliSteps {
  /** Registers the managed marketplace and installs the plugin (the managed folder is ready). */
  install(io: StepIo): Promise<void>;
  /** Brings the installed plugin to the managed folder's version (the managed folder has just been replaced). */
  update(io: StepIo): Promise<void>;
  /** Uninstalls the plugin and removes the managed marketplace (every step tolerated: detection decides). */
  uninstall(io: StepIo): Promise<void>;
  /** Uninstalls the plugin under its old name and its old marketplace (tolerated: best effort). */
  removeLegacy(io: StepIo): Promise<void>;
}

/** Where a `copy` driver's plugin goes. */
export interface CopyTarget {
  /** The plugin folder (`…/open-artifacts`). */
  target(ctx: AgentsContext): string;
  /** The folder under the old name (`…/open-artifact`). */
  legacyTarget(ctx: AgentsContext): string;
  /** The manifest inside a plugin folder (`.cursor-plugin/plugin.json`). */
  manifest: string;
}

/** A `guide` app whose manual install needs a local plugin folder: `prepare` assembles it in the managed folder. */
export interface PrepareTarget {
  /** The manifest inside the folder (`plugin.json`, `plugin.yaml`). */
  manifest: string;
  /** Reads the folder's manifest and runtime version when the manifest is not JSON. */
  read?(dir: string): PluginFolder;
}

/** One agent app. */
export interface AgentDriver {
  /** Its harness profile's name. */
  id: string;
  /** Its name when no profile gives one. */
  title: string;
  method: AgentMethod;
  /** Its command line's name (looked for as `programs.ts` says). */
  program?: string;
  /** Where its command line may be besides PATH (inside its `.app`). */
  programPlaces?(ctx: AgentsContext): string[];
  /** Its `.app` names (macOS). */
  bundles?: string[];
  /** Its own configuration folder: there, the app is (or was) used here (`null`: not known on this platform). */
  configDir(ctx: AgentsContext): string | null;
  /** Its plugin's wrapper in `vendor/agent-plugins/` (methods `cli` and `copy`, and a `guide` app that needs a folder). */
  wrapper?: string;
  /** A `guide` app that is given its plugin folder in the managed folder (`agents prepare`); needs a `wrapper`. */
  prepare?: PrepareTarget;
  /** The marketplace files (in `vendor/agent-plugins/marketplace/`) its marketplace folder needs. */
  marketplaceFiles?: string[];
  detect(ctx: AgentsContext): Detection;
  cli?: CliSteps;
  copy?: CopyTarget;
  /** What the person does after an action that worked (`install` also stands for update, repair and migrate). */
  next?: Partial<Record<AgentAction, AgentCode[]>>;
  /** The steps to do it by hand. */
  guide(ctx: AgentsContext, status: AgentAppStatus): AgentGuide['steps'];
}
