/**
 * The Open Artifacts plugin for Grok Bot (xAI's desktop and mobile app, not Grok Build) as the ZIP a person gives a Bot
 * (`open-artifacts-grok-bot.zip`), and the checks it has to pass first.
 *
 * A Bot works on a cloud computer of its own, whose `127.0.0.1` pages the person cannot open, and runs commands on the
 * person's computer when they allow it (Settings → Computer → Your computer → Execution on this computer). So the plugin
 * is only a skill: a SKILL.md rendered for the `grok-bot` harness and the guides it names (`reference/`), which tells the
 * Bot to run Open Artifacts on the person's computer. The skill's files stay on the Bot's computer, so no launcher is in
 * it: the command line is the profile's `cli`, npx with this version of `@openartifactsai/cli`.
 *
 * The person attaches the ZIP to a message and asks the Bot to save the skill in it as a private skill, which all their
 * Bots then have. The ZIP is also a plugin in the Agent Plugins format (`plugin.json`, `skills/`): the app has an upload
 * of such ZIPs for teams, off for most people when this was written (Grok Bot 1.10.0). {@link GROK_BOT_LIMITS} are that
 * upload's limits, as read in the app.
 *
 * Used by the build (`scripts/plugin-wrappers.mjs` writes the SKILL.md with {@link grokBotSkillFile},
 * `scripts/build-plugins.mjs` the ZIP with {@link writeGrokBotZip}) and by `open-artifacts agents prepare grok-bot`.
 */

import { unpackEntrySync, zipEntries, type ZipEntry } from '@openartifactsai/server-sdk/zip';
import { readFrontmatter } from './doubao-package.ts';
import { isLinkEntry, isPlainEntryPath, pluginZipBytes, saveZip } from './plugin-zip.ts';

/** The file name of the package. */
export const GROK_BOT_ZIP_NAME = 'open-artifacts-grok-bot.zip';

/** The limits of the app's plugin upload (bytes), and of a skill's description in the Agent Skills format (characters). */
export const GROK_BOT_LIMITS = Object.freeze({ zipBytes: 64 << 20, unpackedBytes: 64 << 20, entries: 5000, skillDescription: 1024 });

/** The skill's folder in the package, and its name. */
const SKILL_NAME = 'open-artifacts';
const SKILL_FILE = `skills/${SKILL_NAME}/SKILL.md`;

/** The skill's `description`: what a Bot reads to choose it, and what teammates see if the person publishes it. */
export const GROK_BOT_SKILL_DESCRIPTION =
  "Makes an artifact with Open Artifacts on the person's own computer: a slide deck, a design (app screens, mockup, landing page, poster), a whiteboard or flowchart, a data dashboard, a spreadsheet, a doc or report, a design system, or a short animated film, as a folder of files that opens in their browser, where they view, edit, comment and export, with their comments coming back to you. Use when they say Open Artifacts, or ask for something they will look at closely, keep, change, comment on or present. Needs permission to run commands on their computer. Not for answers read once, code, or a file in a format they named.";

/** The section the skill has before its list of types: what has to be there on the person's computer, and what can fail. */
const COMPUTER_SECTION = `## When a command does not run

- **Commands on the person's computer are off, declined, or the computer is offline.** Say so in one line and stop: they
  allow them in Settings → Computer → Your computer → Execution on this computer, with Grok Bot open there. Do not run
  Open Artifacts on your own computer instead.
- **A command or a copy came back as interrupted or not approved, and they saw no question.** Grok Bot does not ask about
  it again in the same turn. Ask them to answer "continue", then run it again.
- **\`npx\` or \`node\` is not found, or Node.js is older than 22.18** (\`node --version\` on their computer): ask the person to
  install the current Node.js from https://nodejs.org. Do not install it yourself.
- **The first command** downloads Open Artifacts through npm (about 40 MB, once per version) and starts it: let it finish.
- **\`No matching version found\`**: their npm uses a mirror that lacks this version yet. Run the same command with
  \`--registry=https://registry.npmjs.org\` right after \`npx\`.`;

/**
 * The skill's SKILL.md: the body rendered for the `grok-bot` harness (`renderSkillFor({ harness: 'grok-bot' })`), with
 * the section about the person's computer before its list of types. `metadata.generated-by` says which version wrote it.
 */
export function grokBotSkillFile(options: { body: string; version: string }): string {
  const body = options.body.replace(/\s+$/, '');
  const at = body.indexOf('\n## Installed types');
  const whole = at >= 0 ? `${body.slice(0, at)}\n${COMPUTER_SECTION}\n${body.slice(at)}` : `${body}\n\n${COMPUTER_SECTION}`;
  return ['---', `name: ${SKILL_NAME}`, `description: ${JSON.stringify(GROK_BOT_SKILL_DESCRIPTION)}`, 'metadata:', `  generated-by: open-artifacts ${options.version}`, '---', '', `${whole}\n`].join('\n');
}

/**
 * Everything wrong with a Grok Bot package, as lines `<where>: <what>` (none: it can be given to a Bot): its size, its
 * entries' paths, `plugin.json` (name and version), and the skill's front matter, whose version is the plugin's.
 */
export function grokBotZipProblems(zip: Uint8Array): string[] {
  const problems: string[] = [];
  let entries: ZipEntry[];
  try {
    entries = zipEntries(zip).entries;
  } catch (error) {
    return [`the package is not a zip: ${(error as Error).message}`];
  }
  if (zip.byteLength > GROK_BOT_LIMITS.zipBytes) problems.push(`the zip is ${zip.byteLength} bytes, more than ${GROK_BOT_LIMITS.zipBytes}`);
  if (entries.length > GROK_BOT_LIMITS.entries) problems.push(`the zip has ${entries.length} entries, more than ${GROK_BOT_LIMITS.entries}`);
  const unpacked = entries.reduce((sum, entry) => sum + entry.size, 0);
  if (unpacked > GROK_BOT_LIMITS.unpackedBytes) problems.push(`the zip unpacks to ${unpacked} bytes, more than ${GROK_BOT_LIMITS.unpackedBytes}`);
  const files = new Map<string, ZipEntry>();
  for (const entry of entries) {
    if (!isPlainEntryPath(entry.name)) problems.push(`${entry.name || '(no name)'}: not a plain relative path`);
    else if (isLinkEntry(entry)) problems.push(`${entry.name}: a symbolic link`);
    else if (!entry.name.endsWith('/')) files.set(entry.name, entry);
  }
  if (problems.length) return problems;
  const read = (name: string): string | null => {
    const entry = files.get(name);
    return entry ? unpackEntrySync(zip, entry, entry.size + 1).toString('utf8') : null;
  };
  let version: unknown;
  try {
    const text = read('plugin.json');
    if (text === null) problems.push('plugin.json is missing at the top of the package');
    else {
      const manifest = JSON.parse(text) as { name?: unknown; version?: unknown } | null;
      version = manifest?.version;
      if (manifest?.name !== SKILL_NAME) problems.push(`plugin.json: name is not ${SKILL_NAME}`);
      if (typeof version !== 'string' || !version) problems.push('plugin.json: version is missing');
    }
  } catch (error) {
    problems.push(`plugin.json cannot be read: ${(error as Error).message}`);
  }
  const text = read(SKILL_FILE);
  const front = text === null ? null : readFrontmatter(text);
  if (!front) return [...problems, `${SKILL_FILE} ${text === null ? 'is missing' : 'has no front matter (--- … ---)'}`];
  problems.push(...front.problems.map((problem) => `${SKILL_FILE}: ${problem}`));
  if (front.values.get('name') !== SKILL_NAME) problems.push(`${SKILL_FILE}: name is not its folder's name, ${SKILL_NAME}`);
  const description = front.values.get('description');
  if (typeof description !== 'string' || !description.trim()) problems.push(`${SKILL_FILE}: description is missing`);
  else if ([...description].length > GROK_BOT_LIMITS.skillDescription) problems.push(`${SKILL_FILE}: description is ${[...description].length} characters, more than ${GROK_BOT_LIMITS.skillDescription}`);
  const metadata = front.values.get('metadata');
  const writer = metadata instanceof Map ? metadata.get('generated-by') : undefined;
  if (typeof version === 'string' && writer !== `open-artifacts ${version}`) problems.push(`${SKILL_FILE}: written by ${writer ?? 'an unknown version'}, not open-artifacts ${version}`);
  return problems;
}

/** Zips the plugin folder `dir` to `out`, after checking it: throws, listing every problem ({@link grokBotZipProblems}). */
export async function writeGrokBotZip(dir: string, out: string): Promise<{ file: string; files: number; bytes: number }> {
  const zip = await pluginZipBytes(dir, 'Grok Bot');
  const problems = grokBotZipProblems(zip);
  if (problems.length) throw new Error(`The plugin in ${dir} is not one to give Grok Bot:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  await saveZip(zip, out);
  return { file: out, files: zipEntries(zip).entries.length, bytes: zip.length };
}
