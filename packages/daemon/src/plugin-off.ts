/**
 * What a plugin's commands do in a session where the plugin is off (`OPEN_ARTIFACTS_PLUGIN=off`, the kit's
 * `plugin-switch.ts`): its hooks and its watcher end at once, saying nothing, and its MCP server answers with no tools
 * and no instructions. The server stays up rather than ending, which an agent app shows as a broken connection. None of
 * them starts a daemon, and a light plugin's launcher downloads no runtime for them.
 */

import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { PLUGIN_SWITCH } from '@openartifactsai/harness-kit';
import { serveMcp, type McpMessage } from '@openartifactsai/protocol';

/** The commands a plugin's skill would have the agent run, which make, change or read artifacts. */
const SKILL_COMMANDS = new Set(['artifact', 'data', 'comments', 'open', 'wait']);

/**
 * Why `command` does not run, or `null`. Only from a plugin's own launcher, which names its plugin
 * (`OPEN_ARTIFACTS_PLUGIN_DIR`): the plugin's skill is still among the agent's, and it must not lead the agent around the
 * switch. The `open-artifacts` of the app that set the switch, or of the person, runs as ever.
 */
export function pluginOffRefusal(command: string | undefined, env: NodeJS.ProcessEnv): { error: { code: string; message: string } } | null {
  if (!command || !SKILL_COMMANDS.has(command) || !env.OPEN_ARTIFACTS_PLUGIN_DIR) return null;
  return {
    error: {
      code: 'plugin_off',
      message: `The Open Artifacts plugin is off in this session (${PLUGIN_SWITCH}=${env[PLUGIN_SWITCH]}): the app that runs it brings its own way to make artifacts. Use the tools that app gave you, not this command line or this skill.`,
    },
  };
}

/** One message to the server of a plugin that is off → its answer (`null` for a notification). */
export function pluginOffReply(message: McpMessage, version: string): ReturnType<typeof serveMcp> {
  return serveMcp(message, {
    version,
    apps: () => false,
    instructions: () => '',
    tools: () => [],
    call: async () => ({ error: { code: 'plugin_off', message: `The Open Artifacts plugin is off in this session (${PLUGIN_SWITCH}).` } }),
  });
}

/** The MCP server of a plugin that is off, over stdio, until its client closes `input`. */
export function servePluginOff(options: { version: string; input?: Readable; write?: (line: string) => void }): Promise<void> {
  const write = options.write ?? ((line: string) => void process.stdout.write(`${line}\n`));
  return new Promise((done) => {
    let answered: Promise<unknown> = Promise.resolve();
    const lines = createInterface({ input: options.input ?? process.stdin });
    lines.on('line', (line) => {
      let message: McpMessage;
      try {
        message = JSON.parse(line) as McpMessage;
      } catch {
        return;
      }
      answered = answered.then(async () => {
        const reply = await pluginOffReply(message, options.version);
        if (reply) write(JSON.stringify(reply));
      });
    });
    lines.on('close', () => void answered.finally(done));
  });
}
