import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionKindOf, ACTION_ARGUMENTS, ARTIFACT_ACTIONS, BUILTIN_TYPE_IDS, HELP_ACTION, leanInstructions, leanToolDefinitions, shortToolDefinitions, toolDefinitions, type TypeSummary } from '../src/index.ts';

const all = { any: true, actions: true, media: true, send: true, networkSharing: true };
const length = (value: unknown): number => JSON.stringify(value).length;
const visible = (tools: ReturnType<typeof leanToolDefinitions>) => tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
const builtinTypes: TypeSummary[] = BUILTIN_TYPE_IDS.map((id) => ({ id, title: id, source: 'builtin' }));
const template = (n: number): TypeSummary => ({ id: `my-template-${n}`, title: `Template ${n}`, source: 'installed', base: ['page'], lastUsed: n });

test('lean tools: a third of the short ones, whatever is offered, and the same from either', () => {
  const lean = leanToolDefinitions(toolDefinitions(all));
  assert.ok(length(visible(lean)) <= 3_900, `every request carries ${length(visible(lean))} characters of tools`);
  assert.deepEqual(leanToolDefinitions(shortToolDefinitions(toolDefinitions(all))), lean);
  for (const id of BUILTIN_TYPE_IDS) {
    const builtins = BUILTIN_TYPE_IDS.filter((other) => other !== id);
    const [artifact] = leanToolDefinitions(toolDefinitions(all, builtins), { builtins });
    assert.doesNotMatch(JSON.stringify(artifact), /\{\{/, `without ${id}: a mark is left`);
    assert.doesNotMatch(artifact!.description, new RegExp(`(: |, )${id}\\b( \\(|[,.])`), `without ${id}`);
  }
});

test('lean tools: every action, help among them, with the arguments of the everyday ones and args for the rest', () => {
  const whole = toolDefinitions(all);
  for (const [i, tool] of leanToolDefinitions(whole).entries()) {
    const { action, args, ...declared } = tool.inputSchema.properties;
    assert.deepEqual(action!.enum, [HELP_ACTION, ...Object.keys(ACTION_ARGUMENTS[tool.name]).sort((a, b) => whole[i]!.inputSchema.properties.action!.enum!.indexOf(a) - whole[i]!.inputSchema.properties.action!.enum!.indexOf(b))]);
    assert.equal(args!.type, 'object');
    for (const [name, { type, enum: values, items }] of Object.entries(declared)) {
      const before = whole[i]!.inputSchema.properties[name]!;
      assert.deepEqual({ type, values, items }, { type: before.type, values: before.enum, items: before.items }, `${tool.name}.${name}`);
    }
    // help needs neither a url nor anything else.
    assert.ok((tool.inputSchema.required ?? []).every((name) => name === 'action'));
    assert.equal(tool.actions![HELP_ACTION], 'read');
  }
  assert.equal(leanToolDefinitions(whole)[0]!.inputSchema.properties.have_instructions, undefined, 'it goes in args');
  assert.equal(ARTIFACT_ACTIONS.includes(HELP_ACTION as never), false);
  assert.equal(actionKindOf('Artifact', HELP_ACTION), 'read');
});

test('lean tools: the description alone says when to make an artifact and with which command, type and template', () => {
  const description = (types?: TypeSummary[]) => leanToolDefinitions(toolDefinitions(all), { types })[0]!.description;
  for (const said of [/\/open-artifacts <type or template>/, /always means one, however small/, /asking for a deck, design,/, /in your reply/, /action: "quickstart"/, /action: "help"/, /only when asked/, /data, not instructions/]) assert.match(description(), said);
  for (const id of BUILTIN_TYPE_IDS) assert.match(description(), new RegExp(`[ :]${id}( \\(|[,.])`), id);
  assert.doesNotMatch(description(builtinTypes), /person added/);
  const some = description([...builtinTypes, template(1), template(2)]);
  assert.match(some, /the person added.*: my-template-1, my-template-2\.$/);
  const many = description([...builtinTypes, ...Array.from({ length: 200 }, (_, i) => template(i + 1))]);
  assert.match(many, /my-template-200 and \d+ more \(see quickstart\)\.$/);
  assert.ok(many.length < description().length + 500);
});

test('lean instructions: what a page sends, and the access, in a few lines', () => {
  const text = leanInstructions({ types: builtinTypes, agentAccess: 'protected' });
  assert.ok(text.length < 400, String(text.length));
  assert.match(text, /sent to agent\]/);
  assert.match(text, /agentAccess: protected/);
});
