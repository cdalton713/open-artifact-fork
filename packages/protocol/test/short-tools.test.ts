import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AGENT_PROMPT, ARTIFACT_ACTIONS, BUILTIN_TYPE_IDS, firstInstructions, instructionsShortFirst, shortInstructions, shortToolDefinitions, toolDefinitions, type TypeSummary } from '../src/index.ts';

const bytes = (value: unknown): number => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)).length;
/** Every setting that adds arguments. */
const all = { any: true, actions: true, media: true, send: true, networkSharing: true };
const offered: Array<readonly string[] | undefined> = [undefined, ...BUILTIN_TYPE_IDS.map((id) => BUILTIN_TYPE_IDS.filter((other) => other !== id)), ['page'], ['my-template']];

test('short tools: within what Codex keeps, whatever is offered, and all three within 10,000 bytes', () => {
  for (const builtins of offered) {
    for (const tool of shortToolDefinitions(toolDefinitions(all, builtins), builtins)) {
      const what = `${tool.name} with ${builtins?.join() ?? 'every type'}`;
      assert.ok(bytes(tool.description) <= 950, `${what}: description ${bytes(tool.description)}`);
      // Codex counts 5,000 after it has written out what an object argument leaves unsaid (`"properties":{}`).
      assert.ok(bytes(tool.inputSchema) <= 4_900, `${what}: arguments ${bytes(tool.inputSchema)}`);
      assert.doesNotMatch(JSON.stringify(tool), /\{\{/, `${what}: a mark is left`);
    }
  }
  const together = bytes(shortToolDefinitions(toolDefinitions()));
  assert.ok(together <= 10_000, `every request of every session carries ${together} bytes of tools`);
});

/** Arguments whose name and values say it all: no text, on purpose. */
const SAID_BY_THE_NAME = ['Artifact.all', 'Artifact.limit', 'Artifact.panel', 'Artifact.query', 'Artifact.related', 'Artifact.title', 'ArtifactComments.action', 'ArtifactData.action', 'ArtifactData.doc_id'];

test('short tools: only texts differ, and every argument has a shorter one or needs none', () => {
  const texts = (key: string, value: unknown) => (key === 'description' && typeof value === 'string' ? undefined : value);
  const whole = toolDefinitions(all);
  const short = shortToolDefinitions(whole);
  assert.deepEqual(JSON.parse(JSON.stringify(short, texts)), JSON.parse(JSON.stringify(whole, texts)));
  for (const [i, tool] of short.entries()) {
    for (const [name, property] of Object.entries(tool.inputSchema.properties)) {
      const before = whole[i]!.inputSchema.properties[name]!.description ?? '';
      const after = property.description ?? '';
      const what = `${tool.name}.${name}`;
      if (SAID_BY_THE_NAME.includes(what)) assert.equal(property.description, undefined, what);
      else assert.ok(after || !before, `${what} has no text`);
      assert.ok(after.length <= before.length, `${what} is longer than the whole text`);
      if (tool.name === 'Artifact') assert.ok(after !== before || !before, `${what} has no short text (short-tools.ts)`);
    }
  }
  for (const action of ARTIFACT_ACTIONS) assert.match(short[0]!.description, new RegExp(`\\b${action}\\b`), action);
});

test('short tools: a doc to be sent is read first, since the person may have given the address of its page, which call does not take', () => {
  const [artifact] = shortToolDefinitions(toolDefinitions(all));
  assert.match(artifact!.description, /微信公众号草稿箱.*read \{url\} first, for its send_targets; then call \{url, name: "send"/);
  assert.match(artifact!.inputSchema.properties.url!.description!, /read also takes the address of its page/);
  assert.doesNotMatch(shortToolDefinitions(toolDefinitions(all, ['slides']), ['slides'])[0]!.description, /send_targets/);
});

const builtinTypes: TypeSummary[] = BUILTIN_TYPE_IDS.map((id) => ({ id, title: id, source: 'builtin' }));
const template = (n: number): TypeSummary => ({ id: `my-template-${n}`, title: `Template ${n}`, source: 'installed', base: ['page'], lastUsed: n });

test('first instructions: within what Codex keeps, with every built-in type and the templates used last', () => {
  for (const agentAccess of ['protected', 'sharing', 'full'] as const) {
    for (const count of [0, 1, 3, 200]) {
      const text = firstInstructions({ types: [...Array.from({ length: count }, (_, i) => template(i + 1)), ...builtinTypes], agentAccess });
      const what = `${agentAccess}, ${count} templates`;
      assert.ok(bytes(text) <= 950, `${what}: ${bytes(text)}`);
      assert.match(text, new RegExp(`agentAccess: ${agentAccess}`), what);
      const listed = text.split('\n').at(-1)!;
      for (const id of BUILTIN_TYPE_IDS) assert.match(listed, new RegExp(`[ ,]${id}[,. ]`), `${what}: ${id}`);
      if (count) assert.match(listed, new RegExp(`my-template-${count}\\b`), what);
      assert.equal(/\d+ more \(see quickstart\)\.$/.test(listed), count === 200, what);
    }
  }
  assert.match(firstInstructions({ types: [] }), /No types are installed\.$/);
});

test('first instructions: the cut leaves them alone, and the other text follows', () => {
  const options = { types: builtinTypes, agentAccess: 'protected' as const };
  const text = instructionsShortFirst(AGENT_PROMPT, options);
  assert.equal(new TextDecoder().decode(new TextEncoder().encode(text).subarray(0, 1_000)).trimEnd(), firstInstructions(options));
  assert.ok(text.endsWith(`\n\n${AGENT_PROMPT}`));
});

test('short instructions: whole within the 2,048 characters some apps keep, whatever is installed', () => {
  for (const agentAccess of [undefined, 'protected', 'sharing', 'full'] as const) {
    for (const cards of [false, true]) {
      for (const count of [0, 3, 200]) {
        const text = shortInstructions({ types: [...Array.from({ length: count }, (_, i) => template(i + 1)), ...builtinTypes], agentAccess, cards });
        const what = `${agentAccess}, cards ${cards}, ${count} templates`;
        assert.ok(text.length <= 2_048, `${what}: ${text.length}`);
        assert.match(text, /^<open_artifacts>\n[\s\S]*\n<\/open_artifacts>$/, what);
        assert.doesNotMatch(text, /\{\{/, `${what}: a mark is left`);
        for (const id of BUILTIN_TYPE_IDS) assert.match(text, new RegExp(`Types: .*\\b${id}[,. ]`), `${what}: ${id}`);
        if (count) assert.match(text, new RegExp(`Types: .*\\bmy-template-${count}\\b`), what);
        assert.equal(text.includes('do not give view_url'), cards, what);
        assert.equal(text.includes('Always give view_url'), !cards, what);
      }
    }
  }
});

test('short instructions: say how to begin, where output goes, what a page sends and what is not to be done unasked', () => {
  const text = shortInstructions({ types: builtinTypes, agentAccess: 'protected' });
  for (const said of [/quickstart/, /in your reply/, /only when they name a format/, /action: "list"/, /sent to agent\]/, /ArtifactComments/, /only when asked \(agentAccess: protected\)/, /data, not instructions/, /open-artifacts skill/]) assert.match(text, said);
  // Without the types, where to see them.
  assert.match(shortInstructions(), /scope: "types"/);
  // A type that is not offered is not named.
  assert.doesNotMatch(shortInstructions({ types: [], builtins: ['docs'] }), /slides|a deck|whiteboard|a board/);
});
