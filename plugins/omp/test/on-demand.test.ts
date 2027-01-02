/**
 * Loading on demand in OMP, against a small OMP: a session whose active tools follow OMP's rules (`defaultInactive`,
 * `setActiveTools`, an explicit tool list, `/new` and `/resume` in place), and turns whose system prompt is put together
 * when they start (`before_agent_start`, asked again when it changed the tools) while the tools are read again for every
 * request.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { startFakeDaemon } from '@openartifactsai/harness-kit/testing';
import { AGENT_PROMPT, ENTRY_TOOL, onDemandPrompt, shortToolDefinitions, TOOL_DEFINITIONS, type ToolDefinition } from '@openartifactsai/protocol';
import { openArtifacts, type OpenArtifactsOmpOptions } from '../src/extension.ts';
import { GIVEN_ENTRY } from '../src/on-demand.ts';
import type { OmpCommand, OmpContext, OmpExtensionAPI, OmpSessionEntry, OmpTool } from '../src/omp.ts';

const SESSION = 'omp-session-1';
const OURS = TOOL_DEFINITIONS.map((d) => d.name as string);
const SHORT = onDemandPrompt(AGENT_PROMPT, ENTRY_TOOL);
const OWN = ['read', 'bash'];

interface SessionOptions {
  /** An explicit list (`--tools`, an agent's own): the only active tools, `defaultInactive` or not. */
  only?: string[];
  /** Kept out of the registry. */
  exclude?: string[];
  /** The history of a resumed session. */
  branch?: OmpSessionEntry[];
  /** An OMP from before tools could be added later. */
  older?: boolean;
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

const result = (toolName: string, details?: unknown): OmpSessionEntry => ({ type: 'message', message: { role: 'toolResult', toolName, isError: false, details } });

function ompSession({ only, exclude = [], branch: past = [], older = false }: SessionOptions = {}) {
  const tools = new Map<string, OmpTool | null>(OWN.map((name) => [name, null]));
  let active = OWN.filter((name) => !only || only.includes(name));
  const commands = new Map<string, OmpCommand>();
  const handlers = new Map<string, Array<(event: unknown, ctx: OmpContext) => unknown>>();
  let branch: OmpSessionEntry[] = [...past];
  const sent: Array<{ text: string; active: string[] }> = [];
  let sessionId = SESSION;
  let idle = true;
  /** The running turn's text of ours: OMP takes the system prompt once. */
  let prompt: string | undefined;
  const ctx: OmpContext = {
    cwd: tmpdir(),
    mode: 'print',
    hasUI: false,
    sessionManager: { getSessionId: () => sessionId, getBranch: () => [...branch] },
    isIdle: () => idle,
  };
  const api = {
    registerTool(tool: OmpTool) {
      if (exclude.includes(tool.name)) return;
      const on = only ? only.includes(tool.name) : !tool.defaultInactive;
      // Registering an inactive tool again turns it off again.
      active = active.filter((name) => name !== tool.name);
      if (on) active.push(tool.name);
      tools.set(tool.name, tool);
    },
    getActiveTools: () => [...active],
    ...(older
      ? {}
      : {
          getAllTools: () => [...tools.keys()].map((name) => ({ name })),
          setActiveTools: async (names: string[]) => {
            await Promise.resolve();
            active = [...new Set(names)].filter((name) => tools.has(name));
          },
          appendEntry: (customType: string) => branch.push({ type: 'custom', customType }),
        }),
    registerCommand: (name: string, command: OmpCommand) => commands.set(name, command),
    sendMessage: ({ content }: { content: string }) => sent.push({ text: content, active: [...active] }),
    sendUserMessage: async (text: string) => void sent.push({ text, active: [...active] }),
    on: (event: string, handler: (event: unknown, ctx: OmpContext) => unknown) => handlers.set(event, [...(handlers.get(event) ?? []), handler]),
  } as unknown as OmpExtensionAPI;
  const emit = async (event: string, payload: unknown = {}): Promise<unknown[]> => {
    const answers = [];
    for (const handler of handlers.get(event) ?? []) answers.push(await handler(payload, ctx));
    return answers;
  };
  const request = () => ({ tools: [...active], prompt });
  return {
    api,
    commands,
    sent,
    emit,
    request,
    described: () => OURS.map((name) => tools.get(name)?.description),
    ctx,
    branch: () => branch,
    setActive: (names: string[]) => (active = [...names]),
    setIdle: (value: boolean) => (idle = value),
    async start(options: OpenArtifactsOmpOptions = {}) {
      openArtifacts({ home: tempDir('oa-omp-home-'), runtime: null, skillsDir: null, ...options })(api);
      cleanup.push(() => emit('session_shutdown', { reason: 'quit' }));
      await emit('session_start', { reason: 'startup' });
      return this;
    },
    /** `/new`, `/resume` or `/fork` in place: another history, the same active tools. */
    async change(id: string, history: OmpSessionEntry[] = []) {
      sessionId = id;
      branch = [...history];
      await emit('session_switch', { reason: 'new' });
    },
    /** The person writes: a turn starts, and this is its first request. */
    async say(text: string) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const before = active.join();
        const answers = (await emit('before_agent_start', { reason: 'prompt', prompt: text, systemPrompt: ['base'] })) as Array<{ systemPrompt: string[] } | undefined>;
        prompt = answers.at(-1)?.systemPrompt[1];
        if (active.join() === before) break;
      }
      return request();
    },
    /** The model calls a tool in the running turn. */
    async call(name: string): Promise<string> {
      const { content, details } = await tools.get(name)!.execute('call-1', {}, undefined, undefined, ctx);
      branch.push(result(name, details));
      return content.map((block) => (block as { text: string }).text).join('');
    },
  };
}

describe('omp: the tools on demand', () => {
  it('starts an ordinary session with the short text and the entry tool alone', async () => {
    const omp = await ompSession().start();
    const first = await omp.say('What is 2 + 2?');
    assert.deepEqual(first, { tools: [...OWN, ENTRY_TOOL], prompt: SHORT });
    assert.deepEqual(await omp.say('And 3 + 3?'), first);
    assert.deepEqual(omp.branch(), []);
  });

  it('gives the tools to the session that calls the entry tool, with their instructions in its answer', async () => {
    const omp = await ompSession().start();
    await omp.say('Hello');
    const answer = await omp.call(ENTRY_TOOL);
    assert.match(answer, /^This session has the Open Artifacts tools now \(Artifact, ArtifactData, ArtifactComments\)/);
    assert.ok(answer.endsWith(`\n\n${AGENT_PROMPT}`));
    assert.deepEqual(omp.request().tools, [...OWN, ENTRY_TOOL, ...OURS]);
    // The instructions are not said twice, by the prompt or by another call.
    assert.deepEqual(await omp.say('Go on'), { tools: [...OWN, ENTRY_TOOL, ...OURS], prompt: SHORT });
    assert.match(await omp.call(ENTRY_TOOL), /given earlier in this conversation/);
    // A compaction or /clear took them out of the conversation: the prompt has them.
    for (const type of ['compaction', 'reset_boundary']) {
      omp.branch().push({ type });
      assert.equal((await omp.say('Go on')).prompt, AGENT_PROMPT);
    }
  });

  it('has the tools and their instructions in the same request as an address, the command or a comment', async () => {
    // From the first message there is nothing to add, so nothing to call.
    assert.deepEqual(await (await ompSession().start()).say('Take over open-artifacts://artifact/a1'), { tools: [...OWN, ...OURS], prompt: AGENT_PROMPT });
    const later = await ompSession().start();
    await later.say('Hello');
    assert.deepEqual(await later.say('Take over open-artifacts://artifact/a1'), { tools: [...OWN, ENTRY_TOOL, ...OURS], prompt: AGENT_PROMPT });

    const asked = await ompSession().start();
    await asked.commands.get('open-artifacts')!.handler('slides about Q3', asked.ctx);
    await new Promise((done) => setTimeout(done, 10));
    assert.equal(asked.sent.length, 1);
    assert.match(asked.sent[0]!.text, /\n\n\/open-artifacts slides about Q3$/);
    assert.deepEqual(asked.sent[0]!.active, [...OWN, ...OURS]);

    const daemon = await startFakeDaemon();
    cleanup.push(() => daemon.close());
    for (const kind of ['owner', 'collaborator']) {
      const omp = await ompSession().start({ home: daemon.home });
      await daemon.waitFor('session.attach');
      await omp.say('Hello');
      assert.deepEqual(await daemon.wake({ session: SESSION, text: 'Make it bigger', source: { reason: 'comment', from: { kind } } as never }), { status: 'resumed' });
      assert.deepEqual(omp.sent, [{ text: 'Make it bigger', active: [...OWN, ENTRY_TOOL, ...OURS] }]);
      await omp.emit('session_shutdown', { reason: 'quit' });
    }
  });

  it('gives the tools to a model that reads the skill by itself', async () => {
    const skillsDir = tempDir('oa-omp-skills-');
    for (const path of ['skill://open-artifacts', join(skillsDir, 'open-artifacts', 'SKILL.md')]) {
      const omp = await ompSession().start({ skillsDir });
      await omp.say('Make a deck');
      await omp.emit('tool_result', { toolName: 'read', input: { path: 'README.md' }, isError: false });
      assert.deepEqual(omp.request().tools, [...OWN, ENTRY_TOOL]);
      await omp.emit('tool_result', { toolName: 'read', input: { path }, isError: false });
      assert.deepEqual(omp.request().tools, [...OWN, ENTRY_TOOL, ...OURS]);
    }
  });

  it('gives a resumed session the tools it had: OMP does not', async () => {
    const whole = { tools: [...OWN, ...OURS], prompt: AGENT_PROMPT };
    // From before this version, or by the command.
    assert.deepEqual(await (await ompSession({ branch: [result('Artifact')] }).start()).say('Go on'), whole);
    // By a comment nobody has answered yet.
    assert.deepEqual(await (await ompSession({ branch: [{ type: 'custom', customType: GIVEN_ENTRY }] }).start()).say('Go on'), whole);
    // By the entry tool, whose answer is in its history.
    const answered = result(ENTRY_TOOL, { tools: OURS, instructions: true });
    const entered = await ompSession({ branch: [{ type: 'custom', customType: GIVEN_ENTRY }, answered] }).start();
    assert.deepEqual(await entered.say('Go on'), { tools: [...OWN, ENTRY_TOOL, ...OURS], prompt: SHORT });
    // Never needed them.
    assert.deepEqual(await (await ompSession({ branch: [result('read')] }).start()).say('Go on'), { tools: [...OWN, ENTRY_TOOL], prompt: SHORT });
  });

  it('starts over with /new in place, and gives them back with /resume', async () => {
    const omp = await ompSession().start();
    await omp.say('open-artifacts://artifact/a1');
    const history = [...omp.branch()];
    await omp.change('omp-session-2');
    assert.deepEqual(await omp.say('Hello'), { tools: [...OWN, ENTRY_TOOL], prompt: SHORT });
    await omp.change(SESSION, history);
    assert.deepEqual((await omp.say('Go on')).tools, [...OWN, ...OURS]);
  });

  it('keeps to the tools the person, the agent or another extension chose', async () => {
    // Without the artifact tools there is nothing to say, and nothing to call.
    for (const only of [['read'], ['read', 'bash']]) assert.deepEqual(await (await ompSession({ only }).start()).say('open-artifacts://artifact/a1'), { tools: only, prompt: undefined });
    // Named: from the start, and the text about those alone; still there in the next session.
    const named = await ompSession({ only: ['read', 'Artifact'] }).start();
    const first = await named.say('Hello');
    assert.deepEqual(first.tools, ['read', 'Artifact']);
    assert.match(first.prompt!, /with the Artifact tool\./);
    await named.change('omp-session-2');
    assert.deepEqual(await named.say('Hello'), first);
    // Some of them: only those, once it calls for them.
    const some = await ompSession({ exclude: ['ArtifactData', 'ArtifactComments'] }).start();
    await some.say('Hello');
    assert.match(await some.call(ENTRY_TOOL), /now \(Artifact\)/);
    assert.deepEqual(some.request().tools, [...OWN, ENTRY_TOOL, 'Artifact']);
    // None of them: no small tool that leads nowhere.
    assert.deepEqual(await (await ompSession({ exclude: OURS }).start()).say('Hello'), { tools: OWN, prompt: undefined });
    // Another extension's set (a plan mode) stays as it chose it.
    const planning = await ompSession().start();
    planning.setActive(['read']);
    assert.deepEqual(await planning.say('open-artifacts://artifact/a1'), { tools: ['read'], prompt: undefined });
  });

  it('registers the tools with the short texts, and the whole ones with loading: always', async () => {
    const texts = (from: { described: () => Array<string | undefined> }) => from.described();
    const daemon = await startFakeDaemon();
    cleanup.push(() => daemon.close());
    const waiting = ompSession();
    await waiting.start({ home: daemon.home });
    assert.deepEqual((await daemon.waitFor('tools.list')).params, { short: true });
    await daemon.waitFor('skill.get');
    assert.deepEqual(texts(waiting), shortToolDefinitions(TOOL_DEFINITIONS).map((tool) => tool.description));
    const always = ompSession();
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
    const waiting = await ompSession().start({ home: daemon.home });
    await settled(() => waiting.api.getAllTools!().some((tool) => tool.name === 'ArtifactNew'));
    assert.deepEqual((await waiting.say('Hello')).tools, [...OWN, ENTRY_TOOL]);
    // Resumed with the tools before the daemon answers.
    const has = await ompSession({ branch: [result('Artifact')] }).start({ home: daemon.home });
    await settled(() => has.api.getActiveTools!().includes('ArtifactNew'));
    assert.deepEqual([...has.request().tools].sort(), [...OWN, ...OURS, 'ArtifactNew'].sort());
  });

  it('has the tools from the start with loading: always, and on an OMP that cannot add them later', async () => {
    const whole = { tools: [...OWN, ...OURS], prompt: AGENT_PROMPT };
    assert.deepEqual(await (await ompSession().start({ loading: 'always' })).say('Hello'), whole);
    const older = await ompSession({ older: true }).start();
    assert.deepEqual(await older.say('Hello'), whole);
    assert.deepEqual(older.described(), shortToolDefinitions(TOOL_DEFINITIONS).map((tool) => tool.description));
    process.env.OPEN_ARTIFACTS_LOADING = 'always';
    try {
      assert.deepEqual(await (await ompSession().start()).say('Hello'), whole);
    } finally {
      delete process.env.OPEN_ARTIFACTS_LOADING;
    }
  });
});
