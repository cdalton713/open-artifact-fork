/**
 * What `open-artifacts agents … --json` prints: the one contract between the `agents` engine and whatever shows it
 * (Open Artifacts Desktop's "Agent plugins" page). Every sentence a person reads is a `code` with its `args`;
 * the command line words them in English ({@link AGENT_CODES}), Desktop in its own words. Import or mirror these types;
 * a field is only ever added.
 *
 *   agents list --json                      AgentsReport
 *   agents install|update|… <app> --json    AgentsActionResult
 *   agents prepare <app> --json             AgentsActionResult (the plugin folder a guide app is given, in the managed folder)
 *   agents update --all --json              AgentsBatchResult
 *   agents guide <app> --json               AgentGuide
 *   agents skill list --json                AgentSkillsReport
 *   agents skill install|update|remove      AgentsActionResult (with `skill`)
 */

/** How an app's plugin is installed: its own command line, a folder copied into its plugin folder, or by the person. */
export type AgentMethod = 'cli' | 'copy' | 'guide';

/** Where the installed plugin is, compared with the one this runtime carries (`AgentsReport.version`). */
export type AgentPluginState =
  /** Not installed. */
  | 'absent'
  /** The same version as the one carried here. */
  | 'current'
  /** Older than the one carried here: `update`. */
  | 'outdated'
  /** Newer than the one carried here (this runtime is older): nothing to do here. */
  | 'newer'
  /** Only the copy under the name before 0.23 (`open-artifact`): `migrate`. */
  | 'legacy'
  /** Registered, but its folder is gone, its manifest unreadable, or it points at a marketplace that is not there: `repair`. */
  | 'broken'
  /** A link (a symbolic link, or a `link:` dependency) to a folder elsewhere: never changed here. */
  | 'dev';

/** Where the installed plugin came from. */
export type AgentPluginSource =
  /** This engine installed it, from `<home>/agent-plugins/`. */
  | 'managed'
  /** Another local folder (a checkout's `dist/plugins`, an unpacked release). */
  | 'directory'
  | 'git'
  | 'npm'
  /** A folder copied into the app's plugin folder by hand. */
  | 'copy'
  | 'unknown';

/** What can be done to an app's plugin. */
export type AgentAction = 'install' | 'update' | 'uninstall' | 'migrate' | 'repair' | 'guide' | 'remove-legacy' | 'prepare';

/** A sentence for a person: a code from {@link AGENT_CODES} and its arguments. */
export interface AgentMessage {
  code: AgentCode;
  args?: Record<string, string>;
}

/** `agents list --json`. */
export interface AgentsReport {
  /** The plugin version this runtime carries (and installs). */
  version: string;
  /** The `node` agent apps run the plugins with, found the way the apps' own commands are (`ok`: 22.18 or newer). */
  node: { path: string | null; version: string | null; ok: boolean };
  apps: AgentAppStatus[];
  skills: SkillInstall[];
  /** Folders a whole copy of the skill can go to (`agents skill install --global --dir <dir>`); the first is the default. */
  skillTargets: AgentSkillTarget[];
  /** How many of `skills` are older than the version carried here (`outdated` or `legacy`): `agents skill update`. */
  skillUpdates: number;
  /** A server entry an MCP client can be given (the global skill's command line), or `null` before it is installed. */
  mcp: AgentMcpSnippet | null;
}

/** One app. */
export interface AgentAppStatus {
  /** The harness profile's name (`claude-code`, `codex`, …). */
  id: string;
  title: string;
  method: AgentMethod;
  app: {
    found: boolean;
    /** What it was found by: its command line, its `.app`, or its configuration folder. */
    by: 'cli' | 'bundle' | 'config' | null;
    /** Its command line (absolute), when found. */
    cli: string | null;
    /** Its `.app` (macOS), when found. */
    bundle: string | null;
  };
  plugin: {
    state: AgentPluginState;
    version: string | null;
    /** The folder the app runs the plugin from. */
    path: string | null;
    source: AgentPluginSource | null;
    /** The install under the name before 0.23, when there is one (beside a current one, or alone). */
    legacy: { version: string | null; path: string | null } | null;
  };
  /**
   * The actions offered, the first the main one; empty when nothing can be done here. An app that can also be set up by
   * hand offers `guide` after the actions that change something (and `prepare` after it when its steps need a folder).
   */
  actions: AgentAction[];
  notes: AgentMessage[];
}

/** A copy of the skill in a skills folder. */
export interface SkillInstall {
  /** The skill's folder (`…/skills/open-artifacts`). */
  path: string;
  /** `full`: the whole skill with its runtime; `light`: only a SKILL.md whose commands run the global copy. */
  form: 'full' | 'light';
  scope: 'global' | 'project';
  version: string | null;
  state: 'current' | 'outdated' | 'newer' | 'legacy' | 'dev';
  /** Installed by this engine (`installs.json` lists it). */
  managed: boolean;
  /** `path` as `~/…` when it is under the home folder. */
  display: string;
  /** A project copy's project: its folder (and as `~/…`), and the skills folder in it the copy is under (`.agents/skills`). */
  project: { dir: string; display: string; subdir: string } | null;
  /**
   * A project copy's other skills folders in the project (`/`-separated, `.claude/skills`) whose `open-artifacts` is a
   * link to it now (`agents skill install --link`): the agents that read them read this copy. Absent when there are none.
   */
  links?: string[];
}

/** A folder the global skill can go to. */
export interface AgentSkillTarget {
  /** `default`, or the harness profile that names the folder (`skillsDir`). */
  id: string;
  dir: string;
  label: string;
  /** `dir` as `~/…` when it is under the home folder. */
  display: string;
  /** The agent the folder belongs to (`null`: `~/.agents/skills`, read by many). */
  title: string | null;
  /** The copy of the skill in it, as its index in `skills` (the current name's, else the old name's), or `null`. */
  skill: number | null;
}

/** What an MCP client is given to run Open Artifacts. */
export interface AgentMcpSnippet {
  command: string;
  args: string[];
  /** The same as a `mcpServers` entry, ready to paste. */
  json: string;
}

/** One thing an action did. */
export interface AgentStep {
  /** A step code from {@link AGENT_CODES} (`step-…`). */
  label: AgentCode;
  /** The command run, as one line to copy (`null`: a file operation of the engine's own). */
  command: string | null;
  /** Its exit code (`null`: it did not run to an end, or a file operation; 0 for a file operation that worked). */
  code: number | null;
  /** The end of what it printed (or the error). */
  tail: string;
}

/** `agents install | update | uninstall | migrate | repair | remove-legacy <app> --json`, and the skill actions. */
export interface AgentsActionResult {
  /** Whether it is done, as the app was found afterwards (not as the commands' exit codes said). */
  ok: boolean;
  /** The app as found after the action (`null` for a skill action, or an app that is not known). */
  app: AgentAppStatus | null;
  steps: AgentStep[];
  /** What the person still has to do. */
  next: AgentMessage[];
  error?: { code: AgentCode; message: string };
  /** A skill action's skill as found afterwards (`null` once removed). */
  skill?: SkillInstall | null;
}

/** `agents update --all --json`. */
export interface AgentsBatchResult {
  ok: boolean;
  results: AgentsActionResult[];
}

/** `agents guide <app> --json`: what the person does in the app, step by step. */
export interface AgentGuide {
  steps: Array<{ code: AgentCode; args?: Record<string, string>; command?: string; path?: string }>;
}

/** `agents skill list --json`. */
export interface AgentSkillsReport {
  skills: SkillInstall[];
  skillTargets: AgentSkillTarget[];
  skillUpdates: number;
  mcp: AgentMcpSnippet | null;
}

/**
 * Every code the engine says, with what it means in English (the command line's own words; `{name}` is an argument).
 * Notes describe an app's plugin (`AgentAppStatus.notes`), next steps what the person does after an action
 * (`AgentsActionResult.next`), guide steps an app's manual install (`AgentGuide.steps`), step labels what an action ran
 * (`AgentStep.label`), and errors why an action stopped (`AgentsActionResult.error.code`).
 */
export const AGENT_CODES = {
  // ---- notes
  'daemon-in-use': 'The Open Artifacts daemon runs from {path}: changing this plugin restarts it (connected apps reconnect).',
  'replaces-other-source': 'The plugin here came from {path} ({source}): installing replaces it with the one Open Artifacts carries.',
  'legacy-also-installed': 'The plugin under its old name (open-artifact {version}) is installed too: remove it.',
  'legacy-leftover': 'Only a registration of the old name is left ({what} at {path}): remove it.',
  'legacy-dangling': 'The old name (open-artifact) is still enabled, but its folder is gone.',
  'cli-not-found': 'Its command line ({program}) was not found, so nothing can be changed here.',
  'app-not-found': '{title} was not found on this computer.',
  disabled: 'The plugin is installed but turned off in the app.',
  'broken-folder-missing': 'The plugin is registered, but its folder {path} is gone.',
  'broken-manifest-unreadable': 'The plugin manifest {path} cannot be read.',
  'broken-version-mismatch': 'The plugin says {manifest} but its runtime is {runtime}.',
  'broken-marketplace-missing': 'The plugin comes from the marketplace {name}, which is not registered.',
  'foreign-folder': '{path} holds a plugin named {name}, not Open Artifacts: it is left alone.',
  'dev-link': 'A link to {path}: update it where it points.',
  'newer-than-here': 'Version {version} is newer than the one here ({here}): update Open Artifacts.',
  'guide-only': 'This app installs its plugin itself: see the steps.',
  'runtime-incomplete': 'This Open Artifacts has no plugin files to install from ({path}).',
  'detection-unknown': 'Whether {title} has the plugin cannot be read from its files: check in the app.',
  'detection-recorded': 'Shown as Open Artifacts installed it: whether {title} still has the plugin cannot be read from its files.',
  // ---- next steps
  'claude-reload': 'In Claude Code, run /reload-plugins or start a new session.',
  'codex-restart': 'Restart Codex.',
  'codex-approve-hooks': 'In Codex, approve the plugin hooks in /hooks (needed after every update).',
  'copilot-new-session': 'Start a new Copilot CLI session, or run /restart.',
  'grok-new-session': 'Start a new Grok Build session.',
  'cursor-reload': 'In Cursor, run Developer: Reload Window.',
  'antigravity-restart': 'Restart Antigravity.',
  'antigravity-allow-tools': 'The first Open Artifacts tool call asks for permission in Antigravity once.',
  'hermes-restart': 'Restart Hermes Agent (hermes gateway restart for the gateway), or start a new session.',
  'hermes-grant-model': 'To let pages ask for a model by name, run hermes plugins enable open-artifacts in a terminal and grant llm.model_override.',
  'devin-new-session': 'Start a new Devin session.',
  'pi-reload': 'In Pi, run /reload or start a new session.',
  'omp-new-session': 'Start a new OMP session.',
  'dsh-restart': 'If DeepSeek Harness is open, quit it and open it again.',
  'dsh-profile-restart': 'If dsh {profile} is running, stop it and start it again.',
  'legacy-left': 'The old name was not fully removed: {what} is left at {path}.',
  'remove-by-hand': 'Remove it yourself: {command}',
  'daemon-restarted': 'The Open Artifacts daemon was restarted; connected apps reconnect.',
  'install-global-first': 'The project copy runs the global copy at {path}.',
  'prepared-follow-guide': 'The plugin folder is ready at {path}: follow the steps ({command}).',
  // ---- guide steps
  'guide-use-install': 'Or let Open Artifacts do it: {command}',
  'guide-run': 'Run: {command}',
  'guide-copy-folder': 'Copy the folder {from} to {to}.',
  'guide-dsh-open-plugins': 'In DeepSeek Harness, open Plugins.',
  'guide-dsh-add-plugin': 'Choose Add plugin and enter {package}.',
  'guide-dsh-update-plugin': 'Update {package} in DeepSeek Harness’s Plugins.',
  'guide-dsh-remove-legacy': 'Remove {package} (the old name) in DeepSeek Harness’s Plugins.',
  'guide-dsh-cli': 'For dsh on the command line (its web profile), run instead: {command}',
  'guide-dsh-npx': 'Without dsh installed (pnpm is needed): {command}',
  'guide-dev-link': 'This is a development link to {path}: build and update it there.',
  'guide-restart-app': 'Restart {title}.',
  'guide-prepare': 'Prepare the plugin folder: {command}',
  'guide-devin-login': 'If Devin asks you to sign in, run: {command}',
  'guide-devin-trust': 'Devin lists what the plugin adds and asks you to trust it: confirm.',
  'guide-orca-add-plugin': 'In Orca, open Settings, then Plugins, add {source} and approve it.',
  'guide-orca-update-plugin': 'In Orca, open Settings, then Plugins, and update {plugin}.',
  'guide-orca-running': 'Or, with Orca running, use its command line:',
  'guide-orca-approve': 'Orca prints a fingerprint: run the same command again with --approve <fingerprint>.',
  'guide-orca-remove-legacy': 'Remove {plugin} (the old name) in Orca’s Settings, Plugins, or run: {command}',
  'guide-zcode-add-marketplace': 'In ZCode, open Plugin Marketplace and add the folder {path} as a marketplace.',
  'guide-zcode-install': 'Install Open Artifacts from the marketplace listing.',
  'guide-zcode-grant': 'When ZCode asks to authorize sessions.write, allow it (declining keeps everything else working).',
  // ---- step labels
  'step-assemble': 'Assemble the plugin folder.',
  'step-swap': 'Put the new plugin folder in place.',
  'step-marketplace-file': 'Write the marketplace file.',
  'step-marketplace-add': 'Register the marketplace with the app.',
  'step-marketplace-remove': 'Remove the marketplace from the app.',
  'step-plugin-install': 'Install the plugin with the app.',
  'step-plugin-update': 'Update the plugin with the app.',
  'step-plugin-uninstall': 'Uninstall the plugin with the app.',
  'step-legacy-uninstall': 'Uninstall the old name with the app.',
  'step-legacy-marketplace-remove': 'Remove the old marketplace from the app.',
  'step-remove-folder': 'Remove the plugin folder.',
  'step-remove-legacy-folder': 'Remove the old plugin folder.',
  'step-link-plugin': 'Link the plugin folder into the app’s plugins.',
  'step-unlink-plugin': 'Remove the plugin’s link from the app’s plugins.',
  'step-plugin-enable': 'Turn the plugin on in the app.',
  'step-plugin-disable': 'Turn the plugin off in the app.',
  'step-plugin-config': 'Set the plugin’s options in the app.',
  'step-legacy-disable': 'Turn the old name off in the app.',
  'step-remove-skill': 'Remove the skill the app was given.',
  'step-remove-legacy-skill': 'Remove the skill under the old name.',
  'step-write-skill': 'Write the skill.',
  'step-link-skill': 'Link the skill from another skills folder.',
  'step-remove-link': 'Remove the links to the skill.',
  'step-daemon-stop': 'Stop the Open Artifacts daemon.',
  'step-daemon-ensure': 'Start the Open Artifacts daemon again.',
  'step-verify': 'Check the app again.',
  // ---- errors
  unknown_app: 'No app is called {app}.',
  not_available: '{action} is not offered for {title} now ({state}).',
  needs_replace: 'The plugin here came from {path}: run again with --replace to replace it with the one Open Artifacts carries.',
  daemon_in_use: 'The Open Artifacts daemon runs from {path}: run again with --restart-daemon to stop it, change the plugin and start it again.',
  dev_install: '{path} is a link to a folder elsewhere: it is never changed here.',
  foreign_folder: '{path} is not an Open Artifacts plugin or skill: it is left alone.',
  cli_not_found: 'The command line {program} was not found.',
  runtime_incomplete: 'This Open Artifacts carries no plugin files ({path}); rebuild or reinstall it.',
  step_failed: 'A step failed: {label} ({command}).',
  verify_failed: 'The commands ran, but the app does not show the expected result.',
  copy_failed: 'Copying the plugin folder failed.',
  skill_not_found: 'No Open Artifacts skill is at {path}.',
  invalid_argument: 'The arguments are not right: {message}.',
  sign_in_first: 'Sign in to {title} first ({command}), then run again.',
  app_not_running: '{title} is not running: open it, then run again.',
  dsh_desktop_profile: 'Only {title}’s own command line changes its desktop profile, and it was not found.',
  needs_approval: '{title} asks you to approve what the plugin may do ({access}): run again with --approve {fingerprint}.',
} as const;

/** A code the engine says. */
export type AgentCode = keyof typeof AGENT_CODES;

/** The English sentence for a message. */
export function agentText(message: AgentMessage): string {
  const template: string = AGENT_CODES[message.code] ?? message.code;
  return template.replace(/\{(\w+)\}/g, (whole, key: string) => message.args?.[key] ?? whole);
}
