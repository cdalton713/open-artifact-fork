// The names from before Open Artifact became Open Artifacts, still answered: a real daemon (`open-artifacts daemon run`,
// from source) in a temporary OPEN_ARTIFACTS_HOME, met the way programs written for 0.22 meet it. Nothing here goes
// through @openartifactsai/harness-kit: each case speaks the wire as the 0.22 kit, CLI or page did.
//
//  (a) A 0.22 harness-kit finds the running daemon: `GET /__open-artifact/health` answers 200 with `openArtifact: 1`
//      (and `openArtifacts: 1`), as `readDaemon` there requires.
//  (b) A 0.22 adapter on the Harness API: a WebSocket at `/__harness` asking only for `open-artifact-harness` gets that
//      subprotocol; hello, `session.attach` and `tools.call` work; a type folder whose `artifact-type.json` keeps its
//      hints under `openArtifact` (and `engines.openArtifact`) is created from by its old `open-artifact://type/…`
//      address; a request from the page reaches the adapter as `wake.deliver` with `source.kind` `open-artifact.event`.
//  (c) A 0.22 poller: `POST /api/open-artifact.session.attach` with the `X-Open-Artifact-Harness` header; tool calls
//      over `/mcp` with the 0.22 `open-artifact mcp` bridge's `X-Open-Artifact-*` headers; a Library API call at
//      `/api/open-artifact.artifacts.ask`; `session.wait` at the older path hands the wake with the older kind.
//  (d) An old `open-artifact://artifact/<id>` address in tool calls (Artifact read, ArtifactData) is the artifact.
//  (e) In Chrome: a page using `window.openArtifact.use('db')`, and one importing `/_/openartifact:db`, run and write
//      to the artifact's database, which the agent reads.
//
// With --no-browser the Chrome case is skipped (it says so) and the rest runs.
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { samplePage } from './lib/sample-pages.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
/** In a page's own frame. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost')";

function noBrowser() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html'))) return 'the Shell is not built (npm run build)';
  return false;
}
const browserSkip = noBrowser();
if (browserSkip) console.log(`# legacy-wire: the Chrome case skipped: ${browserSkip}`);

/** A TCP port nobody listens on now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** A type written for 0.22: its hints under `openArtifact`, its protocol range under `engines.openArtifact`. */
const LEGACY_TYPE = {
  name: 'Old note',
  description: 'A one-page note, written for Open Artifact 0.22.',
  when: 'The person wants a short note.',
  openArtifact: { exports: ['MD', 'html'], offer: 'Offer a note when the person asks for one.' },
  engines: { openArtifact: '>=1' },
};

/** A page written for 0.22 against `window.openArtifact`. */
const GLOBAL_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Old global</title></head>
<body><p id="status">loading</p>
<script>
  (async () => {
    const same = window.openArtifact === window.openArtifacts;
    const db = await window.openArtifact.use('db');
    const ref = db.collection('notes').doc('global');
    await ref.set({ text: 'from window.openArtifact' });
    const snap = await ref.get();
    document.getElementById('status').textContent = 'ready ' + same + ' ' + snap.data().text;
  })().catch((error) => { document.getElementById('status').textContent = 'failed: ' + (error.code || error.message); });
</script>
</body></html>
`;

/** A page written for 0.22 importing `/_/openartifact:db`. */
const IMPORT_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Old import</title></head>
<body><p id="status">loading</p>
<script type="module">
  import db from '/_/openartifact:db';
  import use from '/_/openartifact:use';
  const status = document.getElementById('status');
  try {
    if (db !== (await use('db'))) throw new Error('two databases');
    const ref = db.collection('notes').doc('import');
    await ref.set({ text: 'from /_/openartifact:db' });
    status.textContent = 'ready ' + (await ref.get()).data().text;
  } catch (error) { status.textContent = 'failed: ' + (error.code || error.message); }
</script>
</body></html>
`;

describe('names from before the rename still work', () => {
  const ctx = { calls: [], wakes: [] };
  const daemonLog = () => {
    try {
      return fs.readFileSync(path.join(ctx.home, 'logs', 'daemon.log'), 'utf8');
    } catch {
      return '';
    }
  };

  /** A request to the daemon with its token, at `pathname` as given (no rewriting here). */
  const request = (pathname, { method = 'GET', headers = {}, body } = {}) =>
    fetch(`${ctx.state.url}${pathname}`, {
      method,
      headers: { Authorization: `Bearer ${ctx.state.token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  const postJson = async (pathname, body, headers) => {
    const response = await request(pathname, { method: 'POST', body, headers });
    const text = await response.text();
    assert.equal(response.status, 200, `${pathname}: ${response.status} ${text}`);
    return JSON.parse(text);
  };

  /** The 0.22 adapter's JSON-RPC call over its WebSocket. */
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++ctx.nextId;
      ctx.pending.set(id, { resolve, reject });
      ctx.ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  /** A tool call as the 0.22 adapter's session. */
  const tool = async (name, args, session = 'ws-1') => {
    const out = await rpc('tools.call', { name, arguments: args, caller: { session, workspace: ctx.workspace } });
    assert.equal(out?.error, undefined, JSON.stringify(out?.error));
    return out;
  };

  /** A tool call through `/mcp` as the 0.22 `open-artifact mcp` bridge sends it. */
  const mcpTool = async (name, args) => {
    const response = await request('/mcp', {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/event-stream',
        'X-Open-Artifact-Harness': 'legacy-poll',
        'X-Open-Artifact-Session': 'poll-1',
        'X-Open-Artifact-Workspace': encodeURIComponent(ctx.workspace),
      },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    });
    const reply = await response.json();
    assert.equal(reply.error, undefined, JSON.stringify(reply.error));
    assert.notEqual(reply.result.isError, true, JSON.stringify(reply.result));
    return reply.result.structuredContent ?? JSON.parse(reply.result.content[0].text);
  };

  before(async () => {
    const root = tmpDir('legacy-wire');
    ctx.home = path.join(root, 'home');
    ctx.workspace = path.join(root, 'work');
    const types = path.join(root, 'types');
    for (const dir of [ctx.workspace, types]) fs.mkdirSync(dir, { recursive: true });
    const note = path.join(types, 'old-note');
    fs.mkdirSync(note);
    fs.writeFileSync(path.join(note, 'artifact-type.json'), JSON.stringify(LEGACY_TYPE, null, 2));
    fs.writeFileSync(path.join(note, 'index.html'), samplePage('reading-log'));
    ctx.env = {
      ...process.env,
      HOME: path.join(root, 'user-home'),
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: types,
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'type-servers'),
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
    };
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_WORKSPACE_FOLDERS_ONLY', 'OPEN_ARTIFACTS_DAEMON_BIN']) delete ctx.env[name];
    fs.mkdirSync(ctx.env.HOME);
    ctx.port = await freePort();
    ctx.out = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(ctx.port)], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', (chunk) => (ctx.out += chunk));
    ctx.daemon.stderr.on('data', (chunk) => (ctx.out += chunk));
    ctx.exited = new Promise((resolve) => ctx.daemon.once('exit', resolve));
    ctx.stopAll = () => ctx.daemon?.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.stopAll);
    const json = path.join(ctx.home, 'daemon.json');
    assert.ok(await until(() => fs.existsSync(json), 30000), `the daemon did not start:\n${ctx.out}`);
    // What the 0.22 kit reads: daemon.json's url and token.
    ctx.state = JSON.parse(fs.readFileSync(json, 'utf8'));
    assert.ok(ctx.state.url && ctx.state.token, JSON.stringify(ctx.state));
  });

  after(async () => {
    ctx.ws?.close();
    await ctx.browser?.close();
    if (ctx.daemon?.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, new Promise((resolve) => setTimeout(resolve, 10000))]);
    }
    ctx.stopAll?.();
    if (ctx.stopAll) process.off('exit', ctx.stopAll);
    removeTmp();
  });

  it('(a) a 0.22 harness-kit finds the daemon at /__open-artifact/health, marked openArtifact: 1', T, async () => {
    // readDaemon in the 0.22 kit: a 1.5 s GET, then `body?.openArtifact === 1`.
    const response = await fetch(`${ctx.state.url}/__open-artifact/health`, { signal: AbortSignal.timeout(1500) });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.openArtifact, 1, JSON.stringify(body));
    assert.equal(body.openArtifacts, 1, JSON.stringify(body));
    assert.equal(typeof body.version, 'string');
    // The new path answers the same.
    const current = await (await fetch(`${ctx.state.url}/__open-artifacts/health`)).json();
    assert.deepEqual({ ...current, nodeChildren: null }, { ...body, nodeChildren: null });
  });

  it('(b) a 0.22 adapter: the older subprotocol, hello, an old type by its old address, and a wake of the older kind', T, async () => {
    ctx.nextId = 0;
    ctx.pending = new Map();
    ctx.ws = new WebSocket(`${ctx.state.url.replace(/^http/, 'ws')}/__harness`, ['open-artifact-harness']);
    await new Promise((resolve, reject) => {
      ctx.ws.addEventListener('open', resolve, { once: true });
      ctx.ws.addEventListener('error', () => reject(new Error(`the WebSocket did not open:\n${daemonLog()}`)), { once: true });
    });
    assert.equal(ctx.ws.protocol, 'open-artifact-harness', 'answered in the subprotocol it asked for');
    ctx.ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.method) {
        // The daemon's call: answered as the 0.22 kit's handlers do.
        ctx.calls.push(message);
        if (message.method === 'wake.deliver') ctx.wakes.push(message.params);
        if (message.id !== undefined) ctx.ws.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: message.method === 'wake.deliver' ? { status: 'delivered' } : { ok: true } }));
        return;
      }
      const waiting = ctx.pending.get(message.id);
      if (!waiting) return;
      ctx.pending.delete(message.id);
      if (message.error) waiting.reject(Object.assign(new Error(message.error.message), message.error));
      else waiting.resolve(message.result);
    });
    // The hello of a 0.22 kit.
    const hello = await rpc('hello', {
      harness: 'legacy-ws',
      token: ctx.state.token,
      caps: { tools: 'native', wake: {} },
      protocols: { min: 1, max: 1 },
      kit: { name: '@open-artifact/harness-kit', version: '0.22.0' },
      agentName: 'Old adapter',
    });
    assert.equal(hello.protocol, 1);
    assert.ok(Array.isArray(hello.features));
    const attached = await rpc('session.attach', { session: 'ws-1', workspace: ctx.workspace, title: 'Old chat', status: 'idle' });
    assert.ok(attached.key, JSON.stringify(attached));

    // The old type folder: listed with what its `openArtifact` hints say.
    const described = await tool('Artifact', { action: 'read', type_url: 'open-artifact://type/old-note' });
    const summary = JSON.stringify(described);
    assert.match(summary, /"exports":\["md","html"\]/, summary);
    assert.doesNotMatch(summary, /problems/, summary);
    // Created from by its old address. Over the older subprotocol the answer's links are in the scheme the 0.22 kit
    // knows as its own (its owns() reads open-artifact://).
    const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifact://type/old-note', title: 'Old note', folder: 'old-note', open: 'never' });
    assert.match(made.url, /^open-artifact:\/\/artifact\//, JSON.stringify(made));
    ctx.noteId = String(made.url).split('/').at(-1);

    // A request from the artifact's page, at the older Library API path, wakes the adapter's session.
    const asked = await postJson('/api/open-artifact.artifacts.ask', { id: ctx.noteId, text: 'Make the title blue' }, { 'X-Open-Artifact-Client': 'cli' });
    assert.ok(asked.via, JSON.stringify(asked));
    assert.ok(await until(() => ctx.wakes.length > 0, 15000), `no wake.deliver came:\n${daemonLog()}`);
    const wake = ctx.wakes[0];
    assert.equal(wake.session, 'ws-1');
    assert.equal(wake.source?.kind, 'open-artifact.event', JSON.stringify(wake.source));
    assert.match(wake.text, /Make the title blue/);
  });

  it('(c) a 0.22 poller: attach at /api/open-artifact.session.attach, tools over /mcp with X-Open-Artifact-*, the wake by session.wait', T, async () => {
    const attached = await postJson('/api/open-artifact.session.attach', { session: 'poll-1', workspace: ctx.workspace, title: 'Polled chat' }, { 'X-Open-Artifact-Harness': 'legacy-poll' });
    assert.ok(attached.key, JSON.stringify(attached));
    assert.deepEqual(attached.inbox, []);
    // The 0.22 bridge's headers name the session; the artifact is its own.
    const made = await mcpTool('Artifact', { action: 'publish', type_url: 'open-artifact://type/old-note', title: 'Polled note', folder: 'polled-note', open: 'never' });
    assert.match(made.url, /^open-artifacts:\/\/artifact\//, JSON.stringify(made));
    const id = String(made.url).split('/').at(-1);
    // A long poll waits; the request from the page comes down it with the older kind.
    const waiting = postJson('/api/open-artifact.session.wait', { session: 'poll-1', workspace: ctx.workspace, timeoutMs: 15000 }, { 'X-Open-Artifact-Harness': 'legacy-poll' });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await postJson('/api/open-artifact.artifacts.ask', { id, text: 'Shorter, please' });
    const { messages } = await waiting;
    assert.equal(messages.length, 1, JSON.stringify(messages));
    assert.equal(messages[0].source?.kind, 'open-artifact.event', JSON.stringify(messages[0]));
    assert.match(messages[0].text, /Shorter, please/);
    // The polling session is attached under the harness the older header named (listed at the older path too).
    const harnesses = await (await request('/api/open-artifact.harnesses')).json();
    assert.ok(harnesses.sessions.some((s) => s.harness === 'legacy-poll' && s.session === 'poll-1'), JSON.stringify(harnesses.sessions));
    await postJson('/api/open-artifact.session.detach', { session: 'poll-1', workspace: ctx.workspace }, { 'X-Open-Artifact-Harness': 'legacy-poll' });
  });

  it('(d) an old open-artifact://artifact/<id> address is the artifact', T, async () => {
    const note = await tool('Artifact', { action: 'read', url: `open-artifact://artifact/${ctx.noteId}` });
    assert.equal(note.url, `open-artifact://artifact/${ctx.noteId}`, JSON.stringify(note).slice(0, 400));
    // The same artifact by its new address, over /mcp (where links keep the new scheme).
    const current = await mcpTool('Artifact', { action: 'read', url: `open-artifacts://artifact/${ctx.noteId}` });
    assert.equal(current.url, `open-artifacts://artifact/${ctx.noteId}`, JSON.stringify(current).slice(0, 400));
    // A page that keeps a database, made by the page type's old address.
    const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifact://type/page', title: 'Old data', capabilities: { db: true }, open: 'never' });
    const id = String(made.url).split('/').at(-1);
    const old = `open-artifact://artifact/${id}`;
    await tool('ArtifactData', { action: 'set', url: old, path: 'notes/one', data: { text: 'by the old address' } });
    const listed = await tool('ArtifactData', { action: 'list', url: made.url, collection: 'notes' });
    assert.deepEqual(listed.docs.map((d) => d.data.text), ['by the old address']);
    // And over /mcp, as the 0.22 bridge sends it.
    const viaMcp = await mcpTool('ArtifactData', { action: 'get', url: old, path: 'notes/one' });
    assert.equal(viaMcp.doc?.data?.text ?? viaMcp.data?.text, 'by the old address', JSON.stringify(viaMcp));
  });

  it("(e) pages written for 0.22: window.openArtifact.use('db') and an import of /_/openartifact:db", { ...T, skip: browserSkip }, async () => {
    ctx.browser = await launch({ width: 1000, height: 700 });
    const inPage = async (page, expression) => (await page.evaluateAll(`${IN_PAGE} ? (${expression}) : undefined`).catch(() => [])).find((v) => v !== undefined);
    for (const [title, html, expected] of [
      ['Old global', GLOBAL_PAGE, 'ready true from window.openArtifact'],
      ['Old import', IMPORT_PAGE, 'ready from /_/openartifact:db'],
    ]) {
      // Made by the 0.22 adapter, by the page type's old address.
      const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifact://type/page', title, capabilities: { db: true }, open: 'never' });
      await tool('Artifact', { action: 'publish', url: made.url, files: { 'index.html': html } });
      const id = String(made.url).split('/').at(-1);
      const page = await ctx.browser.load(`${ctx.state.url}/a/${id}`, { ready: `${IN_PAGE} && /^(ready|failed)/.test(document.getElementById('status')?.textContent ?? '')`, ignore: [/favicon\.ico/] });
      const frames = await page.evaluateAll("location.href + ' | ' + (document.getElementById('status')?.textContent ?? '-')").catch(() => []);
      assert.equal(await inPage(page, "document.getElementById('status').textContent"), expected, `${title}: ${JSON.stringify({ frames, problems: page.problems })}`);
      const listed = await tool('ArtifactData', { action: 'list', url: made.url, collection: 'notes' });
      assert.equal(listed.docs.length, 1, JSON.stringify(listed));
      assert.equal(listed.docs[0].data.text, expected.replace(/^ready (true )?/, ''));
      assert.deepEqual(page.problems, [], title);
      await page.close();
    }
  });
});
