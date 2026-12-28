/**
 * Which of Orca's agents the plugin speaks for, and as which Open Artifacts harness.
 *
 * The daemon knows a session by `<harness>:<session>`: a Claude Code session in an Orca terminal is the same
 * `claude-code` session its own plugin's hooks registered, so the worker attaches it under that name, with the id
 * Orca's agent hooks read from the agent itself (`agents.list`'s `sessionId`). Agents that have a full adapter of
 * their own (Pi, OMP, OpenCode, Hermes) are never attached here: two adapters would answer for one session.
 */

/** Orca's agent kinds the plugin can take, and the harness each is. */
export const AGENT_HARNESS = Object.freeze({
  claude: 'claude-code',
  'claude-agent-teams': 'claude-code',
  codex: 'codex',
  cursor: 'cursor',
  copilot: 'copilot',
  antigravity: 'antigravity',
});

/** What the `agents` setting is when the person has not changed it. */
export const DEFAULT_AGENTS = 'claude,codex,cursor,copilot,antigravity';

/** Agents with an Open Artifacts adapter of their own: never attached, not even as `orca`. */
export const OWN_ADAPTER = new Set(['pi', 'omp', 'opencode', 'hermes']);

/** The harness of agents that have no Open Artifacts plugin, reached through an MCP server the person adds in Orca. */
export const OTHER_HARNESS = 'orca';

/** The agent kinds named in the `agents` setting (a comma- or space-separated list). */
export function agentKinds(setting) {
  const text = typeof setting === 'string' ? setting : DEFAULT_AGENTS;
  return new Set(
    text
      .split(/[\s,]+/)
      .map((kind) => kind.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * The harness an agent of this kind is attached as, or `null` when the plugin leaves it alone: a kind the `agents`
 * setting names and the plugin maps, else `orca` when `otherAgents` is on and the agent has no adapter of its own.
 */
export function harnessOf(kind, settings = {}) {
  if (!kind) return null;
  const agent = String(kind).toLowerCase();
  if (OWN_ADAPTER.has(agent)) return null;
  const mapped = AGENT_HARNESS[agent];
  if (mapped) return agentKinds(settings.agents).has(agent) || (agent === 'claude-agent-teams' && agentKinds(settings.agents).has('claude')) ? mapped : null;
  return settings.otherAgents === true ? OTHER_HARNESS : null;
}

/**
 * Where a `workspace.list` row runs: `local` (this computer), `ssh` (an SSH host), `runtime` (a paired Orca server, or
 * another host Orca reaches) or `wsl` (inside WSL, by its path). `hostId` is `local`, `ssh:…`, `runtime:…` or null (a
 * folder on this computer). `null` for no row.
 */
export function workspaceHost(row) {
  if (!row || typeof row !== 'object') return null;
  const path = typeof row.path === 'string' ? row.path.toLowerCase() : '';
  if (path.startsWith('\\\\wsl.localhost\\') || path.startsWith('\\\\wsl$\\') || path.startsWith('//wsl.localhost/')) return 'wsl';
  const host = row.hostId;
  if (host === null || host === undefined || host === 'local') return 'local';
  return String(host).startsWith('ssh:') ? 'ssh' : 'runtime';
}

/**
 * Whether a workspace runs on this computer: its agents reach this computer's daemon. One on an SSH host, a runtime
 * host (a paired Orca server) or inside WSL does not (Orca's plugin authoring guide gives this test).
 */
export function isLocalWorkspace(row) {
  if (!row || typeof row.path !== 'string' || !row.path) return false;
  return workspaceHost(row) === 'local';
}

/** The session status the daemon knows: `running` while the agent works, `idle` otherwise. */
export function sessionStatus(state) {
  return state === 'working' ? 'running' : 'idle';
}

/** The `wakeLine` setting when the person has not changed it: the daemon's own line (`orca.wakeLine`). */
export const DEFAULT_WAKE_LINE = 'Open Artifacts: new messages from an artifact page are waiting. Handle them.';

/**
 * The person's own line, for the daemon (which checks it: one line of printable text, at most 200 characters), or
 * `null` when they have not set one here.
 */
export function ownWakeLine(setting) {
  const line = typeof setting === 'string' ? setting.trim() : '';
  return line && line !== DEFAULT_WAKE_LINE ? line : null;
}
