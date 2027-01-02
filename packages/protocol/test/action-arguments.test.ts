import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTION_ARGUMENTS, actionHelp, HELP_ACTION, HELP_TOPICS, helpTopicsLine, OpenArtifactsError, toolDefinitions, toolInput, type ToolDefinition, type ToolName } from '../src/index.ts';

const every = toolDefinitions({ any: false, actions: false, networkSharing: true });
const tool = (name: ToolName): ToolDefinition => every.find((t) => t.name === name)!;
const artifact = tool('Artifact');
const refused = (run: () => unknown): OpenArtifactsError => {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof OpenArtifactsError);
    assert.equal(error.code, 'invalid_argument');
    return error;
  }
  return assert.fail('not refused');
};

test('every action and every argument of the whole tools is in the table, and nothing else', () => {
  for (const { name, inputSchema } of every) {
    const { action, ...others } = inputSchema.properties;
    assert.deepEqual(Object.keys(ACTION_ARGUMENTS[name]).sort(), action!.enum!.filter((value) => value !== HELP_ACTION).sort(), `${name}: actions`);
    // Declared where agents are sent to it; the others answer it all the same.
    assert.equal(action!.enum!.includes(HELP_ACTION), name === 'Artifact', name);
    const table = new Set(Object.values(ACTION_ARGUMENTS[name]).flat());
    // Reading ids of an adopted folder's type is not an argument an agent is told of.
    assert.deepEqual([...table].sort(), Object.keys(others).sort(), `${name}: arguments`);
  }
});

test('help: one action with its own line and arguments, the actions without one, and a short tool whole', () => {
  const move = actionHelp(artifact, 'move');
  assert.match(move, /^- move \{url, library_folder, from\?\}/);
  assert.match(move, /move takes url, library_folder, from\./);
  assert.match(move, /\n {2}from \(string\): move: only when/);
  assert.doesNotMatch(move, /if_match|- share/);
  for (const [name, actions] of Object.entries(ACTION_ARGUMENTS)) for (const action of Object.keys(actions)) assert.ok(actionHelp(tool(name as ToolName), action).length < 6_000, `${name} ${action}`);
  assert.match(actionHelp(artifact), /what one takes: .*move.*delete/);
  assert.match(actionHelp(artifact, 'upload'), /no action upload.*call.*name: "upload"/);
  // With the topics after the actions, whether no name was given or one that is neither.
  for (const name of [undefined, 'upload']) {
    const listed = actionHelp(artifact, name, helpTopicsLine());
    for (const topic of HELP_TOPICS) assert.ok(listed.includes(`\`${topic}\` (`), `${name}: ${topic}`);
  }
  assert.doesNotMatch(actionHelp(artifact, 'move', helpTopicsLine()), /`ownership`/);
  const data = actionHelp(tool('ArtifactData'));
  for (const action of Object.keys(ACTION_ARGUMENTS.ArtifactData)) assert.match(data, new RegExp(`- ${action} takes `));
  // An argument that is not offered here is not named: no sharing in the local network.
  assert.doesNotMatch(actionHelp(toolDefinitions({ any: false, actions: false, networkSharing: false })[0]!, 'share'), /\brole\b/);
});

test('arguments in args stand beside action, which counts first', () => {
  assert.deepEqual(toolInput(artifact, { action: 'move', url: 'u', args: { library_folder: 'fld_1', from: 'top' } }), { action: 'move', url: 'u', library_folder: 'fld_1', from: 'top' });
  assert.deepEqual(toolInput(artifact, { action: 'read', url: 'u', args: { url: 'other', path: 'a' } }), { action: 'read', url: 'u', path: 'a' });
  assert.deepEqual(toolInput(artifact, { action: 'read', url: 'u', args: '{"path": "a"}' }), { action: 'read', url: 'u', path: 'a' });
  assert.deepEqual(toolInput(artifact, { action: 'read', url: 'u', args: {} }), { action: 'read', url: 'u' });
  assert.deepEqual(toolInput(tool('ArtifactComments'), { action: 'reply', url: 'u', args: { thread_id: 't', asked_in: 'chat' } }), { action: 'reply', url: 'u', thread_id: 't', asked_in: 'chat' });
});

test('the arguments of call are its action\'s own, and a name put among them is found', () => {
  const call = { action: 'call', url: 'u', name: 'check', args: { name: 'x', action: 'y', deep: 1 } };
  assert.deepEqual(toolInput(artifact, call), call);
  assert.deepEqual(toolInput(artifact, { action: 'call', url: 'u', args: { name: 'check', args: { deep: 1 } } }), { action: 'call', url: 'u', name: 'check', args: { deep: 1 } });
  assert.deepEqual(toolInput(artifact, { action: 'call', url: 'u', args: { name: 'check' } }), { action: 'call', url: 'u', name: 'check', args: {} });
  // It may be the action's own argument: call then says that its name is missing.
  assert.equal(toolInput(artifact, { action: 'call', url: 'u', args: { name: 'x', deep: 1 } }).name, undefined);
  assert.deepEqual(toolInput(artifact, { action: 'call', url: 'u', name: 'check', args: '{"deep": 1}' }).args, { deep: 1 });
});

test('refused with what the action takes: an action in args, a name it does not take, and args that are no object', () => {
  const smuggled = refused(() => toolInput(artifact, { action: 'read', url: 'u', args: { action: 'delete' } }));
  assert.match(smuggled.message, /action goes beside args/);
  const odd = refused(() => toolInput(artifact, { action: 'move', url: 'u', args: { folder: '/tmp/x' } }));
  assert.match(odd.message, /move takes no folder/);
  assert.match(String(odd.fix), /move takes url, library_folder, from/);
  assert.match(refused(() => toolInput(artifact, { action: 'move', args: ['u'] })).message, /args is an object/);
  // The other apps may add names of their own beside action; the lean tools say what they take.
  assert.deepEqual(toolInput(artifact, { action: 'list', toolSummary: 'Lists' }), { action: 'list', toolSummary: 'Lists' });
  assert.match(refused(() => toolInput(artifact, { action: 'list', colour: 'red' }, { strict: true })).message, /list takes no colour/);
  // One that another action takes is passed over, as ever.
  assert.deepEqual(toolInput(artifact, { action: 'list', panel: 'export' }, { strict: true }), { action: 'list', panel: 'export' });
});

test('values as models write them: JSON in a text, "null" for no sha256, and type for the type to create', () => {
  const written = toolInput(artifact, { action: 'publish', type_url: 'open-artifacts://type/page', capabilities: '{"db": true}', title: '{"a": 1}' });
  assert.deepEqual(written, { action: 'publish', type_url: 'open-artifacts://type/page', capabilities: { db: true }, title: '{"a": 1}' });
  assert.deepEqual(toolInput(artifact, { url: 'u', files: { 'a.md': '{"x": 1}' }, if_match: { 'a.md': 'null', 'b.md': '*' }, check: 'true' }), { url: 'u', files: { 'a.md': '{"x": 1}' }, if_match: { 'a.md': null, 'b.md': '*' }, check: true });
  assert.equal(toolInput(tool('ArtifactData'), { action: 'set', url: 'u', path: 'a/b', data: {}, if_match: 'null' }).if_match, null);
  assert.deepEqual(toolInput(tool('ArtifactData'), { action: 'batch', url: 'u', writes: '[{"op": "set", "path": "a/b", "data": "{}", "if_match": "null"}]' }).writes, [{ op: 'set', path: 'a/b', data: {}, if_match: null }]);
  assert.equal(toolInput(artifact, { action: 'read', url: 'u', limit: 'many' }).limit, 'many', 'left for the tool to refuse');
  assert.deepEqual(toolInput(artifact, { action: 'publish', type: 'slides', title: 'Q3' }), { action: 'publish', type_url: 'slides', title: 'Q3' });
  assert.deepEqual(toolInput(artifact, { action: 'quickstart', type: 'slides' }), { action: 'quickstart', type: 'slides' });
});
