import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_PROMPT, ARTIFACT_ACTIONS, BUILTIN_TYPE_IDS, instructionsShortFirst, shortInstructions, shortToolDefinitions, toolDefinitions, type TypeSummary } from '../src/index.ts';

const bytes = (value: unknown): number => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)).length;
/** Every setting that adds arguments. */
const all = { any: true, actions: true, media: true, send: true, networkSharing: true };
const offered: Array<readonly string[] | undefined> = [undefined, ...BUILTIN_TYPE_IDS.map((id) => BUILTIN_TYPE_IDS.filter((other) => other !== id)), ['page'], ['my-template']];

test('short tools: within what Codex keeps, whatever is offered', () => {
  for (const builtins of offered) {
    for (const tool of shortToolDefinitions(toolDefinitions(all, builtins), builtins)) {
      const what = `${tool.name} with ${builtins?.join() ?? 'every type'}`;
      assert.ok(bytes(tool.description) <= 950, `${what}: description ${bytes(tool.description)}`);
      // Codex counts 5,000 after it has written out what an object argument leaves unsaid (`"properties":{}`).
      assert.ok(bytes(tool.inputSchema) <= 4_900, `${what}: arguments ${bytes(tool.inputSchema)}`);
      assert.doesNotMatch(JSON.stringify(tool), /\{\{/, `${what}: a mark is left`);
    }
  }
});

test('short tools: only texts differ, and every argument that has one keeps one', () => {
  const texts = (key: string, value: unknown) => (key === 'description' && typeof value === 'string' ? '' : value);
  const whole = toolDefinitions(all);
  const short = shortToolDefinitions(whole);
  assert.deepEqual(JSON.parse(JSON.stringify(short, texts)), JSON.parse(JSON.stringify(whole, texts)));
  for (const [i, tool] of short.entries()) {
    for (const [name, property] of Object.entries(tool.inputSchema.properties)) {
      const before = whole[i]!.inputSchema.properties[name]!.description ?? '';
      const after = property.description ?? '';
      assert.equal(!!after, !!before, `${tool.name}.${name}`);
      assert.ok(after.length <= before.length, `${tool.name}.${name} is longer than the whole text`);
      if (tool.name === 'Artifact') assert.notEqual(after, before, `Artifact.${name} has no short text (short-tools.ts)`);
    }
  }
  for (const action of ARTIFACT_ACTIONS) assert.match(short[0]!.description, new RegExp(`\\b${action}\\b`), action);
});

const builtinTypes: TypeSummary[] = BUILTIN_TYPE_IDS.map((id) => ({ id, title: id, source: 'builtin' }));
const template = (n: number): TypeSummary => ({ id: `my-template-${n}`, title: `Template ${n}`, source: 'installed', base: ['page'], lastUsed: n });

test('short instructions: within what Codex keeps, with every built-in type and the templates used last', () => {
  for (const agentAccess of ['protected', 'sharing', 'full'] as const) {
    for (const count of [0, 1, 3, 200]) {
      const text = shortInstructions({ types: [...Array.from({ length: count }, (_, i) => template(i + 1)), ...builtinTypes], agentAccess });
      const what = `${agentAccess}, ${count} templates`;
      assert.ok(bytes(text) <= 950, `${what}: ${bytes(text)}`);
      assert.match(text, new RegExp(`agentAccess: ${agentAccess}`), what);
      const listed = text.split('\n').at(-1)!;
      for (const id of BUILTIN_TYPE_IDS) assert.match(listed, new RegExp(`[ ,]${id}[,. ]`), `${what}: ${id}`);
      if (count) assert.match(listed, new RegExp(`my-template-${count}\\b`), what);
      assert.equal(/\d+ more \(see quickstart\)\.$/.test(listed), count === 200, what);
    }
  }
  assert.match(shortInstructions({ types: [] }), /No types are installed\.$/);
});

test('short instructions: the cut leaves them alone, and the whole prompt follows', () => {
  const options = { types: builtinTypes, agentAccess: 'protected' as const };
  const text = instructionsShortFirst(AGENT_PROMPT, options);
  assert.equal(new TextDecoder().decode(new TextEncoder().encode(text).subarray(0, 1_000)).trimEnd(), shortInstructions(options));
  assert.ok(text.endsWith(`\n\n${AGENT_PROMPT}`));
});
