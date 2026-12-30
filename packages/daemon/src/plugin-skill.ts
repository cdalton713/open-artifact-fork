/**
 * The skill as a plugin carries it: the repository's `SKILL.md`, with the front matter its app takes. Used by the
 * plugin builds (`scripts/build-plugins.mjs`) and by the `agents` command, which assembles the same plugin.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The front matter of the Agent Skills format. */
const STANDARD_KEYS = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools']);

/**
 * Plugins whose app refuses a skill with any other key. GitHub Copilot CLI leaves the whole skill out for our
 * `argument-hint` (1.0.128: "Skill frontmatter contains unsupported field"), and `/open-artifacts` with it. In a
 * person's own skills folder it takes the key.
 */
const STANDARD_ONLY = new Set(['copilot']);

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

/** Fits the skill copied to `dir` to the app of plugin `wrapper`. */
export function fitPluginSkill(wrapper: string, dir: string): void {
  const file = join(dir, 'SKILL.md');
  if (!STANDARD_ONLY.has(wrapper) || !existsSync(file)) return;
  writeFileSync(file, standardFrontMatter(readFileSync(file, 'utf8')));
}
