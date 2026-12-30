/**
 * Loading on demand in Pi, against a small Pi: a session whose active tools follow Pi's rules (`registerTool`,
 * `setActiveTools`, `--tools`, `--exclude-tools`, what a resumed session restores), and turns whose prompt sections are
 * put together when they start while the tools are read again for every request. `e2e/pi.test.mjs` does the same in the
 * real `pi`.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { startFakeDaemon } from '@openartifactsai/harness-kit/testing';
import { AGENT_PROMPT, ENTRY_TOOL, onDemandPrompt, shortToolDefinitions, TOOL_DEFINITIONS, type ToolDefinition } from '@openartifactsai/protocol';
import { openArtifacts, PROMPT_SECTION, promptSection, type OpenArtifactsPiOptions } from '../src/extension.ts';
import type { PiCommand, PiContext, PiExtensionAPI, PiSessionEntry, PiTool } from '../src/pi.ts';

const SESSION = 'pi-session-1';
const OURS = TOOL_DEFINITIONS.map((d) => d.name as string);
const WHOLE = promptSection(AGENT_PROMPT);
const SHORT = promptSection(onDemandPrompt(AGENT_PROMPT, ENTRY_TOOL));
const OWN = ['read', 'bash'];

interface SessionOptions {
  /** `--tools`: the only tools there are, all active. */
  only?: string[];
  /** `--exclude-tools`: never registered. */
  exclude?: string[];
  /** The tools a resumed session had, and its history. */
  resumed?: { tools: string[]; branch?: PiSessionEntry[] };
}

let cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step();
  cleanup = [];
});

const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function piSession({ only, exclude = [], resumed }: SessionOptions = {}) {
  const tools = new Map<string, PiTool | null>(OWN.filter((name) => !only || only.includes(name)).map((name) => [name, null]));
  let active = [...tools.keys()];
  const commands = new Map<string, PiCommand>();
  const handlers = new Map<string, Array<(event: unknown, ctx: PiContext) => unknown>>();
  const branch: PiSessionEntry[] = [...(resumed?.branch ?? [])];
  const sent: Array<{ text: string; active: string[] }> = [];
  let idle = true;
  /** The running turn's section: Pi puts it together once. */
  let section: string | undefined;
  const ctx: PiContext = {
    cwd: tmpdir(),
    hasUI: false,
    sessionManager: { getSessionId: () => SESSION, getBranch: () => [...branch] },
    isIdle: () => idle,
    ui: { notify: () => undefined },
  };
  const api = {
    registerTool(tool: PiTool) {
      if (exclude.includes(tool.name) || (only && !only.includes(tool.name))) return;
      if (!tools.has(tool.name) && (only || tool.defaultActive !== false)) active.push(tool.name);
      tools.set(tool.name, tool);
    },
    getActiveTools: () => [...active],
    getAllTools: () => [...tools.keys()].map((name) => ({ name })),
    setActiveTools(names: string[]) {
      active = [...new Set([...active.filter((name) => names.includes(name)), ...names])].filter((name) => tools.has(name));
    },
    registerCommand: (name: string, command: PiCommand) => commands.set(name, command),
    sendMessage: ({ content }: { content: string }) => sent.push({ text: content, active: [...active] }),
    sendUserMessage: (text: string) => sent.push({ text, active: [...active] }),
    on: (event: string, handler: (event: unknown, ctx: PiContext) => unknown) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
  } as unknown as PiExtensionAPI;
  const emit = async (event: string, payload: unknown = {}): Promise<void> => {
    for (const handler of handlers.get(event) ?? []) await handler(payload, ctx);
  };
  /** The next request to the model: its tools now, and the section of its turn. */
  const request = () => ({ tools: [...active], section });
  return {
    api,
    commands,
    sent,
    emit,
    request,
    described: () => OURS.map((name) => tools.get(name)?.description),
    setActive: (names: string[]) => (active = [...names]),
    setIdle: (value: boolean) => (idle = value),
    /** Pi loads the extension and starts the session. */
    async start(options: OpenArtifactsPiOptions = {}) {
      openArtifacts({ home: tempDir('oa-pi-home-'), runtime: null, ...options })(api);
      if (resumed) {
        // Pi's own rule: the recorded tools, and the ones registered since that are active by themselves.
        const known = new Set(resumed.tools);
        active = [...resumed.tools.filter((name) => tools.has(name)), ...[...tools].filter(([name, tool]) => tool && !known.has(name) && tool.defaultActive !== false).map(([name]) => name)];
      }
      cleanup.push(() => emit('session_shutdown', { reason: 'quit' }));
      await emit('session_start', { reason: resumed ? 'resume' : 'startup' });
      return this;
    },
    /** The person writes: a turn starts, and this is its first request. */
    async say(text: string) {
      await emit('input', { text });
      const systemPromptOptions = { sections: {} as Record<string, string>, selectedTools: [...active] };
      await emit('before_agent_start', { systemPromptOptions });
      section = systemPromptOptions.sections[PROMPT_SECTION];
      return request();
    },
    /** The model calls a tool in the running turn. */
    async call(name: string): Promise<string> {
      const { content, details } = await tools.get(name)!.execute('call-1', {}, undefined, undefined, ctx);
      branch.push({ type: 'message', message: { role: 'toolResult', toolName: name, isError: false, details } });
      return content.map((block) => block.text).join('');
    },
    compact: () => branch.push({ type: 'compaction' }),
  };
}

describe('pi: the tools on demand', () => {
  it('starts an ordinary session with the short text and the entry tool alone', async () => {
    const pi = await piSession().start();
    const first = await pi.say('What is 2 + 2?');
    assert.deepEqual(first, { tools: [...OWN, ENTRY_TOOL], section: SHORT });
    assert.deepEqual(await pi.say('And 3 + 3?'), first);
  });

  it('gives the tools to the session that calls the entry tool, with their instructions in its answer', async () => {
    const pi = await piSession().start();
    await pi.say('Hello');
    const answer = await pi.call(ENTRY_TOOL);
    assert.match(answer, /^This session has the Open Artifacts tools now \(Artifact, ArtifactData, ArtifactComments\)/);
    assert.ok(answer.endsWith(`\n\n${AGENT_PROMPT}`));
    // The same turn's next request. The entry tool stays: the start the model has cached names it.
    assert.deepEqual(pi.request().tools, [...OWN, ENTRY_TOOL, ...OURS]);
    // The instructions are not said twice, by the prompt or by another call.
    assert.deepEqual(await pi.say('Go on'), { tools: [...OWN, ENTRY_TOOL, ...OURS], section: SHORT });
    assert.match(await pi.call(ENTRY_TOOL), /given earlier in this conversation/);
    // A compaction took them out of the conversation: the prompt has them.
    pi.compact();
    assert.equal((await pi.say('Go on')).section, WHOLE);
  });

  it('has the tools and their instructions in the same request as the command or an address', async () => {
    for (const text of ['/skill:open-artifacts slides about Q3', 'Take over open-artifacts://artifact/a1']) {
      // From the first message there is nothing to add, so nothing to call.
      assert.deepEqual(await (await piSession().start()).say(text), { tools: [...OWN, ...OURS], section: WHOLE });
      const later = await piSession().start();
      await later.say('Hello');
      assert.deepEqual(await later.say(text), { tools: [...OWN, ENTRY_TOOL, ...OURS], section: WHOLE });
    }
    const pi = await piSession().start();
    await pi.commands.get('open-artifacts')!.handler('slides about Q3', { isIdle: () => true } as PiContext);
    assert.deepEqual(pi.sent, [{ text: '/skill:open-artifacts /open-artifacts slides about Q3', active: [...OWN, ...OURS] }]);
    const other = await piSession().start();
    assert.equal((await other.say('see packages/open-artifacts/README.md')).section, SHORT);
  });

  it('has the tools before a comment from a page reaches the session', async () => {
    const daemon = await startFakeDaemon();
    cleanup.push(() => daemon.close());
    for (const kind of ['owner', 'collaborator']) {
      const pi = await piSession().start({ home: daemon.home });
      await daemon.waitFor('session.attach');
      await pi.say('Hello');
      assert.deepEqual(await daemon.wake({ session: SESSION, text: 'Make it bigger', source: { reason: 'comment', from: { kind } } as never }), { status: 'resumed' });
      assert.deepEqual(pi.sent, [{ text: 'Make it bigger', active: [...OWN, ENTRY_TOOL, ...OURS] }]);
      await pi.emit('session_shutdown', { reason: 'quit' });
    }
  });

  it('gives the instructions in a call when the tools came in the middle of a turn', async () => {
    const pi = await piSession().start();
    await pi.say('Hello');
    pi.setIdle(false);
    await pi.emit('input', { text: 'and open-artifacts://artifact/a1' });
    assert.deepEqual(pi.request(), { tools: [...OWN, ENTRY_TOOL, ...OURS], section: SHORT });
    assert.ok((await pi.call(ENTRY_TOOL)).endsWith(AGENT_PROMPT));
  });

  it('gives the tools to a model that reads the skill by itself', async () => {
    const skillsDir = tempDir('oa-pi-skills-');
    const pi = await piSession().start({ skillsDir });
    await pi.say('Make a deck');
    await pi.emit('tool_result', { toolName: 'read', input: { path: 'README.md' }, isError: false });
    assert.deepEqual(pi.request().tools, [...OWN, ENTRY_TOOL]);
    await pi.emit('tool_result', { toolName: 'read', input: { path: join(skillsDir, 'open-artifacts', 'SKILL.md') }, isError: false });
    assert.deepEqual(pi.request().tools, [...OWN, ENTRY_TOOL, ...OURS]);
  });

  it('leaves a resumed session what it had', async () => {
    // From before this version, or by the command: nothing is added to it.
    const always = await piSession({ resumed: { tools: [...OWN, ...OURS] } }).start();
    assert.deepEqual(await always.say('Go on'), { tools: [...OWN, ...OURS], section: WHOLE });
    // By the entry tool, whose answer is in its history.
    const answered: PiSessionEntry = { type: 'message', message: { role: 'toolResult', toolName: ENTRY_TOOL, isError: false, details: { tools: OURS, instructions: true } } };
    const entered = await piSession({ resumed: { tools: [...OWN, ENTRY_TOOL, ...OURS], branch: [answered] } }).start();
    assert.deepEqual(await entered.say('Go on'), { tools: [...OWN, ENTRY_TOOL, ...OURS], section: SHORT });
    // Never needed them, and then does.
    const ordinary = await piSession({ resumed: { tools: [...OWN, ENTRY_TOOL] } }).start();
    assert.deepEqual(await ordinary.say('Go on'), { tools: [...OWN, ENTRY_TOOL], section: SHORT });
    assert.deepEqual((await ordinary.say('open-artifacts://artifact/a1')).tools, [...OWN, ENTRY_TOOL, ...OURS]);
  });

  it('keeps to the tools the person or another extension chose', async () => {
    // Without the artifact tools there is nothing to say, and nothing to call.
    for (const options of [{ only: ['read'] }, { exclude: OURS }]) {
      const pi = await piSession(options).start();
      const own = options.only ?? OWN;
      assert.deepEqual(await pi.say('/skill:open-artifacts slides'), { tools: own, section: undefined });
    }
    // Named: from the start, and the text about those alone.
    const named = await (await piSession({ only: ['read', 'Artifact'] }).start()).say('Hello');
    assert.deepEqual(named.tools, ['read', 'Artifact']);
    assert.match(named.section!, /with the Artifact tool\./);
    // Some of them: only those, once it calls for them.
    const some = await piSession({ exclude: ['ArtifactData', 'ArtifactComments'] }).start();
    assert.deepEqual((await some.say('Hello')).tools, [...OWN, ENTRY_TOOL]);
    assert.match(await some.call(ENTRY_TOOL), /now \(Artifact\)/);
    assert.deepEqual(some.request().tools, [...OWN, ENTRY_TOOL, 'Artifact']);
    // No entry tool to call: from the start.
    assert.deepEqual(await (await piSession({ exclude: [ENTRY_TOOL] }).start()).say('Hello'), { tools: [...OWN, ...OURS], section: WHOLE });
    // Another extension's set (a plan mode) stays as it chose it.
    const planning = await piSession().start();
    planning.setActive(['read']);
    assert.deepEqual(await planning.say('/skill:open-artifacts slides'), { tools: ['read'], section: undefined });
  });

  it('registers the tools with the short texts, and the whole ones with loading: always', async () => {
    const texts = (from: { described: () => Array<string | undefined> }) => from.described();
    const daemon = await startFakeDaemon();
    cleanup.push(() => daemon.close());
    const waiting = piSession();
    await waiting.start({ home: daemon.home });
    assert.deepEqual((await daemon.waitFor('tools.list')).params, { short: true });
    await daemon.waitFor('skill.get');
    assert.deepEqual(texts(waiting), shortToolDefinitions(TOOL_DEFINITIONS).map((tool) => tool.description));
    const always = piSession();
    await always.start({ loading: 'always' });
    assert.deepEqual(texts(always), TOOL_DEFINITIONS.map((tool) => tool.description));
  });

  it('keeps the tools, with one more, when the daemon describes them differently', async () => {
    const added = { ...TOOL_DEFINITIONS[0]!, name: 'ArtifactNew' } as unknown as ToolDefinition;
    const daemon = await startFakeDaemon({ tools: [...TOOL_DEFINITIONS, added] });
    cleanup.push(() => daemon.close());
    const settled = async (check: () => boolean) => {
      for (let i = 0; i < 200 && !check(); i++) await new Promise((done) => setTimeout(done, 10));
    };
    const waiting = await piSession().start({ home: daemon.home });
    await settled(() => waiting.api.getAllTools().some((tool) => tool.name === 'ArtifactNew'));
    assert.deepEqual((await waiting.say('Hello')).tools, [...OWN, ENTRY_TOOL]);
    const has = piSession();
    const starting = has.start({ home: daemon.home });
    await has.emit('input', { text: 'open-artifacts://artifact/a1' });
    await starting;
    await has.emit('input', { text: 'open-artifacts://artifact/a1' });
    await settled(() => has.api.getActiveTools().includes('ArtifactNew'));
    assert.deepEqual(has.request().tools, [...OWN, ...OURS, 'ArtifactNew']);
  });

  it('has the tools from the start with loading: always, by the option or OPEN_ARTIFACTS_LOADING', async () => {
    const whole = { tools: [...OWN, ...OURS], section: WHOLE };
    const always = await piSession().start({ loading: 'always' });
    assert.deepEqual(await always.say('Hello'), whole);
    assert.ok(!always.api.getAllTools().some((tool) => tool.name === ENTRY_TOOL));
    process.env.OPEN_ARTIFACTS_LOADING = 'always';
    try {
      assert.deepEqual(await (await piSession().start()).say('Hello'), whole);
      assert.equal((await (await piSession().start({ loading: 'on-demand' })).say('Hello')).section, SHORT);
      process.env.OPEN_ARTIFACTS_LOADING = 'lazy';
      const lines: string[] = [];
      assert.equal((await (await piSession().start({ log: (line) => lines.push(line) })).say('Hello')).section, SHORT);
      assert.ok(lines.some((line) => line.includes('OPEN_ARTIFACTS_LOADING: "lazy" is not one of always, on-demand')));
    } finally {
      delete process.env.OPEN_ARTIFACTS_LOADING;
    }
  });
});
