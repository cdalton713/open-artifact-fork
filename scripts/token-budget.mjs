#!/usr/bin/env node
/**
 * What Open Artifacts puts in an agent's context, and when: the size of each text in characters and estimated tokens
 * (characters / 4), beside its limit.
 *
 *   node scripts/token-budget.mjs     exits 1 when a text is over its limit
 *
 * It renders the texts from the repository's sources: no build, daemon or network. "Always on" is in every request of
 * every session; the rest comes when there is something to do with it. A text over its limit is made shorter, or what
 * only some requests need moves to a topic of `help` or a type's `reference/`; the limits are not raised for it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = (path) => import(pathToFileURL(join(repo, path)).href);

/** The most characters of each text (of the short instructions, bytes: what apps cut them at is counted so). */
export const LIMITS = {
  instructions: 1_500,
  previewNote: 160,
  appNote: 320,
  shortTools: 9_400,
  leanTools: 3_900,
  showTool: 420,
  description: 1_100,
  shortDescription: 450,
  steps: 6_000,
  harnessSteps: 6_500,
  catalogNotes: 700,
  topic: 10_000,
  entrySkill: 4_000,
  fullSkill: 26_000,
  typeSkill: 16_000,
};

const body = (text) => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '');
/** What a model gets of the tools. */
const toolsSize = (tools) => tools.reduce((sum, { name, description, inputSchema }) => sum + JSON.stringify({ name, description, inputSchema }).length, 0);

/**
 * The texts as `{ group, name, size, limit?, unit? }`, and the two totals. The daemon's modules read a home folder's
 * settings and profiles: they get one that does not exist, so the numbers are the same on every computer.
 */
export async function measure() {
  for (const key of Object.keys(process.env)) if (key.startsWith('OPEN_ARTIFACT')) delete process.env[key];
  process.env.OPEN_ARTIFACTS_HOME = join(tmpdir(), 'open-artifacts-token-budget-has-no-home');
  const p = await source('packages/protocol/src/index.ts');
  const { MCP_APP_NOTE, SHOW_TOOL } = await source('packages/daemon/src/mcp-app.ts');
  const { PREVIEW_NOTE } = await source('packages/daemon/src/mcp-preview.ts');
  const { commentRouteOf, harnessSkillOptions } = await source('packages/daemon/src/harness-skill.ts');
  const { marketplaceNotice, uninstalledNote } = await source('packages/daemon/src/person-step.ts');

  const builtins = p.BUILTIN_TYPE_IDS.map((id) => ({ id, title: id, source: 'builtin' }));
  const instructions = p.shortInstructions({ types: builtins, agentAccess: 'protected' });
  // Every setting that adds arguments.
  const whole = p.toolDefinitions({ any: true, actions: true, media: true, send: true, networkSharing: true });
  const harnesses = readdirSync(join(repo, 'packages', 'daemon', 'harnesses')).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5));
  const longest = harnesses
    .map((name) => ({ name, size: p.quickstartSteps({ ...harnessSkillOptions(name), agentAccess: 'protected', comments: commentRouteOf(name) }).length }))
    .reduce((a, b) => (b.size > a.size ? b : a));
  const steps = p.quickstartSteps({}).length;
  const entry = p.renderSkillBody({}, 'entry').length;
  const full = p.renderSkillBody().length;
  const types = p.BUILTIN_TYPE_IDS.map((id) => ({ id, size: body(readFileSync(join(repo, 'artifact-types', id, 'SKILL.md'), 'utf8')).length }));
  const type = types.reduce((a, b) => (b.size > a.size ? b : a));
  const notes = p.catalogNext({ intent: true, templates: true }) + uninstalledNote({ official: true, more: 10 }) + marketplaceNotice();

  const rows = [
    { group: 'Always on', name: 'short instructions, built-in types', size: new TextEncoder().encode(instructions).length, limit: LIMITS.instructions, unit: 'bytes' },
    { group: 'Always on', name: 'note, app with the read-only card', size: PREVIEW_NOTE.length, limit: LIMITS.previewNote },
    { group: 'Always on', name: 'note, app with the live card', size: MCP_APP_NOTE.length, limit: LIMITS.appNote },
    { group: 'Always on', name: 'short tools, every option on', size: toolsSize(p.shortToolDefinitions(whole)), limit: LIMITS.shortTools },
    { group: 'Always on', name: 'lean tools, without templates the person added', size: toolsSize(p.leanToolDefinitions(whole)), limit: LIMITS.leanTools },
    { group: 'Always on', name: 'ShowArtifact description, live card', size: SHOW_TOOL.description.length, limit: LIMITS.showTool },
    { group: 'Always on', name: 'skill description, short', size: p.skillDescription({ short: true }).length, limit: LIMITS.shortDescription },
    { group: 'Always on', name: 'skill description', size: p.skillDescription().length, limit: LIMITS.description },
    { group: 'Choosing', name: 'quickstart steps', size: steps, limit: LIMITS.steps },
    { group: 'Choosing', name: `quickstart steps, longest (${longest.name})`, size: longest.size, limit: LIMITS.harnessSteps },
    { group: 'Choosing', name: 'notes beside the catalog', size: notes.length, limit: LIMITS.catalogNotes },
    ...p.HELP_TOPICS.map((name) => ({ group: 'On demand', name: `help ${name}`, size: p.helpTopic(name).length, limit: LIMITS.topic })),
    { group: 'On demand', name: 'skill, entry form', size: entry, limit: LIMITS.entrySkill },
    { group: 'On demand', name: 'skill, full form', size: full, limit: LIMITS.fullSkill },
    ...types.map(({ id, size }) => ({ group: 'Creating', name: `${id} instructions`, size, limit: LIMITS.typeSkill })),
    { group: 'First artifact with the typed command', name: `plugin with tools: entry skill + steps + ${type.id}`, size: entry + steps + type.size },
    { group: 'First artifact with the typed command', name: `full skill + steps + ${type.id}`, size: full + steps + type.size },
  ];
  return rows;
}

/** The rows over their limit. */
export const overLimit = (rows) => rows.filter(({ size, limit }) => limit !== undefined && size > limit);

/** The rows as a table. */
export function table(rows) {
  const number = (value) => value.toLocaleString('en-US');
  const wide = Math.max(...rows.map(({ name }) => name.length)) + 2;
  const line = (name, size, tokens, limit, mark = '') => `  ${name.padEnd(wide)}${size.padStart(8)}${tokens.padStart(12)}${limit.padStart(9)}${mark}`.trimEnd();
  const out = [line('', 'chars', 'est. tokens', 'limit')];
  let group = '';
  for (const row of rows) {
    if (row.group !== group) out.push('', (group = row.group));
    const over = overLimit([row]).length ? '  OVER' : '';
    out.push(line(row.name, number(row.size), `~${number(Math.round(row.size / 4))}`, row.limit === undefined ? '' : number(row.limit), `${row.unit ? `  (${row.unit})` : ''}${over}`));
  }
  return out.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const rows = await measure();
  console.log(table(rows));
  const over = overLimit(rows);
  if (over.length) {
    console.error(`\nOver the limit: ${over.map(({ name }) => name).join('; ')}`);
    process.exitCode = 1;
  }
}
