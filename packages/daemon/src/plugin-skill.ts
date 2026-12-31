/**
 * The skill as a plugin carries it. Used by the plugin builds (`scripts/build-plugins.mjs`) and by the `agents` command,
 * which assembles the same plugin.
 *
 * A plugin that gives its app the tools itself carries the entry form: `quickstart` answers the steps and `help` the
 * rest, so the whole skill (`skills/open-artifacts/SKILL.md`) would say them twice. The other files of the skill folder
 * (`reference/`, `scripts/`, `vendor/`) are the same in every plugin.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderSkill, type HarnessProfile } from '@openartifactsai/protocol';

/** The front matter of the Agent Skills format. */
const STANDARD_KEYS = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools']);

/**
 * Plugins whose app refuses a skill with any other key. GitHub Copilot CLI leaves the whole skill out for our
 * `argument-hint` (1.0.128: "Skill frontmatter contains unsupported field"), and `/open-artifacts` with it. In a
 * person's own skills folder it takes the key.
 */
const STANDARD_ONLY = new Set(['copilot']);

/**
 * Plugins whose app is known to give its model the MCP server's instructions, which say when to make an artifact: the
 * skill's description, in every request too, is the short one. Another app's model may have that description alone.
 */
const SHORT_DESCRIPTION = new Set(['claude-code', 'codex']);

/** `text` (a SKILL.md) without the front-matter keys the format does not name. */
export function standardFrontMatter(text: string): string {
  const [, front, body] = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n[\s\S]*)$/.exec(text) ?? [];
  if (front === undefined) return text;
  let kept = true;
  const lines = front.split(/\r?\n/).filter((line) => {
    // A line that is indented goes on with the key above it.
    const key = /^([\w-]+):/.exec(line)?.[1];
    if (key) kept = STANDARD_KEYS.has(key);
    return kept;
  });
  return `---\n${lines.join('\n')}\n---${body}`;
}

/**
 * Whether plugin `wrapper` gives its app the tools itself, by the harness profile of the same name in the skill copied
 * to `dir`: an MCP server the plugin starts (`mcp`), or tools its adapter registers (`harness-api`). ChatGPT's profile
 * names neither: a person adds the connector there by hand.
 */
function bringsTools(wrapper: string, dir: string): boolean {
  const file = join(dir, 'vendor', 'harnesses', `${wrapper}.json`);
  if (!existsSync(file)) return false;
  const { mcp, entry, caps } = JSON.parse(readFileSync(file, 'utf8')) as HarnessProfile;
  return !!mcp || (entry === 'harness-api' && caps?.tools === 'native');
}

/**
 * Writes the SKILL.md of the skill copied to `dir` for the app of plugin `wrapper`. It is rendered, not made from the
 * one there: that may be another plugin's, when the `agents` command runs from the runtime a plugin carries.
 */
export function fitPluginSkill(wrapper: string, dir: string): void {
  const text = renderSkill({ form: bringsTools(wrapper, dir) ? 'entry' : 'full', short: SHORT_DESCRIPTION.has(wrapper) });
  writeFileSync(join(dir, 'SKILL.md'), STANDARD_ONLY.has(wrapper) ? standardFrontMatter(text) : text);
}
