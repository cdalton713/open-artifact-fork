/**
 * Pages' `sample` calls answered by agent apps, through the daemon: a kit adapter (`sample.create`, its deltas
 * streamed into the page, the consent dialog listing it first and preselected, `sample/used` and the usage record
 * naming it), the sending side (a round that runs out of time is cancelled at the adapter, deltas of rounds at once go
 * to their own round, a connection that drops ends its rounds), an MCP client over `POST`/`GET /mcp`
 * (`sampling/createMessage`), and a person's profile whose `generate` runs a fake command line.
 */

import { TEST_HOME, tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createHarness, type Harness } from '@openartifactsai/harness-kit';
import type { DaemonState, GrantAskEvent, ModelsListResponse, SampleLibraryEvent, SampleStreamEvent, SampleUsedEvent, SampleUsageRecord } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { addUserProfile } from '../src/harness-profiles.ts';
import { usageFile } from '../src/models/usage.ts';

const FAKE = join(import.meta.dirname, 'fixtures', 'fake-cli.mjs');

let daemon: Daemon;
let state: DaemonState;
const workspace = tempDir('open-artifacts-harness-sample-ws-');
const events: SampleLibraryEvent[] = [];
const stops: AbortController[] = [];
const hosts: Harness[] = [];
let n = 0;

async function stream(path: string, headers: Record<string, string>, onData: (data: string) => void, stop: AbortController): Promise<Response> {
  const response = await fetch(`${state.url}${path}`, { headers, signal: stop.signal });
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
          if (data) onData(data);
        }
      }
    } catch {
      /* stopped */
    }
  })();
  return response;
}

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
  const stop = new AbortController();
  stops.push(stop);
  await stream('/api/open-artifacts.events', { authorization: `Bearer ${state.token}` }, (data) => events.push(JSON.parse(data)), stop);
});

after(async () => {
  for (const host of hosts) host.close();
  for (const stop of stops) stop.abort();
  await daemon.close();
});

function artifact(harness: string): string {
  return daemon.store.create({ root: join(workspace, `s-${++n}`), type: 'greeter', owner: { harness, session: `chat-${n}`, workspace }, title: `Harness page ${n}` }).id;
}

const typeHeaders = (): Record<string, string> => ({ 'content-type': 'application/json', authorization: `Bearer ${daemon.typeToken('greeter')}` });

async function sample(id: string, input = 'Say hello'): Promise<{ lines: SampleStreamEvent[]; end: Promise<SampleStreamEvent>; abort(): void }> {
  const stop = new AbortController();
  const response = await fetch(`${state.url}/api/open-artifacts.type.sample`, {
    method: 'POST',
    headers: typeHeaders(),
    body: JSON.stringify({ id, view: `view-${++n}`, runtime: 'page', images: false, input, modelTier: 'default', options: { cache: false } }),
    signal: stop.signal,
  });
  const lines: SampleStreamEvent[] = [];
  const end = (async (): Promise<SampleStreamEvent> => {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let at: number;
        while ((at = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, at);
          buffer = buffer.slice(at + 1);
          if (line.trim()) lines.push(JSON.parse(line) as SampleStreamEvent);
        }
      }
    } catch {
      /* aborted */
    }
    return lines.at(-1)!;
  })();
  return { lines, end, abort: () => stop.abort() };
}

async function library(name: string, body?: unknown): Promise<any> {
  const response = await fetch(`${state.url}/api/open-artifacts.${name}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${state.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return response.json();
}

/** Allows the artifact with `provider`, recorded with who answers for it now (an MCP client's identity), as the dialog records it. */
const allow = (id: string, provider: string, who = daemon.models.harnessFacts(provider).who): void =>
  daemon.models.grants.allow('artifact', { artifactId: id, typeId: 'greeter' }, provider, false, who);

const records = (id: string): SampleUsageRecord[] =>
  readFileSync(usageFile(), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as SampleUsageRecord)
    .filter((r) => r.artifactId === id);

async function kitHost(harness: string, agentName: string, run: NonNullable<Parameters<typeof createHarness>[0]['sample']>['run'], caps = { stream: true }): Promise<Harness> {
  const host = await createHarness({ harness, agentName, home: TEST_HOME, autoStart: false, sample: { caps, run } });
  hosts.push(host);
  await until(() => daemon.harnesses.samplers().some((c) => c.harness === harness) || undefined);
  return host;
}

test('a kit adapter answers a page: listed first and preselected, streamed, and named in sample/used and usage', async () => {
  await kitHost('kitapp', 'Kit App', async (round, { onText }) => {
    assert.equal(round.artifact.startsWith('Harness page'), true);
    onText('Hi ');
    await new Promise((done) => setTimeout(done, 30));
    onText('there');
    return { text: 'Hi there', stop: 'end', model: 'kit-model-1', usage: { input: 7, output: 2 } };
  });
  const listed = (await library('models.list')) as ModelsListResponse;
  const entry = listed.harnesses.find((h) => h.provider === 'harness:kitapp')!;
  assert.deepEqual({ title: entry.title, available: entry.available, way: entry.way, stream: entry.stream }, { title: 'Kit App', available: true, way: 'adapter', stream: true });

  const id = artifact('kitapp');
  const call = await sample(id);
  const ask = await until(() => events.find((e): e is GrantAskEvent => e.type === 'grant/ask' && e.artifactId === id));
  assert.equal(ask.choices[0]!.provider, 'harness:kitapp', "the owner's app comes first");
  assert.equal(ask.choices[0]!.label, 'Kit App');
  assert.equal(ask.choices[0]!.way, 'adapter');
  assert.equal(ask.preselect, 'harness:kitapp');
  await library('grants.answer', { ask: ask.ask, allow: true, provider: 'harness:kitapp', scope: 'artifact' });
  const done = await call.end;
  assert.equal(done.t, 'done', JSON.stringify(call.lines));
  assert.equal((done as { text: string }).text, 'Hi there');
  assert.deepEqual(call.lines.filter((l) => l.t === 'delta').map((l) => (l as { text: string }).text).filter(Boolean), ['Hi ', 'there']);
  const used = await until(() => events.find((e): e is SampleUsedEvent => e.type === 'sample/used' && e.artifactId === id && e.phase === 'end'));
  assert.equal(used.provider, 'harness:kitapp');
  assert.equal(used.source, 'Kit App');
  const record = await until(() => records(id)[0]);
  assert.equal(record.provider, 'harness:kitapp');
  assert.equal(record.way, 'adapter');
  assert.equal(record.source, 'Kit App');
  assert.equal(record.model, 'kit-model-1', "the app's own model name, as it is");
  assert.equal(record.tokens, 'exact');
});

test('sending side: a round out of time is cancelled at the adapter; deltas go to their own round; a dropped connection ends its rounds', async () => {
  const cancelledAt: string[] = [];
  const host = await kitHost('slowapp', 'Slow App', (round, { onText, signal }) =>
    new Promise((resolve, reject) => {
      const said = round.turns[0]!.role === 'user' ? round.turns[0]!.content : '';
      signal.addEventListener('abort', () => {
        cancelledAt.push(said);
        reject(new Error('aborted'));
      });
      if (said.startsWith('echo ')) {
        onText(said.slice(5));
        setTimeout(() => resolve({ text: said.slice(5), stop: 'end' }), 50);
      }
    }),
  );
  const conn = daemon.harnesses.samplers().find((c) => c.harness === 'slowapp')!;
  const params = (id: string, content: string) => ({ id, artifactId: 'a1', artifact: 'A', system: '', turns: [{ role: 'user' as const, content }], tier: 'default' as const, maxOutputTokens: 100 });

  await assert.rejects(daemon.harnesses.sampleRound(conn, params('r-slow', 'hang'), { onDelta: () => undefined, signal: new AbortController().signal, timeoutMs: 200 }), (e: { code?: string }) => e.code === 'timeout');
  await until(() => cancelledAt.includes('hang') || undefined);

  const one: string[] = [];
  const two: string[] = [];
  const [a, b] = await Promise.all([
    daemon.harnesses.sampleRound(conn, params('r-1', 'echo first'), { onDelta: (t) => one.push(t), signal: new AbortController().signal, timeoutMs: 5000 }),
    daemon.harnesses.sampleRound(conn, params('r-2', 'echo second'), { onDelta: (t) => two.push(t), signal: new AbortController().signal, timeoutMs: 5000 }),
  ]);
  assert.equal(a.text, 'first');
  assert.equal(b.text, 'second');
  assert.deepEqual(one, ['first']);
  assert.deepEqual(two, ['second']);

  const stop = new AbortController();
  const aborted = daemon.harnesses.sampleRound(conn, params('r-stop', 'stop me'), { onDelta: () => undefined, signal: stop.signal, timeoutMs: 5000 });
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(aborted, (e: { code?: string }) => e.code === 'cancelled');
  await until(() => cancelledAt.includes('stop me') || undefined);

  const dropped = daemon.harnesses.sampleRound(conn, params('r-drop', 'hang again'), { onDelta: () => undefined, signal: new AbortController().signal, timeoutMs: 5000 });
  setTimeout(() => host.close(), 50);
  await assert.rejects(dropped, (e: { code?: string }) => e.code === 'disconnected');
  await until(() => !daemon.harnesses.samplers().some((c) => c.harness === 'slowapp') || undefined);
  const gone = ((await library('models.list')) as ModelsListResponse).harnesses.find((h) => h.provider === 'harness:slowapp')!;
  assert.equal(gone.available, false);
  assert.match(gone.reason!, /not connected/);
});

test('an MCP client that declared sampling answers a page over POST and GET /mcp', async () => {
  const headers = { authorization: `Bearer ${state.token}`, 'content-type': 'application/json', 'x-open-artifacts-harness': 'mcpapp' };
  const init = await fetch(`${state.url}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { sampling: {} }, clientInfo: { name: 'Fake MCP App' } } }),
  });
  const session = init.headers.get('mcp-session-id')!;
  await init.json();
  assert.ok(session && session !== 'open-artifacts', 'a client that samples gets a session of its own');
  const plain = await fetch(`${state.url}/mcp`, { method: 'POST', headers: { ...headers, 'x-open-artifacts-harness': 'plainmcp' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { capabilities: {} } }) });
  assert.equal(plain.headers.get('mcp-session-id'), 'open-artifacts');
  await plain.json();

  const requests: any[] = [];
  const stop = new AbortController();
  stops.push(stop);
  const opened = await stream('/mcp', { ...headers, accept: 'text/event-stream', 'mcp-session-id': session }, (data) => requests.push(JSON.parse(data)), stop);
  assert.equal(opened.status, 200);
  const entry = await until(() => ((daemon.models.list().harnesses.find((h) => h.provider === 'harness:mcpapp' && h.available)) as ModelsListResponse['harnesses'][number] | undefined));
  assert.equal(entry.way, 'mcp');
  assert.equal(entry.title, 'Fake MCP App');

  assert.deepEqual(daemon.models.harnessFacts('harness:mcpapp').who, { identity: 'mcpapp|Fake MCP App', title: 'Fake MCP App' }, 'an MCP source is its client name and the profile');
  const id = artifact('mcpapp');
  // A permission recorded for another client under the same profile does not let this one answer: the page is asked.
  allow(id, 'harness:mcpapp', { identity: 'mcpapp|Another MCP App', title: 'Another MCP App' });
  const other = await sample(id, 'Who answers?');
  await until(() => daemon.models.consent.pending().find((a) => a.artifactId === id));
  assert.equal(requests.some((r) => r.method === 'sampling/createMessage'), false, 'the other client was not asked');
  other.abort();
  await until(() => !daemon.models.consent.pending().some((a) => a.artifactId === id) || undefined);
  allow(id, 'harness:mcpapp');
  const call = await sample(id, 'Tell me a fact');
  const asked = await until(() => requests.find((r) => r.method === 'sampling/createMessage'));
  assert.equal(asked.params.includeContext, 'none');
  assert.ok(asked.params.maxTokens > 0);
  assert.match(JSON.stringify(asked.params.messages), /Tell me a fact/);
  const answer = await fetch(`${state.url}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': session }, body: JSON.stringify({ jsonrpc: '2.0', id: asked.id, result: { role: 'assistant', content: { type: 'text', text: 'Honey keeps.' }, model: 'client-model', stopReason: 'endTurn' } }) });
  assert.equal(answer.status, 202);
  const done = await call.end;
  assert.equal(done.t, 'done', JSON.stringify(call.lines));
  assert.equal((done as { text: string }).text, 'Honey keeps.');
  const record = await until(() => records(id)[0]);
  assert.equal(record.way, 'mcp');
  assert.equal(record.tokens, 'unreported', 'MCP reports no tokens');

  // The person says no in the app's own dialog: not_granted.
  const refused = await sample(id, 'Another');
  const asked2 = await until(() => requests.find((r) => r.method === 'sampling/createMessage' && r.id !== asked.id));
  await fetch(`${state.url}/mcp`, { method: 'POST', headers: { ...headers, 'mcp-session-id': session }, body: JSON.stringify({ jsonrpc: '2.0', id: asked2.id, error: { code: -1, message: 'User rejected sampling request' } }) });
  const failed = await refused.end;
  assert.equal(failed.t, 'error');
  assert.equal((failed as { code: string }).code, 'not_granted');

  // The page goes away: the client is told to cancel.
  const going = await sample(id, 'Third');
  const asked3 = await until(() => requests.find((r) => r.method === 'sampling/createMessage' && r.id !== asked.id && r.id !== asked2.id));
  going.abort();
  const cancel = await until(() => requests.find((r) => r.method === 'notifications/cancelled'));
  assert.equal(cancel.params.requestId, asked3.id);
  stop.abort();
  await until(() => !daemon.mcpSampling.busy() || undefined);
});

test("a person's profile with generate answers by its command line (a fake one)", async () => {
  addUserProfile({
    name: 'cliapp',
    title: 'CLI App',
    generate: { command: [[process.execPath, FAKE]], args: [], input: 'stdin', output: 'text', isolation: 'read-only', env: { FAKE_LINES: JSON.stringify(['From the command line']) } },
  });
  await daemon.harnessSources.refresh(true);
  const entry = daemon.models.list().harnesses.find((h) => h.provider === 'harness:cliapp')!;
  assert.equal(entry.way, 'cli');
  assert.equal(entry.available, true);
  assert.match(entry.note!, /CLI App/);
  const id = artifact('someone-else');
  allow(id, 'harness:cliapp');
  const done = await (await sample(id)).end;
  assert.equal(done.t, 'done');
  assert.match((done as { text: string }).text, /From the command line/);
  const record = await until(() => records(id)[0]);
  assert.equal(record.way, 'cli');
  assert.equal(record.source, 'CLI App');
  assert.equal(record.tokens, 'estimated');
});

test('an MCP client through `open-artifacts mcp` (stdio): its sampling stream is relayed both ways', async (t) => {
  const BIN = join(import.meta.dirname, '..', 'src', 'bin', 'open-artifacts.ts');
  const child = spawn(process.execPath, [BIN, 'mcp', '--harness', 'stdiomcp'], { env: { ...process.env, OPEN_ARTIFACTS_HOME: TEST_HOME }, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  const seen: any[] = [];
  let buffer = '';
  child.stdout!.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line.trim()) seen.push(JSON.parse(line));
    }
  });
  const send = (message: object): void => void child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { sampling: {} }, clientInfo: { name: 'Stdio MCP App' } } });
  await until(() => seen.find((m) => m.id === 1), 15_000);
  send({ method: 'notifications/initialized' });
  await until(() => daemon.models.list().harnesses.find((h) => h.provider === 'harness:stdiomcp' && h.available), 15_000);

  const id = artifact('stdiomcp');
  allow(id, 'harness:stdiomcp');
  const call = await sample(id, 'Over stdio');
  const asked = await until(() => seen.find((m) => m.method === 'sampling/createMessage'), 15_000);
  assert.match(JSON.stringify(asked.params.messages), /Over stdio/);
  send({ id: asked.id, result: { role: 'assistant', content: { type: 'text', text: 'Relayed.' }, model: 'stdio-model' } });
  const done = await call.end;
  assert.equal(done.t, 'done', JSON.stringify(call.lines));
  assert.equal((done as { text: string }).text, 'Relayed.');
  child.stdin!.end();
  await until(() => !daemon.mcpSampling.busy() || undefined, 15_000);
});
