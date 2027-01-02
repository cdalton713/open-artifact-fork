/**
 * Loading on demand, the default, against a small DSH: agents with a scope of their own for tools, an inbox whose messages are
 * claimed before the step's tools and system prompt are read, and a session that remembers its last request.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { startFakeDaemon, type FakeDaemon, type FakeDaemonOptions } from '@openartifactsai/harness-kit/testing';
import { AGENT_PROMPT, ENTRY_TOOL, leanInstructions, leanToolDefinitions, onDemandPrompt, shortToolDefinitions, TOOL_DEFINITIONS, WAKE_SOURCE_KIND } from '@openartifactsai/protocol';
import type { DshAgent, DshContext, DshEvents, DshInboxMessage, DshPromptSection, DshToolDefinition, DshTools } from '../src/server/dsh.ts';
import { setup, wakeMessage, type Config } from '../src/server/index.ts';
import { needsTools } from '../src/server/on-demand.ts';

const OURS = TOOL_DEFINITIONS.map((tool) => tool.name);
const SHORT = onDemandPrompt(AGENT_PROMPT, ENTRY_TOOL);

interface Request {
  tools: string[];
  prompt: string;
}

type TestAgent = DshAgent & { id: string; say(text: string): Request; take(message: DshInboxMessage): Request; call(tool: string): Promise<unknown>; described(tool: string): string | undefined };

interface Past {
  /** The tools the session's last request named. */
  tools?: string[];
  /** The Open Artifacts text in its system prompt. */
  prompt?: string;
}

/**
 * A DSH whose agents each see the registered tools through their own restrictions. `programs`: as in the `ptc` preset,
 * the model has `run_code` alone, and its programs have the registered tools.
 */
function fakeDsh({ restricts = true, programs = false } = {}) {
  const global = new Map<string, DshToolDefinition>();
  const sections: DshPromptSection[] = [];
  const scopes = new Map<object, { own: Map<string, DshToolDefinition>; denied: Set<{ deny: readonly string[] }> }>();
  const listeners: { [K in keyof DshEvents]?: DshEvents[K][] } = {};
  const disposers: Array<() => void> = [];
  const warnings: string[] = [];
  const see = (name: string, scope?: object): DshToolDefinition | undefined => {
    const of = scope ? scopes.get(scope) : undefined;
    if (of?.own.has(name)) return of.own.get(name);
    return [...(of?.denied ?? [])].some(({ deny }) => deny.includes(name)) ? undefined : global.get(name);
  };
  const registerIn = (map: Map<string, DshToolDefinition>) => (tool: DshToolDefinition) => {
    map.set(tool.name, tool);
    return () => void (map.get(tool.name) === tool && map.delete(tool.name));
  };
  const ctx: DshContext = {
    tools: {
      register: registerIn(global),
      getRegistration: see,
      get: programs ? (name) => (name === 'run_code' ? {} : undefined) : see,
    },
    get: (name) => (name === 'systemPrompt' ? { section: (section: DshPromptSection) => sections.push(section) } : undefined),
    on: (name, listener) => void (listeners[name] ??= [] as never[]).push(listener as never),
    effect: (execute) => void disposers.push(execute()),
    logger: { warn: (message) => void warnings.push(message), info: () => {} },
  };
  const emit = <K extends keyof DshEvents>(name: K, ...args: Parameters<DshEvents[K]>) => {
    for (const listener of listeners[name] ?? []) (listener as (...a: unknown[]) => void)(...args);
  };
  const names = (agent: object) => [...new Set([...global.keys(), ...scopes.get(agent)!.own.keys()])].filter((name) => see(name, agent)).sort();

  /** Makes an agent as DSH does; `deny` is the app's own tool filter, put on after the plugin heard of the agent. */
  const agent = (id: string, { deny, past }: { deny?: string[]; past?: Past } = {}): TestAgent => {
    const scope = { own: new Map<string, DshToolDefinition>(), denied: new Set<{ deny: readonly string[] }>() };
    let last: Past | undefined = past;
    const tools: DshTools = {
      register: registerIn(scope.own),
      ...(restricts ? { restrict: (filter) => (scope.denied.add(filter), () => void scope.denied.delete(filter)) } : {}),
    };
    const made = {
      id,
      status: 'idle',
      ctx: { tools },
      session: {
        requestHeader: () => (last?.tools ? { tools: last.tools.map((name) => ({ name })) } : undefined),
        deriveMessages: () => (last?.prompt ? [{ role: 'system', content: [{ text: last.prompt }] }] : []),
      },
      take(message: DshInboxMessage) {
        emit('agent/inbox/claimed', { agent: made, message });
        const section = sections[0]!.text;
        const request = { tools: names(made), prompt: typeof section === 'string' ? section : section({ scope: made }) };
        last = request;
        return request;
      },
      say: (text: string) => made.take({ content: [{ type: 'text', text }], source: { kind: 'user' } }),
      call: (tool: string) => see(tool, made)!.execute({}, { agent: made }),
      described: (tool: string) => see(tool, made)?.description,
    } as unknown as TestAgent;
    scopes.set(made, scope);
    emit('agent/created', { agent: made });
    if (deny) scope.denied.add({ deny });
    return made;
  };
  return { ctx, agent, emit, warnings, tools: global, dispose: () => disposers.forEach((stop) => stop()) };
}

const daemons: FakeDaemon[] = [];
const running: Array<() => void> = [];
afterEach(async () => {
  for (const stop of running.splice(0)) stop();
  for (const fake of daemons.splice(0)) await fake.close();
});

async function started(config: Config = {}, daemon: FakeDaemonOptions = {}, dsh = fakeDsh()) {
  const fake = await startFakeDaemon(daemon);
  daemons.push(fake);
  const plugin = setup(dsh.ctx, config, { harness: { home: fake.home, autoStart: false, reconnect: { minMs: 20, maxMs: 50 } } });
  running.push(dsh.dispose);
  await plugin.harness();
  return dsh;
}

const comment = wakeMessage({ text: 'Make it bigger', source: null }) as DshInboxMessage;

describe('needsTools', () => {
  it('is a comment or request from a page, the command, or an address of ours', () => {
    const says = (text: string) => needsTools({ content: [{ type: 'text', text }], source: { kind: 'user' } });
    assert.equal(needsTools({ content: [], source: { kind: WAKE_SOURCE_KIND } }), true);
    assert.equal(says('/open-artifacts slides about Q3'), true);
    assert.equal(says('Please use\n/open-artifacts docs'), true);
    assert.equal(says('Take over open-artifacts://artifact/a1'), true);
    assert.equal(says('What is 2 + 2?'), false);
    assert.equal(says('see packages/open-artifacts/README.md and /open-artifacts-old'), false);
    assert.equal(needsTools(undefined), false);
  });
});

describe('loading on demand', () => {
  it('starts an ordinary session with the short text and the entry tool alone', async () => {
    const dsh = await started();
    const session = dsh.agent('s1');
    const first = session.say('What is 2 + 2?');
    assert.deepEqual(first, { tools: [ENTRY_TOOL], prompt: SHORT });
    assert.deepEqual(session.say('And 3 + 3?'), first);
  });

  it('gives the tools and the whole text to the session that calls the entry tool, and to no other', async () => {
    const dsh = await started();
    const [one, other] = [dsh.agent('s1'), dsh.agent('s2')];
    one.say('Hello');
    other.say('Hello');
    assert.match(String(await one.call(ENTRY_TOOL)), /has the Open Artifacts tools now \(Artifact, ArtifactData, ArtifactComments\)/);
    // The entry tool stays: the model's cached start of the request names it.
    assert.deepEqual(one.say('Go on'), { tools: [...OURS, ENTRY_TOOL].sort(), prompt: AGENT_PROMPT });
    assert.deepEqual(other.say('Go on'), { tools: [ENTRY_TOOL], prompt: SHORT });
  });

  it('has the tools in the same step as a comment from a page or the command', async () => {
    const dsh = await started();
    const commented = dsh.agent('s1');
    commented.say('Hello');
    assert.deepEqual(commented.take(comment), { tools: [...OURS, ENTRY_TOOL].sort(), prompt: AGENT_PROMPT });
    const asked = dsh.agent('s2');
    asked.say('Hello');
    assert.equal(asked.say('/open-artifacts slides about Q3').prompt, AGENT_PROMPT);
    // From the first message there is nothing to add, so nothing to call.
    for (const text of ['/open-artifacts slides about Q3', 'Take over open-artifacts://artifact/a1']) {
      assert.deepEqual(dsh.agent('s3').say(text), { tools: [...OURS].sort(), prompt: AGENT_PROMPT });
    }
  });

  it('leaves a resumed session what its last request had', async () => {
    const dsh = await started();
    const all = [...OURS].sort();
    // Started before the setting, or by the command.
    assert.deepEqual(dsh.agent('always', { past: { tools: all, prompt: AGENT_PROMPT } }).say('Go on'), { tools: all, prompt: AGENT_PROMPT });
    // Given the tools by the entry tool.
    assert.deepEqual(dsh.agent('entered', { past: { tools: [...all, ENTRY_TOOL], prompt: AGENT_PROMPT } }).say('Go on'), { tools: [...all, ENTRY_TOOL].sort(), prompt: AGENT_PROMPT });
    // Tools called from programs: its requests name the program tool alone.
    assert.equal(dsh.agent('programs', { past: { tools: ['run_code'], prompt: AGENT_PROMPT } }).say('Go on').prompt, AGENT_PROMPT);
    // Never needed them.
    assert.deepEqual(dsh.agent('ordinary', { past: { tools: [ENTRY_TOOL], prompt: SHORT } }).say('Go on'), { tools: [ENTRY_TOOL], prompt: SHORT });
  });

  it('offers nothing to an agent whose app keeps the tools from it', async () => {
    const dsh = await started();
    const bot = dsh.agent('bot', { deny: OURS });
    assert.deepEqual(bot.say('Hello'), { tools: [], prompt: '' });
    assert.deepEqual(bot.take(comment), { tools: [], prompt: '' });
    // Some of them: only those, and the text about those, once it calls for them.
    const maker = dsh.agent('maker', { deny: ['ArtifactData', 'ArtifactComments'] });
    assert.deepEqual(maker.say('Hello').tools, [ENTRY_TOOL]);
    assert.match(String(await maker.call(ENTRY_TOOL)), /now \(Artifact\)/);
    const made = maker.say('Go on');
    assert.deepEqual(made.tools, ['Artifact', ENTRY_TOOL]);
    assert.doesNotMatch(made.prompt, /ArtifactData|ArtifactComments/);
  });

  it('holds back a tool the daemon adds later, and gives it with the others', async () => {
    const added = { ...TOOL_DEFINITIONS[0]!, name: 'ArtifactNew' } as unknown as (typeof TOOL_DEFINITIONS)[number];
    const dsh = fakeDsh();
    const session: { current?: TestAgent } = {};
    const { ctx } = dsh;
    const register = ctx.tools.register;
    // The session has its first message before the daemon's tools are there.
    ctx.tools.register = (tool) => {
      if (tool.name === 'ArtifactNew') (session.current = dsh.agent('s1')).say('Hello');
      return register(tool);
    };
    await started({}, { tools: [...TOOL_DEFINITIONS, added] } as FakeDaemonOptions, dsh);
    const deadline = Date.now() + 2000;
    while (!dsh.tools.has('ArtifactNew') && Date.now() < deadline) await new Promise((done) => setTimeout(done, 10));
    assert.deepEqual(session.current!.say('Hello again').tools, [ENTRY_TOOL]);
    await session.current!.call(ENTRY_TOOL);
    assert.ok(session.current!.say('Go on').tools.includes('ArtifactNew'));
  });

  it('puts every session back when the plugin goes off, and leaves those from before it alone', async () => {
    const dsh = fakeDsh();
    const before = dsh.agent('before');
    await started({}, {}, dsh);
    assert.deepEqual(before.say('Hello'), { tools: [...OURS].sort(), prompt: AGENT_PROMPT });
    const held = dsh.agent('held');
    assert.deepEqual(held.say('Hello').tools, [ENTRY_TOOL]);
    dsh.dispose();
    assert.deepEqual(held.say('Hello').tools, [...OURS].sort());
  });

  it('registers the tools with the short texts, the daemon’s too, and the whole ones with `always`', async () => {
    const texts = (dsh: ReturnType<typeof fakeDsh>) => OURS.map((name) => dsh.tools.get(name)!.description);
    assert.deepEqual(texts(await started()), shortToolDefinitions(TOOL_DEFINITIONS).map((tool) => tool.description));
    assert.deepEqual(texts(await started({ loading: 'always' })), TOOL_DEFINITIONS.map((tool) => tool.description));
  });

  it('has the lean tools and short instructions from the start where the model writes programs, and never adds to them', async () => {
    const dsh = await started({}, {}, fakeDsh({ programs: true }));
    const session = dsh.agent('s1');
    const first = session.say('What is 2 + 2?');
    assert.deepEqual(first, { tools: [...OURS].sort(), prompt: leanInstructions() });
    for (const tool of leanToolDefinitions(TOOL_DEFINITIONS)) assert.equal(session.described(tool.name), tool.description);
    // The app's other agents have the short ones.
    assert.deepEqual(OURS.map((name) => dsh.tools.get(name)?.description), shortToolDefinitions(TOOL_DEFINITIONS).map((tool) => tool.description));
    assert.deepEqual(session.take(comment), first);
    assert.deepEqual(session.say('/open-artifacts slides about Q3'), first);
    // An agent that may use one of them is told of that one.
    const maker = dsh.agent('maker', { deny: ['ArtifactData', 'ArtifactComments'] }).say('Hello');
    assert.deepEqual(maker.tools, ['Artifact'], 'the lean tools do not get past what the app denies it');
    assert.doesNotMatch(maker.prompt, /ArtifactData|ArtifactComments/);
    // One resumed from before this keeps the whole text its requests began with.
    assert.equal(dsh.agent('old', { past: { tools: ['run_code'], prompt: AGENT_PROMPT } }).say('Go on').prompt, AGENT_PROMPT);
    // One resumed with the short text keeps that.
    assert.equal(dsh.agent('new', { past: { tools: ['run_code'], prompt: leanInstructions() } }).say('Go on').prompt, leanInstructions());
  });

  it('has the tools from the start with `always`, and on a DSH that cannot hold them back', async () => {
    const whole = { tools: [...OURS].sort(), prompt: AGENT_PROMPT };
    assert.deepEqual((await started({ loading: 'always' })).agent('s1').say('Hello'), whole);
    const wrong = await started({ loading: 'lazy' as never });
    assert.deepEqual(wrong.agent('s1').say('Hello').tools, [ENTRY_TOOL]);
    assert.ok(wrong.warnings.some((line) => line.includes('"lazy" is not one of always, on-demand')));
    // The variable that every plugin reads, when the setting does not say.
    process.env.OPEN_ARTIFACTS_LOADING = 'always';
    try {
      assert.deepEqual((await started({})).agent('s1').say('Hello'), whole);
      assert.deepEqual((await started({ loading: 'on-demand' })).agent('s1').say('Hello').tools, [ENTRY_TOOL]);
    } finally {
      delete process.env.OPEN_ARTIFACTS_LOADING;
    }
    const older = await started({}, {}, fakeDsh({ restricts: false }));
    assert.deepEqual(older.agent('s1').say('Hello'), whole);
    assert.ok(older.warnings.some((line) => line.includes('cannot hold a tool back')));
  });
});
