/**
 * Sending an artifact to another service through a running daemon: the Library API's `send.*` calls and the agent's
 * `Artifact call send`, with the real providers against fakes of the services on this computer (nothing here reaches
 * WeChat, Feishu or Google, nor a real site). Who may do what: a target is set up, tested and signed in to by the person alone, whatever
 * agents are allowed; a send is allowed them as sharing is; another site's page gets none of it; a sign-in's callback
 * works once and for its own `state` only. And no key, code or token is in any answer, event or line of the log.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  LIBRARY_ROUTES,
  SEND_LIBRARY_ROUTES as S,
  type DaemonState,
  type SendCheckResult,
  type SendFactsResponse,
  type SendListResponse,
  type SendRun,
  type SendTestResult,
  type SendUploadResponse,
  type ToolCallResult,
} from '@openartifactsai/protocol';
import { startFakeSendServices, type FakeSendServices } from '../../../e2e/lib/fake-send-services.mjs';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { files } from '../src/paths.ts';
import { PNG, startLetterType } from './send-letter-type.ts';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'send-program.mjs');
const PROGRAM_KEY = 'program-key-0123456789-TAIL';

let daemon: Daemon;
let state: DaemonState;
let typeServer: Server;
let services: FakeSendServices;
/** The type's `export` calls. */
const exported: Record<string, unknown>[] = [];
const workspace = tempDir('open-artifacts-send-ws-');
const caller = { harness: 'dsh', session: 'send-1', workspace };
/** Every answer of the daemon and every event it told the pages, as text. */
const heard: string[] = [];
const stop = new AbortController();
let letter = '';

before(async () => {
  services = await startFakeSendServices();
  Object.assign(process.env, services.env);
  typeServer = await startLetterType(exported);
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
  letter = make('letter');
  const events = await fetch(`${state.url}/api/open-artifacts.events`, { headers: { authorization: `Bearer ${state.token}` }, signal: stop.signal });
  void (async () => {
    try {
      const decoder = new TextDecoder();
      for await (const chunk of events.body as unknown as AsyncIterable<Uint8Array>) heard.push(decoder.decode(chunk, { stream: true }));
    } catch {
      /* stopped */
    }
  })();
});

beforeEach(() => allow('protected'));

after(async () => {
  stop.abort();
  daemon.close();
  typeServer.close();
  await services.close();
});

let made = 0;
function make(type: string): string {
  const root = join(workspace, `${type}-${++made}`);
  mkdirSync(root, { recursive: true });
  return daemon.store.create({ root, type, owner: caller, title: 'Kept title' }).id;
}

const allow = async (value: 'protected' | 'sharing' | 'full'): Promise<void> => assert.equal((await call(LIBRARY_ROUTES.setAgentAccess, { value })).status, 200);

/** Who calls: the person's command line, an agent's, the home page, a page of another site, a stranger's process. */
const WHO = {
  person: (): Record<string, string> => ({ 'content-type': 'application/json', authorization: `Bearer ${state.token}`, 'x-open-artifacts-client': 'cli' }),
  agent: (): Record<string, string> => ({ ...WHO.person(), 'x-open-artifacts-agent': 'codex%20session%20s1' }),
  page: (): Record<string, string> => ({ 'content-type': 'application/json', origin: new URL(state.url).origin, 'sec-fetch-site': 'same-origin' }),
  otherSite: (): Record<string, string> => ({ 'content-type': 'application/json', origin: 'https://elsewhere.invalid', 'sec-fetch-site': 'cross-site' }),
  nobody: (): Record<string, string> => ({ 'content-type': 'application/json' }),
};

interface Answer<T> {
  status: number;
  body: T;
  headers: Headers;
}

async function call<T = any>(name: string, given?: unknown, who: keyof typeof WHO = 'person', more: Record<string, string> = {}): Promise<Answer<T>> {
  const [route, query] = name.split('?');
  const headers: Record<string, string> = { ...WHO[who](), ...more };
  const response = await fetch(`${state.url}/api/open-artifacts.${route}${query ? `?${query}` : ''}`, {
    redirect: 'manual',
    ...(given === undefined ? { headers } : { method: 'POST', headers, body: given instanceof Uint8Array ? new Uint8Array(given) : JSON.stringify(given) }),
  });
  const text = await response.text();
  heard.push(text);
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* a page, a picture */
  }
  return { status: response.status, body: body as T, headers: response.headers };
}

/** A tool call of the agent's. */
async function tool(args: Record<string, unknown>): Promise<ToolCallResult> {
  const answer = await api<ToolCallResult>(state, 'tools.call', { name: 'Artifact', arguments: args, caller });
  heard.push(JSON.stringify(answer));
  return answer;
}
const urlOf = (id: string): string => `open-artifacts://artifact/${id}`;
const askSend = (args: Record<string, unknown>, id = letter): Promise<ToolCallResult> => tool({ action: 'call', url: urlOf(id), name: 'send', args });

const wechat = (over: Record<string, unknown> = {}) => ({
  name: 'mp',
  target: { provider: 'wechat', label: 'Our account', settings: { appId: services.wechat.appId, apiBase: services.wechat.origin }, secrets: { appSecret: services.wechat.appSecret } },
  ...over,
});
const google = () => ({ name: 'gdocs', target: { provider: 'google', settings: { clientId: services.google.clientId }, secrets: { clientSecret: services.google.clientSecret } } });
const site = () => ({ name: 'site', target: { provider: 'micropub', settings: { endpoint: services.micropub.endpoint }, secrets: { token: services.micropub.token } } });
const program = (settings: Record<string, string> = {}, name = 'blog') => ({ name, target: { command: [process.execPath, FIXTURE], settings, secrets: { key: PROGRAM_KEY } } });

async function ended(id: string): Promise<SendRun> {
  return until(async () => {
    const { body } = await call<SendRun>(`${S.sendRun}?id=${id}`);
    return body.state === 'running' ? null : body;
  }, 15_000);
}
async function send(request: Record<string, unknown>, who: keyof typeof WHO = 'person'): Promise<SendRun> {
  const started = await call<SendRun>(S.sendStart, { artifact: letter, ...request }, who);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  return ended(started.body.id);
}

test('reading a record discovers compatible targets without exporting, running a program or contacting a service', async () => {
  const read = () => tool({ action: 'read', url: urlOf(letter) });
  assert.deepEqual((await read()).send_targets, []);
  const page = `${state.url}/a/${letter}`;
  assert.equal((await tool({ action: 'read', url: `${page}?panel=export#part` })).url, urlOf(letter));
  for (const url of [`https://example.org/a/${letter}`, `${page}/copy`]) {
    assert.equal((await tool({ action: 'read', url })).error?.code, 'not_found');
  }
  assert.equal((await tool({ action: 'call', url: page, name: 'send', args: {} })).error?.code, 'not_found');
  const dump = join(tempDir('open-artifacts-send-read-'), 'program.json');
  const before = [exported.length, services.wechat.requests.length];
  // A fresh daemon has no description of this program. Asking it would write the dump.
  const config = { mp: wechat().target, gdocs: google().target, pdf: { ...program({ dump }).target, format: 'pdf' } };
  writeFileSync(files.send(), JSON.stringify({ targets: config }));
  try {
    const record = await read();
    assert.deepEqual(record.send_targets, [
      { to: 'mp', provider: 'wechat', label: 'Our account', ready: true, allowed: true, leaves: 'draft', supports: ['author', 'digest', 'cover', 'sourceUrl', 'comments', 'fansOnly'] },
      { to: 'gdocs', provider: 'google', label: 'Google Docs', ready: false, allowed: false, leaves: 'document', supports: [] },
    ]);
    assert.match(String(record.send_hint), /name: "send", args: \{\}/);
    assert.match(String(record.send_hint), /Let agents send here/);
    assert.equal((await tool({ action: 'read', url: urlOf(make('mute')) })).send_targets, undefined);
    assert.equal((await tool({ action: 'read', url: urlOf(letter), paths: ['missing'] })).send_targets, undefined);
    await allow('sharing');
    const changed = await read();
    assert.equal((changed.send_targets as { to: string; allowed: boolean }[]).find((target) => target.to === 'gdocs')?.allowed, true);
    assert.doesNotMatch(String(changed.send_hint), /Let agents send here/);
    assert.deepEqual([exported.length, services.wechat.requests.length], before);
    assert.equal(existsSync(dump), false);
  } finally {
    writeFileSync(files.send(), JSON.stringify({ targets: {} }));
  }
});

test('a person sets an account up from the page, tests it, and sends a letter to its drafts', async () => {
  const set = await call<SendListResponse>(S.sendSet, { ...wechat(), add: true }, 'page');
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const view = set.body.targets.find((target) => target.name === 'mp')!;
  assert.deepEqual([view.label, view.ready, view.secrets.appSecret!.hint], ['Our account', true, services.wechat.appSecret.slice(-4)]);
  assert.equal((await call(S.sendSet, { ...wechat(), add: true }, 'page')).status, 409, 'the name is taken');
  assert.deepEqual((await call<SendTestResult>(S.sendTest, { name: 'mp' }, 'page')).body, { ok: true });

  const facts = await call<SendFactsResponse>(`${S.sendFacts}?artifact=${letter}`, undefined, 'page');
  assert.deepEqual([facts.body.facts.title, facts.body.targets.map((target) => target.name), facts.body.last], ['A letter', ['mp'], {}]);

  const upload = await call<SendUploadResponse>(S.sendUpload, PNG, 'page', { 'content-type': 'image/png' });
  assert.match(upload.body.ref, /^upload\//);
  const picture = await call(`${S.sendPicture}?artifact=${letter}&ref=${encodeURIComponent(upload.body.ref)}`, undefined, 'page');
  assert.deepEqual([picture.status, picture.headers.get('content-type'), picture.headers.get('x-content-type-options'), picture.headers.get('cross-origin-resource-policy')], [200, 'image/png', 'nosniff', 'same-origin']);

  const run = await send({ to: 'mp', fields: { cover: upload.body.ref } }, 'page');
  assert.equal(run.state, 'done', JSON.stringify(run.error));
  assert.equal(run.result!.state, 'draft');
  assert.equal([...services.wechat.drafts.values()][0]!.title, 'A letter');
  const again = await call<SendFactsResponse>(`${S.sendFacts}?artifact=${letter}`, undefined, 'page');
  assert.equal(again.body.last.mp!.title, 'A letter');
  assert.ok(existsSync(join(files.sendRecords(), `${letter}.json`)));
});

test('a read-only session sees the draft target and the same restriction at each step', async () => {
  await call(S.sendSet, wechat());
  const reviewer = { ...caller, session: 'read-only' };
  daemon.harnesses.pollAttach({ ...reviewer, may: { modify: false } });
  const ask = (args?: Record<string, unknown>) => api<ToolCallResult>(state, 'tools.call', {
    name: 'Artifact', caller: reviewer, arguments: { url: urlOf(letter), ...(args ? { action: 'call', name: 'send', args } : { action: 'read' }) },
  });
  const record = await ask();
  const form = await ask({});
  for (const list of [record.send_targets, form.targets]) {
    assert.equal((list as { to: string; allowed: boolean }[]).find((target) => target.to === 'mp')?.allowed, false);
  }
  assert.match(String(record.send_hint), /session cannot send/);
  assert.equal(form.note, record.send_hint);
  assert.equal((await ask({ to: 'mp' })).error?.code, 'not_granted');
});

test('setting targets up is refused to an agent at every access level, and nothing changes', async () => {
  await call(S.sendSet, wechat());
  const before = readFileSync(files.send(), 'utf8');
  for (const agentAccess of ['protected', 'sharing', 'full'] as const) {
    await allow(agentAccess);
    for (const [route, body] of [
      [S.sendSet, program()],
      [S.sendRemove, { name: 'mp' }],
      [S.sendTest, { name: 'mp' }],
      [S.sendTest, { target: wechat().target }],
      [S.sendCheck, { name: 'mp' }],
      [S.sendSignIn, { name: 'mp' }],
      [S.sendSignOut, { name: 'mp' }],
      [S.sendAgent, { name: 'mp', allowed: true }],
    ] as const) {
      const answer = await call(route, body, 'agent');
      assert.deepEqual([answer.status, answer.body.code], [403, 'not_granted'], `${route} at ${agentAccess}`);
      assert.match(answer.body.message, /for the person to decide/);
    }
  }
  assert.equal(readFileSync(files.send(), 'utf8'), before);
});

test('a send is allowed an agent as sharing is; reading what there is always', async () => {
  await call(S.sendSet, program());
  for (const [agentAccess, status] of [['protected', 403], ['sharing', 200], ['full', 200]] as const) {
    await allow(agentAccess);
    assert.equal((await call(S.sendList, undefined, 'agent')).status, 200);
    assert.equal((await call(`${S.sendFacts}?artifact=${letter}`, undefined, 'agent')).status, 200);
    assert.equal((await call(S.sendUpload, PNG, 'agent', { 'content-type': 'image/png' })).status, status);
    const folder = tempDir('open-artifacts-send-out-');
    await call(S.sendSet, program({ folder }));
    const started = await call(S.sendStart, { artifact: letter, to: 'blog' }, 'agent');
    assert.equal(started.status, status, agentAccess);
    if (status === 200) assert.equal((await ended(started.body.id)).state, 'done');
    else {
      assert.match(started.body.message, /for the person to decide/);
      const theirs = await send({ to: 'blog' });
      assert.equal((await call(S.sendCancel, { id: theirs.id }, 'agent')).status, 403, 'nor may it end the person’s own');
    }
  }
});

test('the person lets agents send to one target, which is then theirs at every access level; the others are not', async () => {
  await call(S.sendSet, program({ folder: tempDir('open-artifacts-send-out-') }));
  await call(S.sendSet, program({ folder: tempDir('open-artifacts-send-out-') }, 'other'));
  const agentOf = async (name: string): Promise<unknown> => (await call<SendListResponse>(S.sendList)).body.targets.find((target) => target.name === name)!.agent;
  assert.equal(await agentOf('blog'), 'refused');
  const allowed = await call<SendListResponse>(S.sendAgent, { name: 'blog', allowed: true }, 'page');
  assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
  assert.deepEqual([await agentOf('blog'), await agentOf('other')], ['allowed', 'refused']);

  const run = await send({ to: 'blog' }, 'agent');
  assert.equal(run.state, 'done', JSON.stringify(run.error));
  assert.equal((await call(S.sendCancel, { id: run.id }, 'agent')).status, 200);
  assert.equal((await call(S.sendStart, { artifact: letter, to: 'other' }, 'agent')).status, 403);
  const targets = (await askSend({})).targets as Array<Record<string, unknown>>;
  assert.deepEqual(targets.filter(({ to }) => to === 'blog' || to === 'other').map(({ to, allowed: may }) => [to, may]), [['blog', true], ['other', false]]);
  assert.equal((await askSend({ to: 'blog' })).error, undefined);
  assert.equal((await askSend({ to: 'other' })).error!.code, 'not_granted');

  await allow('sharing');
  assert.deepEqual([await agentOf('blog'), await agentOf('other')], ['access', 'access']);
  await allow('protected');
  // A new label keeps it; another program under the name does not get it.
  await call(S.sendSet, { ...program(), target: { ...program().target, label: 'My blog' } });
  assert.equal(await agentOf('blog'), 'allowed');
  await call(S.sendSet, { name: 'blog', target: { command: [process.execPath, FIXTURE, 'elsewhere'] } });
  assert.equal(await agentOf('blog'), 'refused');
  await call(S.sendSet, program());
  await call(S.sendAgent, { name: 'blog', allowed: true });
  await call(S.sendAgent, { name: 'blog', allowed: false });
  assert.equal((await call(S.sendStart, { artifact: letter, to: 'blog' }, 'agent')).status, 403, 'taken back');

  assert.equal((await call(S.sendAgent, { name: 'nowhere', allowed: true })).status, 404);
  assert.equal((await call(S.sendAgent, { name: 'blog' })).status, 400);
  const log = readFileSync(join(files.logs(), 'daemon.log'), 'utf8');
  assert.match(log, /audit: .*agents may send to the send target blog/);
  assert.match(log, /audit: .*agents may not send to the send target blog/);
  await call(S.sendRemove, { name: 'other' });
});

test('a draft in the person’s account is an agent’s to make and to cancel at every access level', async () => {
  await call(S.sendSet, wechat());
  const cover = join(tempDir('open-artifacts-cover-'), 'cover.png');
  writeFileSync(cover, PNG);
  for (const agentAccess of ['protected', 'sharing', 'full'] as const) {
    await allow(agentAccess);
    const run = await send({ to: 'mp', fields: { cover, author: agentAccess } }, 'agent');
    assert.deepEqual([run.state, run.result?.state], ['done', 'draft'], JSON.stringify(run.error));
    assert.equal((await call(S.sendCancel, { id: run.id }, 'agent')).status, 200);
  }
  assert.equal([...services.wechat.drafts.values()].at(-1)!.author, 'full');
  assert.deepEqual(services.wechat.requests.filter(({ path }) => /publish|sendall|mass/.test(path)), []);
  assert.equal((await call(S.sendStart, { artifact: letter, to: 'nowhere' }, 'agent')).status, 404, 'a name nothing has is not found, not refused');
});

test("another site's page, and a process without the token, get none of it", async () => {
  await call(S.sendSet, wechat());
  for (const route of [S.sendList, `${S.sendFacts}?artifact=${letter}`, `${S.sendPicture}?artifact=${letter}&ref=blob/${'a'.repeat(32)}`, `${S.sendRun}?id=x`]) {
    assert.equal((await call(route, undefined, 'otherSite')).status, 403, route);
  }
  for (const route of [S.sendSet, S.sendRemove, S.sendTest, S.sendCheck, S.sendSignIn, S.sendSignOut, S.sendAgent, S.sendStart, S.sendCancel, S.sendUpload]) {
    assert.equal((await call(route, { name: 'mp' }, 'otherSite')).status, 403, route);
    assert.equal((await call(route, { name: 'mp' }, 'nobody')).status, 403, route);
    assert.equal((await call(route)).status, 405, `${route} is no read`);
  }
  // A form of another site can carry plain text or a picture's bytes only with its own origin.
  assert.equal((await call(S.sendUpload, PNG, 'otherSite', { 'content-type': 'image/png' })).status, 403);
  assert.equal((await call(S.sendList, {}, 'page')).status, 405, 'a list is no write');
  assert.equal((await call<SendListResponse>(S.sendList)).body.targets.some((target) => target.name === 'mp'), true);
});

test('signing in: the callback works once, for its own state, as a page that repeats nothing', async () => {
  const listed = await call<SendListResponse>(S.sendSet, google(), 'page');
  const view = listed.body.targets.find((target) => target.name === 'gdocs')!;
  assert.deepEqual([view.ready, view.signIn!.state, view.signIn!.callback], [false, 'out', `http://127.0.0.1:${new URL(state.url).port}/api/open-artifacts.${S.sendCallback}`]);
  const { body: signIn } = await call<{ url: string }>(S.sendSignIn, { name: 'gdocs' }, 'page');
  assert.ok(signIn.url.startsWith(`${services.google.origin}/`));
  heard.pop();

  // Another state, none at all, one with a refusal: nobody is signed in, and the real one still works.
  for (const query of ['code=abc&state=made-up', 'code=abc', '', 'error=access_denied&state=made-up', 'code=<script>&state=<script>']) {
    const page = await call<string>(`${S.sendCallback}?${query}`, undefined, 'otherSite');
    assert.equal(page.status, 400, query);
    assert.match(String(page.headers.get('content-type')), /^text\/html/);
    assert.doesNotMatch(page.body, /<script|made-up|abc/);
  }
  assert.equal((await call(S.sendCallback, {})).status, 405, 'it is no write');

  // As the browser does it: the service's page sends it back to the daemon's own address.
  const grant = await fetch(signIn.url, { redirect: 'manual' });
  const back = new URL(grant.headers.get('location')!);
  assert.equal(back.origin, `http://127.0.0.1:${new URL(state.url).port}`);
  const code = back.searchParams.get('code')!;
  const come = (): Promise<Answer<string>> => call<string>(`${S.sendCallback}${back.search}`, undefined, 'otherSite', { 'accept-language': 'zh-CN' });
  const done = await come();
  assert.equal(done.status, 200);
  assert.match(done.body, /已登录/);
  assert.deepEqual([done.headers.get('cache-control'), done.headers.get('referrer-policy')], ['no-store', 'no-referrer']);
  assert.match(String(done.headers.get('content-security-policy')), /default-src 'none'.*frame-ancestors 'none'/);
  assert.equal((await come()).status, 400, 'its state works once');
  const now = (await call<SendListResponse>(S.sendList)).body.targets.find((target) => target.name === 'gdocs')!;
  assert.deepEqual([now.ready, now.signIn!.state, now.signIn!.account], [true, 'in', 'someone@example.com']);

  const run = await send({ to: 'gdocs' });
  assert.deepEqual([run.state, run.result?.state], ['done', 'created'], JSON.stringify(run.error));
  assert.equal([...services.google.files.values()][0]!.name, 'A letter');
  const out = await call<SendListResponse>(S.sendSignOut, { name: 'gdocs' }, 'page');
  assert.equal(out.body.targets.find((target) => target.name === 'gdocs')!.signIn!.state, 'out');
  const said = heard.join('\n') + readFileSync(join(files.logs(), 'daemon.log'), 'utf8');
  for (const secret of [code, back.searchParams.get('state')!]) assert.equal(said.includes(secret), false);
});

test('what is asked wrong is said as the send says it, with a status', async () => {
  await call(S.sendSet, program());
  for (const [request, status, code] of [
    [{ artifact: letter, to: 'nowhere' }, 404, 'not_found'],
    [{ artifact: make('mute'), to: 'blog' }, 409, 'unsupported'],
    [{ artifact: 'art_000000000000', to: 'blog' }, 404, 'not_found'],
    [{ to: 'blog' }, 404, 'not_found'],
  ] as const) {
    const answer = await call(S.sendStart, request);
    assert.deepEqual([answer.status, answer.body.code], [status, code], JSON.stringify(answer.body));
  }
  // A page asks of every artifact whether it can be sent: with `probe`, "no" is an answer and not a refused request.
  const mute = make('mute');
  const asked = `${S.sendFacts}?artifact=${mute}`;
  assert.deepEqual([(await call(asked, undefined, 'page')).status, (await call(asked, undefined, 'page')).body.code], [409, 'unsupported']);
  const no = await call(`${asked}&probe=1`, undefined, 'page');
  assert.deepEqual([no.status, Object.keys(no.body), typeof no.body.unsupported], [200, ['unsupported'], 'string']);
  assert.equal((await call<SendFactsResponse>(`${S.sendFacts}?artifact=${letter}&probe=1`, undefined, 'page')).body.facts.title, 'A letter');
  assert.equal((await call(`${S.sendFacts}?artifact=art_000000000000&probe=1`, undefined, 'page')).status, 404);
  // What is wrong with what goes along is the run's.
  assert.equal((await send({ to: 'blog', fields: { unknown: 'x' } })).error!.code, 'invalid_request');
  assert.equal((await call(`${S.sendRun}?id=nope`)).status, 404);
  assert.equal((await call(S.sendCancel, { id: 'nope' })).status, 404);
  assert.equal((await call(S.sendUpload, Buffer.from('not a picture'), 'page', { 'content-type': 'image/png' })).status, 400);
  assert.equal((await call(S.sendUpload, Buffer.alloc((10 << 20) + 1), 'page', { 'content-type': 'image/png' })).status, 413);
});

test('a picture by its path is taken from the command line, never from a page', async () => {
  const folder = tempDir('open-artifacts-send-out-');
  const dump = join(folder, 'given.json');
  await call(S.sendSet, program({ folder, dump }));
  const cover = join(tempDir('open-artifacts-cover-'), 'cover.png');
  writeFileSync(cover, PNG);
  assert.equal((await send({ to: 'blog', fields: { cover } })).state, 'done');
  const { request, files: there } = JSON.parse(readFileSync(dump, 'utf8'));
  assert.equal(there[request.fields.cover], true);
  assert.equal((await send({ to: 'blog', fields: { cover } }, 'page')).error!.code, 'invalid_request');
  assert.equal((await send({ to: 'blog', fields: { cover: 'cover.png' } })).error!.code, 'invalid_request');
});

test('the agent’s action: where it can go; refused until the person allows it; then sent, or a task', async () => {
  const folder = tempDir('open-artifacts-send-out-');
  // Only places an agent needs leave for: a WeChat account, which an earlier test set up, takes its drafts without.
  await call(S.sendRemove, { name: 'mp' });
  await call(S.sendSet, program({ folder, digest: 'x' }));
  const reaches = async (): Promise<unknown> => (await api<{ tools: Array<{ name: string; annotations: { openWorldHint: boolean } }> }>(state, 'tools')).tools.find((one) => one.name === 'Artifact')!.annotations.openWorldHint;
  assert.equal(await reaches(), false);
  const read = await tool({ action: 'read', url: urlOf(letter) });
  assert.equal(JSON.stringify(read).includes('Not this one'), false, 'a type’s own action of that name is not listed');
  const blogSummary = (read.send_targets as { to: string }[]).find((target) => target.to === 'blog');
  assert.deepEqual(blogSummary, { to: 'blog', label: 'A folder', ready: true, allowed: false, leaves: 'document', supports: ['section', 'digest', 'cover', 'draft'] });

  const where = await askSend({});
  assert.equal(where.error, undefined, JSON.stringify(where.error));
  const blog = (where.targets as Array<Record<string, any>>).find((target) => target.to === 'blog')!;
  assert.deepEqual([where.title, blog.ready, blog.fields.map((field: { name: string }) => field.name)], ['A letter', true, ['section', 'digest', 'cover', 'draft']]);
  assert.equal(blog.allowed, false);
  assert.match(String(where.note), /Sending there needs the person's leave first/);
  assert.match(String(where.note), /turns on "Let agents send here" once/);
  assert.match(String(where.note), /Allow sharing or Full access in Settings → Access & limits → Agent permissions/);

  const before = exported.length;
  const refused = await askSend({ to: 'blog' });
  assert.equal(refused.error!.code, 'not_granted');
  assert.match(refused.error!.fix!, /action: "open", url, panel: "export"/);
  assert.equal(exported.length, before, 'nothing was even converted');

  await allow('sharing');
  assert.equal(await reaches(), true, 'an app’s approval check is told that a call may leave this computer');
  const sent = await askSend({ to: 'blog', title: 'Hello' });
  assert.equal(sent.error, undefined, JSON.stringify(sent.error));
  assert.deepEqual([sent.to, sent.state], ['blog', 'updated'], 'it was sent there before');
  assert.deepEqual(sent.notes, ['Left out: video.']);
  const again = await askSend({});
  assert.equal((again.targets as Array<Record<string, any>>).find((target) => target.to === 'blog')!.last.title, 'Hello');

  const wrong = await askSend({ to: 'nowhere' });
  assert.equal(wrong.error!.code, 'not_found');
  const mute = await askSend({ to: 'blog' }, make('mute'));
  assert.equal(mute.error!.code, 'unsupported');
  assert.match(JSON.stringify(await askSend({ to: 'blog', fields: { cover: 'here.png' } })), /absolute path/);
});

test('the agent’s action puts a doc in the WeChat drafts without more leave than the person’s request, with a cover and the rest it gives', async () => {
  const id = make('letter');
  await call(S.sendRemove, { name: 'mp' });
  await call(S.sendRemove, { name: 'gdocs' });
  await call(S.sendSet, program());
  const reaches = async (): Promise<unknown> => (await api<{ tools: Array<{ name: string; annotations: { openWorldHint: boolean } }> }>(state, 'tools')).tools.find((one) => one.name === 'Artifact')!.annotations.openWorldHint;
  assert.equal(await reaches(), false, 'the program is not the agent’s to send to');
  await call(S.sendSet, wechat());
  assert.equal(await reaches(), true, 'a call may leave this computer now');

  const where = await askSend({}, id);
  const targets = where.targets as Array<Record<string, any>>;
  assert.deepEqual(targets.map(({ to, allowed, leaves }) => [to, allowed, leaves]).sort(), [['blog', false, 'document'], ['mp', true, 'draft']]);
  const fields = targets.find(({ to }) => to === 'mp')!.fields as Array<{ name: string; help?: string }>;
  assert.deepEqual(fields.map(({ name }) => name), ['author', 'digest', 'cover', 'sourceUrl', 'comments', 'fansOnly']);
  assert.ok(fields.find(({ name }) => name === 'cover')!.help, 'what is used when none is chosen is not said');
  assert.match(String(where.note), /Send only when the person asks/);
  assert.match(String(where.note), /A target with allowed: false needs the person's leave first/);

  const cover = join(workspace, 'cover.png');
  writeFileSync(cover, PNG);
  const had = services.wechat.drafts.size;
  const sent = await askSend({ to: 'mp', title: 'From the agent', fields: { author: 'Lin', digest: 'In short.', cover, sourceUrl: 'https://example.com/a', fansOnly: true } }, id);
  assert.deepEqual([sent.error, sent.to, sent.state, sent.url], [undefined, 'mp', 'draft', 'https://mp.weixin.qq.com/']);
  assert.equal(services.wechat.drafts.size, had + 1);
  const draft = [...services.wechat.drafts.values()].at(-1)!;
  assert.deepEqual(
    [draft.title, draft.author, draft.digest, draft.content_source_url, draft.need_open_comment, draft.only_fans_can_comment],
    ['From the agent', 'Lin', 'In short.', 'https://example.com/a', 1, 1],
  );
  assert.deepEqual(services.wechat.materials.get(draft.thumb_media_id)!.bytes, PNG);

  // The next one replaces that draft and keeps what it does not say.
  assert.equal((await askSend({ to: 'mp', fields: { cover, comments: false } }, id)).state, 'draft');
  assert.equal(services.wechat.drafts.size, had + 1);
  const now = [...services.wechat.drafts.values()].at(-1)!;
  assert.deepEqual([now.author, now.need_open_comment, now.only_fans_can_comment], ['Lin', 0, 0]);

  assert.equal((await askSend({ to: 'blog' }, id)).error!.code, 'not_granted');
});

test('a blog or website: set up, tested and checked by the person; an agent is told what it says of itself', async () => {
  const { micropub } = services;
  await allow('protected');
  const set = await call<SendListResponse>(S.sendSet, { ...site(), target: { ...site().target, mediaHost: 'files.example.com' } }, 'page');
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const view = set.body.targets.find((target) => target.name === 'site')!;
  assert.deepEqual([view.label, view.drafts, view.agent], ['My blog', 'yes', 'refused']);
  assert.equal('mediaHost' in JSON.parse(readFileSync(files.send(), 'utf8')).targets.site, false);
  assert.deepEqual((await call<SendTestResult>(S.sendTest, { name: 'site' }, 'page')).body, { ok: true, site: { label: 'My blog', drafts: 'yes', mediaHost: new URL(micropub.origin).host } });

  const checked = await call<SendCheckResult>(S.sendCheck, { name: 'site' }, 'page');
  assert.equal(checked.status, 200, JSON.stringify(checked.body));
  assert.deepEqual([checked.body.ok, checked.body.steps.map((step) => step.state).join()], [true, Array(10).fill('pass').join()], JSON.stringify(checked.body));
  assert.ok(checked.body.url!.startsWith(micropub.origin));
  assert.equal((await call(S.sendCheck, { name: 'nowhere' })).status, 404);
  await call(S.sendSet, wechat());
  assert.equal((await call(S.sendCheck, { name: 'mp' })).status, 409);
  assert.equal((await call(S.sendCheck, { name: 'site', publish: 'yes' })).status, 400);

  // Reading the record asks the site nothing; what it said before is known.
  const before = micropub.requests.length;
  const record = await tool({ action: 'read', url: urlOf(letter) });
  assert.equal(micropub.requests.length, before);
  assert.deepEqual((record.send_targets as { to: string }[]).find((target) => target.to === 'site'), { to: 'site', provider: 'micropub', label: 'My blog', ready: true, allowed: false, leaves: 'document', drafts: 'yes', supports: ['digest', 'tags', 'cover', 'slug', 'publish', 'series'] });
  assert.equal((await askSend({ to: 'site' })).error!.code, 'not_granted');

  assert.equal((await call(S.sendAgent, { name: 'site', allowed: true }, 'page')).status, 200);
  const where = await askSend({});
  const target = (where.targets as Array<Record<string, any>>).find(({ to }) => to === 'site')!;
  assert.deepEqual([target.allowed, target.drafts, target.fields.find(({ name }: { name: string }) => name === 'publish').newOnly], [true, 'yes', true]);
  assert.match(String(where.note), /gets a new post as a draft unless fields\.publish is true: set that only when the person asks you to publish/);
  assert.doesNotMatch(String(where.note), /drafts "unknown"/);
  const sent = await askSend({ to: 'site', fields: { tags: 'one, two' } });
  assert.deepEqual([sent.error, sent.state], [undefined, 'draft']);
  assert.match(String(sent.url), /\?preview=/);
  assert.deepEqual(micropub.postAt(`${micropub.origin}/posts/a-letter`)!.properties.category, ['one', 'two']);

  // One that does not say whether it keeps drafts.
  micropub.state.config = { 'open-artifacts': undefined };
  await call(S.sendTest, { name: 'site' });
  assert.match(String((await askSend({})).note), /drafts "unknown": the site does not say that it keeps drafts, so it may publish the post at once\. Say so before the first send there\./);
  const again = await askSend({ to: 'site', mode: 'new' });
  assert.match(JSON.stringify(again.notes), /the post may be public already: ask the person to open it and look/);
  micropub.state.config = undefined;
  await call(S.sendRemove, { name: 'site' });
});

test('what was sent is kept while the artifact is in the trash, and goes with a target that is removed', async () => {
  await call(S.sendSet, program({ folder: tempDir('open-artifacts-send-out-') }));
  const id = make('letter');
  const started = await call<SendRun>(S.sendStart, { artifact: id, to: 'blog' });
  assert.equal((await ended(started.body.id)).state, 'done');
  const record = join(files.sendRecords(), `${id}.json`);
  assert.ok(existsSync(record));
  assert.equal((await call('artifacts.delete', { id })).status, 200);
  assert.ok(existsSync(record), 'it can come back from the trash');
  daemon.send.prune();
  assert.ok(existsSync(record));
  assert.equal((await call(S.sendRemove, { name: 'blog' }, 'page')).status, 200);
  assert.equal(existsSync(record), false);
});

test('no key, password or token is in an answer, an event or the log; every change is audited', async () => {
  await call(S.sendSet, program({ fixture: 'echo-key' }));
  const run = await send({ to: 'blog' });
  assert.equal(run.state, 'failed');
  await call(S.sendTest, { target: { ...wechat().target, secrets: { appSecret: 'wrong-secret-0123456789' } } });
  const log = readFileSync(join(files.logs(), 'daemon.log'), 'utf8');
  const said = heard.join('\n');
  for (const secret of [services.wechat.appSecret, services.google.clientSecret, PROGRAM_KEY, 'wrong-secret-0123456789', ...services.wechat.tokens(), ...services.google.tokens(), ...services.micropub.tokens()]) {
    assert.equal(said.includes(secret), false, 'in an answer or an event');
    assert.equal(log.includes(secret), false, 'in the log');
  }
  for (const line of [/audit: .*mp.*asked by .*the Shell.*send\.set/, /audit: sending art_\w+ to mp, asked by/, /audit: signing in to the send target gdocs/, /audit: tested the send target mp \(it works\)/, /audit: tested the send target site \(it works, its files go to 127\.0\.0\.1:\d+\)/, /audit: checked the send target site \(nothing wrong; a post stays there\), asked by/, /audit: removed the send target blog/]) assert.match(log, line);
  assert.match(said, /"send\/(progress|changed)/);
});
