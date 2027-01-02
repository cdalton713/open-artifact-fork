/**
 * Gemini for macOS runs local MCP connectors. A managed install consists of the light plugin in the Open Artifacts
 * home and the connector whose command runs that plugin. Detection only reads the store. An explicit action saves
 * the connector with Core Data after the folder swap, then the engine checks both parts from disk.
 */

import { createHash, randomBytes } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { TOOL_DEFINITIONS } from '@openartifactsai/protocol';
import type { AgentAction, AgentGuide, AgentMessage } from '../contract.ts';
import type { AgentsContext } from '../context.ts';
import type { AgentDriver, Detection } from '../driver.ts';
import { AgentsError } from '../errors.ts';
import { PLUGIN_NAME, PLUGIN_SKILL, present, record } from '../files.ts';
import { copyDriver } from './copy.ts';
import { CHANGE_GEMINI_CONNECTOR } from './gemini-store.ts';
import { pluginAt } from './shared.ts';

/** Where the app keeps its files (macOS). */
const SUPPORT = join('Library', 'Application Support', 'com.google.GeminiMacOS');
/** Its store of the MCP servers a person added, inside {@link SUPPORT}. */
const STORE = join('Data', 'custom-local-mcp-servers.store');
/** The folder the plugin folder goes in, inside the Open Artifacts home. */
const PLUGINS = 'gemini';
/** The script Gemini runs, inside the plugin folder. */
export const GEMINI_SCRIPT = 'mcp.sh';

/** One MCP server a person added to Gemini, as its store keeps it. */
export interface GeminiServer {
  id: string;
  name: string;
  /** The whole command line. */
  command: string;
  /** The file and network permissions Gemini grants its full-access local MCP servers. */
  fullAccess: boolean | null;
  hasTools: boolean;
}

/** The app's support folder (`null`: not macOS, where it is not looked for). */
const supportOf = (ctx: AgentsContext): string | null => (ctx.platform === 'darwin' ? join(ctx.userHome, SUPPORT) : null);

/** Where the plugin folder goes. */
const pluginsOf = (ctx: AgentsContext): string => join(ctx.home, PLUGINS);

/** The line to give Gemini: `/bin/sh <home>/gemini/open-artifacts/mcp.sh`. */
export const geminiCommand = (ctx: AgentsContext): string => `/bin/sh ${join(pluginsOf(ctx), PLUGIN_NAME, GEMINI_SCRIPT)}`;

/** `node:sqlite`, loaded only when there is a store to read, without the warning older Node versions print for it. */
function sqlite(): typeof import('node:sqlite') | null {
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (/sqlite/i.test(String(warning instanceof Error ? warning.message : warning))) return;
    (emit as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  } catch {
    return null;
  } finally {
    process.emitWarning = emit;
  }
}

/** The text of a column SQLite gives as text or bytes. */
function textOf(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8');
  return null;
}

const ACCESS = { allowAllFileReads: true, allowAllFileWrites: true, allowAllFileExecutes: true, allowNetwork: true };

function hasTools(value: unknown): boolean {
  try {
    const operations: unknown = JSON.parse(textOf(value) ?? 'null');
    if (!Array.isArray(operations)) return false;
    return TOOL_DEFINITIONS.every(({ name }) => {
      const schema = operations.find((op) => op?.name === name)?.inputSchemaJSON;
      return typeof schema === 'string' && JSON.parse(Buffer.from(schema, 'base64').toString('utf8'))?.type === 'object';
    });
  } catch {
    return false;
  }
}

function fullAccessOf(value: unknown): boolean | null {
  const json = textOf(value);
  if (!json) return null;
  try {
    const config = record(JSON.parse(json));
    return config && Object.keys(ACCESS).every((key) => config[key] === true);
  } catch {
    return null;
  }
}

/**
 * The MCP servers a person added to Gemini (not the ones it brings, `ZISBUNDLED`), read from its store, read-only: none
 * when there is no store (Gemini keeps none yet); `null` when it cannot be read, or on a system Gemini is not made for.
 */
export function geminiServers(ctx: AgentsContext): GeminiServer[] | null {
  const support = supportOf(ctx);
  if (!support) return null;
  const file = join(support, STORE);
  let db: import('node:sqlite').DatabaseSync | null = null;
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return [];
    if (!stat.isFile()) return null;
    const sql = sqlite();
    if (!sql) return null;
    db = new sql.DatabaseSync(file, { readOnly: true });
    const rows = db.prepare('SELECT ZID, ZNAME, ZCOMMAND, ZSANDBOXCONFIGDATA, ZSUPPORTEDOPERATIONSDATA FROM ZPERSISTENTCUSTOMLOCALMCPSERVER WHERE ZISBUNDLED IS NULL OR ZISBUNDLED = 0').all();
    return rows.map((row) => ({
      id: textOf(row.ZID) ?? '',
      name: textOf(row.ZNAME) ?? '',
      command: textOf(row.ZCOMMAND) ?? '',
      fullAccess: fullAccessOf(row.ZSANDBOXCONFIGDATA),
      hasTools: hasTools(row.ZSUPPORTEDOPERATIONSDATA),
    }));
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** How a line runs Open Artifacts: the plugin folder here, npx (the latest release, or a pinned one), or another copy. */
export type GeminiCommandKind = 'here' | 'npx-latest' | 'npx-pinned' | 'other';

/** Whether `command` runs Open Artifacts at all (the current name or the one before 0.23). */
export const runsOpenArtifacts = (command: string): boolean => /open-?artifacts?|@openartifactsai\/cli|@open-artifact\/cli/i.test(command);

/** How `command` runs Open Artifacts (see {@link GeminiCommandKind}). */
export function commandKind(ctx: AgentsContext, command: string): GeminiCommandKind {
  if (command === geminiCommand(ctx)) return 'here';
  const npx = /\bnpx\b.*@openartifactsai\/cli(?:@(\S+))?(?:\s|$)/.exec(command);
  if (npx) return !npx[1] || npx[1] === 'latest' ? 'npx-latest' : 'npx-pinned';
  return 'other';
}

/** What Gemini's store says, as notes: whether it runs Open Artifacts, with which line, and with which access. */
function serverNotes(ctx: AgentsContext, servers: GeminiServer[], installed: boolean): AgentMessage[] {
  const ours = servers.filter((server) => runsOpenArtifacts(server.command));
  const notes: AgentMessage[] = [];
  const say = (note: AgentMessage): void => {
    if (!notes.some((other) => other.code === note.code)) notes.push(note);
  };
  for (const server of ours) {
    const kind = commandKind(ctx, server.command);
    if (kind === 'here') continue;
    if (kind === 'npx-latest' && !installed) say({ code: 'gemini-npx', args: { command: server.command } });
    else say({ code: installed ? 'gemini-other-command' : 'gemini-runs', args: { command: server.command } });
    if (!/--harness[ =]gemini\b/.test(server.command)) say({ code: 'gemini-no-harness', args: { name: server.name } });
    if (server.fullAccess === false) say({ code: 'gemini-file-access', args: { name: server.name } });
  }
  return notes;
}

const copied = copyDriver({
  id: 'gemini',
  title: 'Gemini',
  bundles: ['Gemini.app'],
  configDir: (ctx) => supportOf(ctx) ?? join(ctx.userHome, SUPPORT),
  plugins: pluginsOf,
  wrapper: 'gemini',
  manifest: 'plugin.json',
  next: ['gemini-restart'],
});

/** When someone has registered the same launcher twice, prefer a working connector. */
function connectorFor(servers: GeminiServer[], command: string): GeminiServer | undefined {
  const matches = servers.filter((server) => server.command === command);
  return matches.find((server) => server.fullAccess && server.hasTools) ?? matches.find((server) => server.fullAccess) ?? matches[0];
}

function launcherReady(ctx: AgentsContext): boolean {
  const dir = copied.copy!.target(ctx);
  try {
    return [GEMINI_SCRIPT, join(PLUGIN_SKILL, 'scripts', 'open-artifacts.mjs')].every((file) => lstatSync(join(dir, file)).isFile());
  } catch {
    return false;
  }
}

/** Ask before placing any executable files. Only grant access when the person approved this exact command. */
function prepareRegistration(ctx: AgentsContext, action: AgentAction, approve: string | null): (() => Promise<void>) | null {
  const support = supportOf(ctx);
  const servers = geminiServers(ctx);
  if (!support || !servers) throw new AgentsError('gemini_store_unavailable');
  const file = join(support, STORE);
  const command = geminiCommand(ctx);
  const existing = connectorFor(servers, command);
  const remove = action === 'uninstall';
  if (remove && !existing) return null;
  if (!present(file)) throw new AgentsError('gemini_store_missing');
  // Gemini splits the command at spaces, without a shell to interpret quotes.
  if (!remove && /\s/.test(copied.copy!.target(ctx))) throw new AgentsError('gemini_path_spaces');
  const grant = !remove && !existing?.fullAccess;
  if (grant) {
    const fingerprint = 'gemini-' + createHash('sha256').update(JSON.stringify([command, ctx.version, ACCESS])).digest('hex').slice(0, 16);
    if (approve !== fingerprint) {
      throw new AgentsError('needs_approval', { title: 'Gemini', access: 'Open Artifacts local MCP server with full file access (read, write and execute) and network access', fingerprint });
    }
  }

  return async () => {
    if (!remove && !launcherReady(ctx)) throw new AgentsError('gemini_launcher_missing');
    // Gemini caches the MCP operation list with its connector. A Data field in its JSON is base64.
    const operations = TOOL_DEFINITIONS.map(({ name, description, inputSchema, annotations }) => ({
      name,
      description,
      inputSchemaJSON: Buffer.from(JSON.stringify(inputSchema)).toString('base64'),
      readOnlyHint: annotations?.readOnlyHint,
      destructiveHint: annotations?.destructiveHint,
    }));
    const change = remove
      ? { command, remove }
      : { command, id: existing?.id ?? 'open-' + randomBytes(3).toString('hex'), create: !existing, operations, access: grant ? ACCESS : undefined };
    const result = await ctx.exec('/usr/bin/osascript', ['-l', 'JavaScript', '-e', CHANGE_GEMINI_CONNECTOR, file, JSON.stringify(change)], {
      env: { PATH: '/usr/bin:/bin', HOME: ctx.userHome },
      timeoutMs: 15_000,
    });
    if (result.code !== 0 || result.stdout.trim() !== 'ok') throw new AgentsError('gemini_store_unavailable');
  };
}

export const gemini: AgentDriver = {
  ...copied,
  configDir: supportOf,
  copy: { ...copied.copy!, prepareRegistration },
  byHand: true,
  detect(ctx): Detection {
    const detection = copied.detect(ctx);
    if (!supportOf(ctx) || detection.current?.foreign || detection.current?.dev) return detection;
    const servers = geminiServers(ctx);
    if (!servers) detection.registrationUnknown = true;
    const here = servers && connectorFor(servers, geminiCommand(ctx));
    if (here && !detection.current) detection.current = pluginAt(copied.copy!.target(ctx), 'plugin.json', 'managed');
    const current = detection.current;
    if (current && !current.problem) {
      if (!servers) current.problem = { code: 'gemini_store_unavailable' };
      else if (/\s/.test(copied.copy!.target(ctx))) current.problem = { code: 'gemini_path_spaces' };
      else if (!here) current.problem = { code: 'gemini-not-added' };
      else if (!here.fullAccess) current.problem = { code: 'gemini-file-access', args: { name: here.name } };
      else if (!here.hasTools) current.problem = { code: 'gemini-tools-missing' };
      else if (!launcherReady(ctx)) current.problem = { code: 'gemini_launcher_missing' };
    }
    if (servers) detection.notes.push(...serverNotes(ctx, servers, !!current));
    else if (!current) detection.notes.push({ code: 'gemini_store_unavailable' });
    return detection;
  },
  next: { install: ['gemini-restart'], uninstall: ['gemini-restart'], 'remove-legacy': [] },
  guide: (_ctx, status): AgentGuide['steps'] => {
    const command = 'open-artifacts agents ' + (status.plugin.state === 'broken' ? 'repair' : 'install') + ' gemini';
    return [
      { code: 'guide-gemini-install', args: { command }, command },
      { code: 'guide-gemini-access' },
      { code: 'gemini-restart' },
      { code: 'guide-gemini-connectors' },
    ];
  },
};
