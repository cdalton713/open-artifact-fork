/**
 * A page's `sample` calls through the daemon, against a fake model endpoint: the Type API stream (each provider kind,
 * a refused key, cancelling, page tools over two rounds), the consent question (asked on the event stream, an `ask`
 * line when no Shell shows the artifact, "not now" for one view, a call that goes away, two Shells, a source added in
 * the dialog, a Shell that connects late), the person's routes (refused from another origin and inside an agent's
 * session, `audit:` lines, never a key), `models.test`, usage, the limits, and a deleted artifact's permission.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type {
  DaemonState,
  GrantAskEvent,
  GrantsListResponse,
  ModelsListResponse,
  ModelsTestResult,
  SampleLibraryEvent,
  SampleStreamEvent,
  SampleUsedEvent,
  UsageSummaryResponse,
} from '@openartifactsai/protocol';
import { startFakeModel, type FakeModelServer } from '@openartifactsai/model-gateway/testing';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { files } from '../src/paths.ts';
import { modelsFile, writeModels } from '../src/models/config.ts';
import { usageFile } from '../src/models/usage.ts';

const KEY = 'sk-test-secret-key-7f3a9c21';

let daemon: Daemon;
let state: DaemonState;
let fake: FakeModelServer;
const workspace = tempDir('open-artifacts-sample-ws-');
const owner = { harness: 'away-app', session: 'chat-sample', workspace };
const events: SampleLibraryEvent[] = [];
const stops: AbortController[] = [];
let n = 0;

/** Reads an event stream into `into` until `stop` aborts; resolves once it is open. */
async function listen(into: unknown[], stop: AbortController): Promise<void> {
  const response = await fetch(`${state.url}/api/open-artifacts.events`, { headers: { authorization: `Bearer ${state.token}` }, signal: stop.signal });
  assert.equal(response.status, 200);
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
          if (data) into.push(JSON.parse(data));
        }
      }
    } catch {
      /* stopped */
    }
  })();
}

before(async () => {
  fake = await startFakeModel();
  // No agent app's command line: the key sources alone (the apps' own sources are harness-sample.test.ts).
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-'), harnessCli: async () => [] });
  state = (await readDaemon())!;
  writeModels(
    {
      default: 'oa',
      providers: {
        oa: { kind: 'openai', baseUrl: fake.baseUrls.openai, apiKey: KEY, models: { default: 'fake-default', quick: 'fake-quick' } },
        an: { kind: 'anthropic', baseUrl: fake.baseUrls.anthropic, apiKey: KEY, models: { default: 'fake-default' } },
        ge: { kind: 'gemini', baseUrl: fake.baseUrls.gemini, apiKey: KEY, models: { default: 'fake-default' } },
      },
    },
    modelsFile(),
  );
  const stop = new AbortController();
  stops.push(stop);
  await listen(events, stop);
});

after(async () => {
  for (const stop of stops) stop.abort();
  await daemon.close();
  await fake.close();
});

/** A new artifact of the greeter type (its type server's token calls for it). */
function artifact(title = `Sample ${++n}`): string {
  return daemon.store.create({ root: join(workspace, `s-${++n}`), type: 'greeter', owner, title }).id;
}

const typeHeaders = (): Record<string, string> => ({ 'content-type': 'application/json', authorization: `Bearer ${daemon.typeToken('greeter')}` });

interface Call {
  lines: SampleStreamEvent[];
  /** The last line, once it is `done` or `error`. */
  end: Promise<SampleStreamEvent>;
  status: number;
  abort(): void;
  next<T extends SampleStreamEvent['t']>(t: T): Promise<Extract<SampleStreamEvent, { t: T }>>;
}

/** Starts a page call (`type.sample`) and reads its NDJSON lines as they come. */
async function sample(id: string, fields: { view?: string; input?: string; options?: Record<string, unknown>; modelTier?: string } = {}): Promise<Call> {
  const stop = new AbortController();
  const response = await fetch(`${state.url}/api/open-artifacts.type.sample`, {
    method: 'POST',
    headers: typeHeaders(),
    body: JSON.stringify({ id, view: fields.view ?? 'view-1', runtime: 'page', images: false, input: fields.input ?? `Hello ${++n}`, modelTier: fields.modelTier ?? 'default', options: fields.options ?? { cache: false } }),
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
  return {
    lines,
    end,
    status: response.status,
    abort: () => stop.abort(),
    next: (t) => until(() => lines.find((l) => l.t === t)) as never,
  };
}

/** Records a permission for one artifact directly. */
function allow(id: string, provider = 'oa'): void {
  daemon.models.grants.allow('artifact', { artifactId: id, typeId: 'greeter' }, provider, false);
}

async function library(name: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const response = await fetch(`${state.url}/api/open-artifacts.${name}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${state.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, json: await response.json() };
}

const asksOf = (id: string, from: unknown[] = events): GrantAskEvent[] => (from as SampleLibraryEvent[]).filter((e): e is GrantAskEvent => e.type === 'grant/ask' && e.artifactId === id);

test('a streamed answer from each kind of source: start, deltas, done, and one usage line without the text', async () => {
  for (const provider of ['oa', 'an', 'ge']) {
    const id = artifact();
    allow(id, provider);
    fake.script({ text: ['Hel', 'lo ', 'there'] });
    const call = await sample(id, { input: 'A secret prompt' });
    assert.equal(call.status, 200);
    const done = await call.end;
    assert.equal(call.lines[0]!.t, 'start');
    assert.equal(done.t, 'done', JSON.stringify(call.lines));
    assert.equal((done as { text: string }).text, 'Hello there');
    assert.equal(call.lines.filter((l) => l.t === 'delta').map((l) => (l as { text: string }).text).join(''), 'Hello there');
    const used = await until(() => events.find((e): e is SampleUsedEvent => e.type === 'sample/used' && e.artifactId === id && e.phase === 'end'));
    assert.equal(used.provider, provider);
    assert.equal(used.today.calls, 1);
  }
  const log = readFileSync(usageFile(), 'utf8');
  assert.ok(!log.includes('secret prompt') && !log.includes('there'), 'the usage log keeps no prompt and no answer');
  assert.ok(fake.requests.some((r) => r.headers.authorization === `Bearer ${KEY}`));
});

test('a key the endpoint refuses ends the stream with session_expired', async () => {
  const id = artifact();
  allow(id);
  fake.script({ status: 401 });
  const done = await (await sample(id)).end;
  assert.equal(done.t, 'error');
  assert.equal((done as { code: string }).code, 'session_expired');
});

test('the page going away cancels the call and the provider request', async () => {
  const id = artifact();
  allow(id);
  fake.script({ text: ['one ', 'two ', 'three ', 'four'], chunkDelayMs: 300 });
  const before = fake.requests.length;
  const call = await sample(id);
  await call.next('delta');
  call.abort();
  const request = await until(() => fake.requests[before]);
  await until(() => request.aborted);
  await until(() => events.find((e) => e.type === 'sample/used' && e.artifactId === id && e.phase === 'end'));
});

test('page tools: a tool line per round, results for the right round only, of the right call only', async () => {
  const id = artifact();
  const other = artifact();
  allow(id);
  fake.script({ toolCalls: [{ id: 'c1', name: 'lookup', input: { q: 'x' } }] }, { text: 'It is 42.' });
  const call = await sample(id, { options: { cache: false, tools: [{ name: 'lookup', description: 'Looks a thing up.', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }] } });
  const tool = await call.next('tool');
  assert.equal(tool.round, 1);
  assert.equal(tool.calls[0]!.name, 'lookup');
  const post = (body: unknown): Promise<Response> => fetch(`${state.url}/api/open-artifacts.type.sample.tool`, { method: 'POST', headers: typeHeaders(), body: JSON.stringify(body) });
  const results = [{ id: tool.calls[0]!.id, content: '42' }];
  const wrongRound = await post({ id, sample: tool.sample, round: 2, results });
  assert.equal(wrongRound.status, 409);
  const wrongCall = await post({ id: other, sample: tool.sample, round: 1, results });
  assert.equal(wrongCall.status, 404, "another artifact's call is as good as none");
  const unknown = await post({ id, sample: 'smp_nope', round: 1, results });
  assert.equal(unknown.status, 404);
  const right = await post({ id, sample: tool.sample, round: 1, results });
  assert.equal(right.status, 200);
  const done = await call.end;
  assert.equal(done.t, 'done', JSON.stringify(call.lines));
  assert.match((done as { text: string }).text, /42/);
  const second = fake.requests.at(-1)!;
  assert.ok(JSON.stringify(second.body).includes('42'), 'the result reached the model');
});

test('no Shell shows the artifact: the call waits, and its stream carries the Shell page to allow it', async () => {
  const id = artifact('Unshown');
  const call = await sample(id);
  const ask = await call.next('ask');
  assert.equal(ask.url, `${state.url.replace('localhost', '127.0.0.1')}/a/${id}`);
  assert.ok(call.lines.some((l) => l.t === 'wait' && l.for === 'consent'));
  const asked = await until(() => asksOf(id)[0]);
  assert.equal(asked.title, 'Unshown');
  assert.deepEqual(asked.choices.map((c) => c.provider).sort(), ['an', 'ge', 'oa']);
  assert.equal(asked.preselect, 'oa');
  assert.ok(!JSON.stringify(asked).includes(KEY));
  const answer = await library('grants.answer', { ask: asked.ask, allow: true, provider: 'oa' });
  assert.deepEqual(answer.json, { ok: true, allowed: true });
  assert.equal((await call.end).t, 'done');
  assert.ok(events.some((e) => e.type === 'grant/answered' && e.ask === asked.ask && e.allowed));
  // Allowed for this artifact: the next call asks nobody.
  const again = await sample(id);
  assert.equal((await again.end).t, 'done');
  assert.equal(asksOf(id).length, 1);
});

test('a Shell shows the artifact: no ask line, and "Don\'t allow" holds for every view of the artifact until its permission changes', async () => {
  const id = artifact();
  assert.equal((await fetch(`${state.url}/a/${id}`)).status, 200);
  const call = await sample(id, { view: 'view-a' });
  const asked = await until(() => asksOf(id)[0]);
  await call.next('wait');
  assert.equal(call.lines.some((l) => l.t === 'ask'), false);
  await library('grants.answer', { ask: asked.ask, allow: false });
  const done = await call.end;
  assert.equal((done as { code: string }).code, 'not_granted');
  const sameView = await (await sample(id, { view: 'view-a' })).end;
  assert.equal((sameView as { code: string }).code, 'not_granted');
  assert.equal(asksOf(id).length, 1, 'the same view is not asked again');
  assert.equal(daemon.models.grants.read().artifacts?.[id], undefined, 'a decline is not recorded');
  // Another view (a reload, a second tab) is the same page: it is refused without a question.
  const otherView = await (await sample(id, { view: 'view-b' })).end;
  assert.equal((otherView as { code: string }).code, 'not_granted');
  assert.equal(asksOf(id).length, 1, 'another view is not asked either');
  // Taking back the artifact's permission (here: none) starts its questions afresh.
  assert.equal((await library('grants.revoke', { scope: 'artifact', artifactId: id })).status, 200);
  const afresh = await sample(id, { view: 'view-b' });
  await until(() => asksOf(id)[1]);
  afresh.abort();
});

test('a call that goes away while it waits closes the question', async () => {
  const id = artifact();
  const call = await sample(id);
  const asked = await until(() => asksOf(id)[0]);
  call.abort();
  const closed = await until(() => events.find((e) => e.type === 'grant/answered' && e.ask === asked.ask));
  assert.equal((closed as { allowed: boolean }).allowed, false);
  const late = await library('grants.answer', { ask: asked.ask, allow: true, provider: 'oa' });
  assert.equal(late.status, 404);
  assert.equal(late.json.code, 'not_found');
});

test('two Shells answer: the first wins, the second hears not_found; calls of one artifact share a question', async () => {
  const id = artifact();
  const first = await sample(id, { view: 'v1' });
  const second = await sample(id, { view: 'v2' });
  await until(() => first.lines.some((l) => l.t === 'wait') && second.lines.some((l) => l.t === 'wait'));
  assert.equal(asksOf(id).length, 1);
  const asked = asksOf(id)[0]!;
  const one = await library('grants.answer', { ask: asked.ask, allow: true, provider: 'an', scope: 'artifact' });
  const two = await library('grants.answer', { ask: asked.ask, allow: false });
  assert.equal(one.status, 200);
  assert.equal(two.status, 404);
  assert.equal(two.json.code, 'not_found');
  assert.equal((await first.end).t, 'done');
  assert.equal((await second.end).t, 'done');
  assert.equal((daemon.models.grants.read().artifacts?.[id]?.sample as { provider: string }).provider, 'an');
});

test('allowing with a source added in the dialog after the question went out; an unknown one is refused', async () => {
  const id = artifact();
  const call = await sample(id);
  const asked = await until(() => asksOf(id)[0]);
  assert.ok(!asked.choices.some((c) => c.provider === 'added'));
  const nope = await library('grants.answer', { ask: asked.ask, allow: true, provider: 'missing' });
  assert.equal(nope.status >= 400, true);
  assert.notEqual(nope.json.code, 'not_found', 'the question is still open');
  const set = await library('models.set', { name: 'added', provider: { kind: 'openai', baseUrl: fake.baseUrls.openai, apiKey: KEY, models: { default: 'fake-default' } } });
  assert.equal(set.status, 200);
  const answer = await library('grants.answer', { ask: asked.ask, allow: true, provider: 'added' });
  assert.equal(answer.status, 200, JSON.stringify(answer.json));
  assert.equal((await call.end).t, 'done');
  await library('models.remove', { name: 'added' });
});

test('a Shell that connects after the question went out still gets it, and grants.list has it', async () => {
  const id = artifact();
  const call = await sample(id);
  const asked = await until(() => asksOf(id)[0]);
  const late: unknown[] = [];
  const stop = new AbortController();
  stops.push(stop);
  await listen(late, stop);
  const resent = await until(() => asksOf(id, late)[0]);
  assert.equal(resent.ask, asked.ask);
  const list = (await library(`grants.list?id=${id}`)).json as GrantsListResponse;
  assert.deepEqual(list.pending?.map((p) => p.ask), [asked.ask]);
  assert.equal(list.effective?.state, 'none');
  const all = (await library('grants.list')).json as GrantsListResponse;
  assert.ok(all.pending?.some((p) => p.ask === asked.ask));
  stop.abort();
  call.abort();
});

test('the type tier: the first call it lets through says firstUnasked, once', async () => {
  const a = artifact();
  const b = artifact();
  daemon.models.grants.allow('type', { artifactId: a, typeId: 'greeter' }, 'oa', false);
  try {
    await (await sample(a)).end;
    await (await sample(a)).end;
    const starts = events.filter((e): e is SampleUsedEvent => e.type === 'sample/used' && e.artifactId === a);
    assert.equal(starts.filter((e) => e.firstUnasked).length, 1);
    await (await sample(b)).end;
    assert.ok(events.some((e) => e.type === 'sample/used' && e.artifactId === b && e.firstUnasked));
    assert.equal(asksOf(a).length + asksOf(b).length, 0);
    // "Not this page" wins over the type's permission.
    const denied = await library('grants.revoke', { scope: 'artifact', artifactId: b, deny: true });
    assert.deepEqual(denied.json, { ok: true, changed: true });
    assert.equal(((await (await sample(b)).end) as { code: string }).code, 'not_granted');
    assert.equal(asksOf(b).length, 0, 'a denial asks nobody');
  } finally {
    await library('grants.revoke', { scope: 'type', typeId: 'greeter' });
  }
});

test('permissions.request answered at the type tier (grants.revoke with provider and artifactId): no firstUnasked later', async () => {
  const id = artifact();
  try {
    const answered = await library('grants.revoke', { scope: 'type', typeId: 'greeter', artifactId: id, provider: 'oa' });
    assert.deepEqual(answered.json, { ok: true, changed: true });
    assert.equal((await (await sample(id)).end).t, 'done');
    const used = events.filter((e): e is SampleUsedEvent => e.type === 'sample/used' && e.artifactId === id);
    assert.ok(used.length > 0);
    assert.equal(used.some((e) => e.firstUnasked), false, 'an explicit answer never brings the unasked notice');
  } finally {
    await library('grants.revoke', { scope: 'type', typeId: 'greeter' });
  }
});

test('refused calls are in the recent calls as not_granted with no tokens, folded with a count, and count toward no total or hour', async () => {
  const id = artifact();
  await library('grants.revoke', { scope: 'artifact', artifactId: id, deny: true });
  for (let i = 0; i < 3; i++) assert.equal(((await (await sample(id)).end) as { code: string }).code, 'not_granted');
  const [entry] = ((await library(`usage.summary?id=${id}`)).json as UsageSummaryResponse).artifacts;
  // One record per artifact, code and minute, counting the refusals (two only when a minute ended in between).
  assert.ok(entry!.recent.length >= 1 && entry!.recent.length <= 2, `${entry!.recent.length} records`);
  assert.equal(entry!.recent.reduce((n, r) => n + (r.count ?? 1), 0), 3, 'each refused call is counted');
  for (const r of entry!.recent) {
    assert.equal(r.code, 'not_granted');
    assert.equal(r.provider, '');
    assert.equal(r.input, 0);
    assert.equal(r.output, 0);
    assert.equal(r.tokens, 'exact');
  }
  assert.equal(entry!.today.calls, 0, 'not a call made');
  assert.equal(entry!.total.calls, 0);
  assert.equal(entry!.hour.calls, 0, 'the hourly limit does not count them');
  assert.equal(daemon.models.limiter.state(id).hour.calls, 0);
  assert.equal(daemon.models.usage.used(id), false, 'nor do they make the page one that used a model');
});

test('grants.list says whether the page declares images', async () => {
  const id = artifact();
  const listed = (await library(`grants.list?id=${id}`)).json as { imagesDeclared?: boolean };
  assert.equal(listed.imagesDeclared, false);
});

const searchPage = (): string => daemon.store.create({ root: join(workspace, `s-${++n}`), type: 'greeter', owner, title: `Search ${n}`, capabilities: { sample: { webSearch: true } } }).id;

/** `fetch` as the daemon uses it, with OpenAI's own address answered by the fake. */
async function withOfficialOpenAI(run: () => Promise<void>): Promise<void> {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://api.openai.com/v1')) return real(url.replace('https://api.openai.com/v1', fake.baseUrls.openai), init);
    assert.match(url, /^http:\/\/(127\.0\.0\.1|localhost)[:/]/, 'a request left this computer');
    return real(input, init);
  };
  try {
    await library('models.set', { name: 'official', provider: { kind: 'openai', apiKey: KEY, models: { default: 'fake-default' } } });
    await run();
  } finally {
    globalThis.fetch = real;
    await library('models.remove', { name: 'official' });
  }
}

test('a page that declares web search is asked about it, also when it was allowed before; the answer has its sources', () =>
  withOfficialOpenAI(async () => {
    const id = searchPage();
    allow(id, 'official');
    assert.deepEqual((await library(`grants.list?id=${id}`)).json.effective, { artifactId: id, state: 'none', reask: 'webSearch' });
    assert.equal((await library(`grants.list?id=${id}`)).json.webSearchDeclared, true);
    fake.script({ search: { count: 2, cites: [{ url: 'https://a.example/', title: 'A' }] }, text: 'Found.' });
    const call = await sample(id, { options: { cache: false, webSearch: true } });
    const asked = await until(() => asksOf(id)[0]);
    assert.equal(asked.webSearch, true);
    await library('grants.answer', { ask: asked.ask, allow: true, provider: 'official' });
    const done = (await call.end) as Extract<SampleStreamEvent, { t: 'done' }>;
    assert.equal(done.t, 'done', JSON.stringify(done));
    assert.deepEqual(done.sources, [{ url: 'https://a.example/', title: 'A' }]);
    assert.deepEqual(fake.requests.at(-1)!.body.tools, [{ type: 'web_search' }]);
    // Told once: the next call asks nobody, and its searches count.
    fake.script({ text: 'Known.' });
    const second = await sample(id, { options: { cache: false, webSearch: true } });
    await until(() => second.lines.some((l) => l.t === 'done'));
    assert.equal(asksOf(id).length, 1);
    assert.equal(((await library(`usage.summary?id=${id}`)).json as UsageSummaryResponse).artifacts[0]!.today.searches, 2);
    const limits = async (query: string) => (await (await fetch(`${state.url}/api/open-artifacts.type.sample.limits?id=${id}&view=v${query}`, { headers: typeHeaders() })).json()) as { webSearch?: unknown };
    assert.deepEqual((await limits('&webSearch=1')).webSearch, { maxSearches: 5 });
    assert.equal((await limits('')).webSearch, undefined);
  }));

test('no search leaves for a page that does not declare it, nor for an editor', () =>
  withOfficialOpenAI(async () => {
    const plain = artifact();
    // Allowed when it still declared web search.
    daemon.models.grants.allow('artifact', { artifactId: plain, typeId: 'greeter' }, 'official', false, undefined, true);
    const before = fake.requests.length;
    const refused = (await (await sample(plain, { options: { cache: false, webSearch: true } })).end) as { code: string };
    assert.equal(refused.code, 'web_search_unavailable');
    const id = searchPage();
    daemon.models.grants.allow('artifact', { artifactId: id, typeId: 'greeter' }, 'official', false, undefined, true);
    const response = await fetch(`${state.url}/api/open-artifacts.type.sample`, {
      method: 'POST',
      headers: typeHeaders(),
      body: JSON.stringify({ id, view: 'v', runtime: 'editor', images: false, input: 'Hello', modelTier: 'default', options: { cache: false, webSearch: true } }),
    });
    assert.match(await response.text(), /"code":"web_search_unavailable"/);
    assert.equal(fake.requests.length, before);
    const limits = async (of: string) => (await (await fetch(`${state.url}/api/open-artifacts.type.sample.limits?id=${of}&view=v&webSearch=1`, { headers: typeHeaders() })).json()) as object;
    assert.equal('webSearch' in (await limits(id)), true);
    assert.equal('webSearch' in (await limits(plain)), false, 'the record decides, not the request');
  }));

test('a page that comes to declare web search while its question is open is asked again', async () => {
  const id = artifact();
  const first = await sample(id);
  const asked = await until(() => asksOf(id)[0]);
  daemon.store.setCapabilities(id, { sample: { webSearch: true } });
  const second = await sample(id);
  await second.next('wait');
  await library('grants.answer', { ask: asked.ask, allow: true, provider: 'oa' });
  assert.equal((await first.end).t, 'done');
  const again = await until(() => asksOf(id)[1]);
  assert.equal(again.webSearch, true);
  assert.equal(second.lines.some((l) => l.t === 'done'), false);
  await library('grants.answer', { ask: again.ask, allow: true, provider: 'oa' });
  assert.equal((await second.end).t, 'done');
});

test("a recorded source that is gone asks again instead of using another", async () => {
  const id = artifact();
  allow(id, 'gone');
  const call = await sample(id);
  const asked = await until(() => asksOf(id)[0]);
  assert.equal(asked.preselect, 'oa');
  call.abort();
});

test('the person\'s routes: refused from another origin and inside an agent session; audit lines without the key', async () => {
  const id = artifact();
  const writes: Array<[string, unknown]> = [
    ['models.set', { name: 'x', provider: { kind: 'openai', apiKey: KEY, models: { default: 'm' } } }],
    ['models.remove', { name: 'oa' }],
    ['models.test', { name: 'oa' }],
    ['grants.answer', { ask: 'ask_x', allow: false }],
    ['grants.revoke', { scope: 'all' }],
    ['grants.devices', { artifactId: id, units: ['camera'], state: 'granted' }],
  ];
  for (const [name, body] of writes) {
    const foreign = await library(name, body, { origin: 'http://evil.example' });
    assert.equal(foreign.status, 403, name);
    const agent = await library(name, body, { 'x-open-artifacts-agent': 'some-agent' });
    assert.equal(agent.status, 403, name);
    assert.equal(agent.json.code, 'not_granted');
  }
  assert.ok((await library('models.list')).json.providers.some((p: { name: string }) => p.name === 'oa'), 'nothing was removed');
  await library('models.set', { name: 'audit-me', provider: { kind: 'openai', baseUrl: fake.baseUrls.openai, apiKey: `${KEY}-2`, models: { default: 'fake-default' } } });
  await library('models.remove', { name: 'audit-me' });
  await library('grants.revoke', { scope: 'artifact', artifactId: id });
  const log = readFileSync(files.daemonLog(), 'utf8');
  assert.match(log, /audit: .*audit-me/);
  assert.match(log, /audit: removed the model source audit-me/);
  assert.match(log, /audit: took back the model permission of/);
  assert.ok(!log.includes(KEY), 'no key in the log');
  // No read answers a key.
  for (const name of ['models.list', 'grants.list', `grants.list?id=${id}`, 'usage.summary']) {
    const read = await library(name);
    assert.equal(read.status, 200, name);
    assert.ok(!JSON.stringify(read.json).includes(KEY), name);
  }
  const list = (await library('models.list')).json as ModelsListResponse;
  assert.equal(list.providers.find((p) => p.name === 'oa')!.keyHint, KEY.slice(-4));
  assert.equal(list.default, 'oa');
  assert.deepEqual(list.limits, { perArtifactPerHour: 60, maxOutputTokens: 16000, perSourcePerDay: 500 });
});

test("grants.devices: the person's decisions about one artifact's devices, kept beside its other permissions", async () => {
  const id = artifact();
  const devicesOf = async () => ((await library(`grants.list?id=${id}`)).json as GrantsListResponse).grants.artifacts?.[id]?.devices;
  assert.equal(await devicesOf(), undefined);
  const allowed = await library('grants.devices', { artifactId: id, units: ['camera', 'microphone'], state: 'granted' });
  assert.deepEqual(allowed.json, { ok: true, devices: { camera: 'granted', microphone: 'granted' } });
  await library('grants.devices', { artifactId: id, units: ['microphone'], state: 'denied' });
  // Taking back the model permission leaves the devices.
  await library('grants.revoke', { scope: 'artifact', artifactId: id, deny: true });
  assert.deepEqual(await devicesOf(), { camera: 'granted', microphone: 'denied' });
  await library('grants.devices', { artifactId: id, units: ['camera', 'microphone'], state: null });
  assert.equal(await devicesOf(), undefined);
  for (const body of [{ artifactId: id, units: [], state: null }, { artifactId: id, units: ['screenshare'], state: 'granted' }, { artifactId: id, units: ['camera'], state: 'yes' }, { artifactId: 'art_missing0000', units: ['camera'], state: 'granted' }]) {
    assert.notEqual((await library('grants.devices', body)).status, 200, JSON.stringify(body));
  }
  assert.match(readFileSync(files.daemonLog(), 'utf8'), new RegExp(`audit: allowed the camera, microphone of ${id}`));
});

test('models.test: the model list and an answer; a refused key; "Fetch models" with no model yet', async () => {
  const saved = (await library('models.test', { name: 'an' })).json as ModelsTestResult;
  assert.equal(saved.ok, true, saved.message);
  assert.deepEqual(saved.models, [...fake.models].sort());
  fake.script({ status: 401 });
  const refused = (await library('models.test', { name: 'oa' })).json as ModelsTestResult;
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 401);
  const before = fake.requests.length;
  const fetchModels = (await library('models.test', { provider: { kind: 'gemini', baseUrl: fake.baseUrls.gemini, apiKey: KEY, models: { default: '' } } })).json as ModelsTestResult;
  assert.equal(fetchModels.ok, true, fetchModels.message);
  assert.deepEqual(fetchModels.models, [...fake.models].sort());
  assert.deepEqual(fake.requests.slice(before).map((r) => r.protocol), ['models'], 'no generation request');
  // The saved key of `name` when the form sends none.
  await library('models.test', { name: 'oa', provider: { kind: 'openai', baseUrl: fake.baseUrls.openai, models: { default: '' } } });
  assert.equal(fake.requests.at(-1)!.headers.authorization, `Bearer ${KEY}`);
  // An endpoint that refuses the key on its model list.
  const refusing: Server = createServer((req, res) => {
    req.resume();
    res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Incorrect API key provided.' } }));
  });
  await new Promise<void>((resolve) => refusing.listen(0, '127.0.0.1', resolve));
  try {
    const port = (refusing.address() as AddressInfo).port;
    const listOnly = (await library('models.test', { provider: { kind: 'openai', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'wrong', models: { default: '' } } })).json as ModelsTestResult;
    assert.equal(listOnly.ok, false);
    assert.equal(listOnly.status, 401);
  } finally {
    refusing.close();
  }
});

test('usage.summary: an artifact\'s calls, today and recent', async () => {
  const id = artifact();
  allow(id);
  await (await sample(id)).end;
  await (await sample(id)).end;
  const summary = (await library(`usage.summary?id=${id}`)).json as UsageSummaryResponse;
  assert.equal(summary.artifacts.length, 1);
  assert.equal(summary.artifacts[0]!.today.calls, 2);
  assert.equal(summary.artifacts[0]!.recent.length, 2);
  assert.equal(summary.artifacts[0]!.recent[0]!.provider, 'oa');
  assert.equal(summary.artifacts[0]!.hour.calls, 2);
});

test('the limits: two run, the rest wait their turn, past four waiting rate_limited; the hourly cap', async () => {
  const id = artifact();
  allow(id);
  fake.handle(() => ({ hang: true }));
  const calls: Call[] = [];
  try {
    for (let i = 0; i < 6; i++) calls.push(await sample(id));
    await until(() => calls.slice(2).every((c) => c.lines.some((l) => l.t === 'wait' && l.for === 'turn')));
    const seventh = await (await sample(id)).end;
    assert.equal((seventh as { code: string }).code, 'rate_limited');
  } finally {
    for (const call of calls) call.abort();
    fake.handle(null);
  }
  await until(() => daemon.models.limiter.state(id).running === 0 && daemon.models.limiter.state(id).waiting === 0);

  const capped = artifact();
  allow(capped);
  await library('models.set', { limits: { perArtifactPerHour: 1 } });
  try {
    assert.equal((await (await sample(capped)).end).t, 'done');
    assert.equal(((await (await sample(capped)).end) as { code: string }).code, 'rate_limited');
  } finally {
    await library('models.set', { limits: { perArtifactPerHour: 60 } });
  }
});

test('sample.limits answers for the source the dialog would preselect, asking nobody', async () => {
  const id = artifact();
  const response = await fetch(`${state.url}/api/open-artifacts.type.sample.limits?id=${id}&view=v`, { headers: typeHeaders() });
  assert.equal(response.status, 200);
  const limits = (await response.json()) as { maxPromptBytes: number; modelTiers?: string[]; tools?: unknown };
  assert.ok(limits.maxPromptBytes > 0);
  assert.ok(limits.modelTiers?.includes('quick'), JSON.stringify(limits));
  assert.equal(asksOf(id).length, 0);
});

test('an artifact deleted: its permission goes, and a question open for it closes', async () => {
  const id = artifact();
  allow(id);
  assert.ok(daemon.models.grants.read().artifacts?.[id]);
  daemon.store.remove(id);
  await until(() => !daemon.models.grants.read().artifacts?.[id]);
  const other = artifact();
  const call = await sample(other);
  await until(() => asksOf(other)[0]);
  daemon.store.remove(other);
  await until(() => !daemon.models.consent.pending().some((p) => p.artifactId === other));
  call.abort();
});
