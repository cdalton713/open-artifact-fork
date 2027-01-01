import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { basename, dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { artifactIdOf, type DaemonState, type McpMeta, type ToolCallResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { parseActions } from '../src/servers.ts';
import { checkArgs, inFolder } from '../src/tools.ts';

let daemon: Daemon;
let state: DaemonState;
let typeServer: Server;
/** `GET /__open-artifacts/actions` answered so far. */
let listed = 0;
/** The last arguments of the reserved actions. */
const seen: { read?: any; write?: any; replies: any[]; resolves: any[] } = { replies: [], resolves: [] };
const SHA_A = 'a'.repeat(64);
const SHA_STALE = 'b'.repeat(64);
const THREADS = [
  {
    id: 't1-sent',
    status: 'open',
    agent: { status: 'replied' },
    messages: [
      { from: 'user', text: 'Fix it', at: '2026-01-01T00:00:00.000Z' },
      { from: 'agent', text: 'Done.', at: '2026-01-02T00:00:00.000Z' },
    ],
  },
  { id: 't2-team', status: 'open', messages: [{ from: 'user', text: 'Not for the agent', at: '2026-03-01T00:00:00.000Z' }] },
  { id: 't3', status: 'resolved', agent: { status: 'replied' }, messages: [{ from: 'user', text: 'Old', at: '2025-12-01T00:00:00.000Z' }] },
];

/** The reserved open-artifacts.db.* and open-artifacts.comments.* actions, enough to see what the daemon sends and does with the answers. */
function reserved(name: string, args: any): [number, unknown] {
  switch (name) {
    case 'open-artifacts.db.read':
      seen.read = args;
      if (args.path === 'notes/a') return [200, { path: 'notes/a', exists: true, sha256: SHA_A, data: { t: 1 } }];
      if (args.path === 'old') return [200, { collection: 'old', docs: [{ id: 'x', data: {} }] }];
      return [200, { collection: args.path, ...(args.query ? { query: true } : {}), docs: [{ id: 'a', path: `${args.path}/a`, sha256: SHA_A, data: { t: 1 } }], total: 1 }];
    case 'open-artifacts.db.write':
      seen.write = args;
      if (args.writes.some((w: any) => w.if_match === SHA_STALE)) {
        return [409, { code: 'conflict', message: 'notes/a changed since you read it: nothing was written.', fix: 'Merge, then write again.', current: { 'notes/a': { exists: true, sha256: SHA_A, data: { t: 1 } } } }];
      }
      return [200, { writes: args.writes.map((w: any) => ({ op: w.op, path: w.path, sha256: w.op === 'delete' ? null : 'c'.repeat(64) })) }];
    case 'open-artifacts.comments.read':
      return [200, { threads: THREADS.filter((t) => args.all || t.status !== 'resolved'), sent_tracked: true }];
    case 'open-artifacts.comments.reply':
      seen.replies.push(args);
      return [200, { thread: { id: args.thread_id } }];
    case 'open-artifacts.comments.resolve':
      seen.resolves.push(args);
      return [200, { thread: { id: args.thread_id, status: args.reopen ? 'open' : 'resolved' } }];
    default:
      return [404, { code: 'unknown_action', message: 'No such action.' }];
  }
}
const workspace = tempDir('open-artifacts-ws-');
const caller = { harness: 'dsh', session: 'tools-1', workspace };
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');

/** A type server for the `greeter` URL type: three actions and a hidden one. */
function greeterServer(): Promise<number> {
  typeServer = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const send = (status: number, body: unknown): void => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const body = raw ? (JSON.parse(raw) as { args?: Record<string, unknown> }) : {};
      if (req.method === 'GET' && req.url === '/__open-artifacts/actions') {
        listed += 1;
        return send(200, {
          actions: [
            { name: 'greet', title: 'Say hello', effect: 'read', schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
            { name: 'check', title: 'Check the card' },
            { name: 'fail', title: 'Always fails' },
            { name: 'render', title: 'Render the card (long)', effect: 'write', long: true },
            { name: 'restyle', title: 'Restyle the card; the open page saves it' },
            { name: 'open-artifacts.db.read', title: 'reserved' },
            { name: 'bad name!', title: 'not a name' },
          ],
        });
      }
      if (req.url?.startsWith('/__open-artifacts/actions/open-artifacts.')) return send(...reserved(req.url.slice('/__open-artifacts/actions/'.length), body.args ?? {}));
      if (req.url === '/__open-artifacts/actions/greet') return send(200, { hello: body.args?.name });
      if (req.url === '/__open-artifacts/actions/check') return send(200, { check: { problems: 0, findings: [] } });
      if (req.url === '/__open-artifacts/actions/fail' && body.args?.why) return send(409, { code: 'refused', message: 'Not that one.', data: { refusal: body.args.why } });
      if (req.url === '/__open-artifacts/actions/fail') return send(400, { code: 'invalid_argument', message: 'Not today.', fix: 'Try tomorrow.' });
      if (req.url === '/__open-artifacts/actions/render') return send(200, { task: `task_${String((body as { id?: string }).id)}`, pending: true, note: 'runs in the background' });
      if (req.url === '/__open-artifacts/actions/restyle') {
        // The page saves what the action changed: a touch with the person's name, while the action runs.
        const id = String((body as { id?: string }).id);
        void typeApi('touch', { id, author: 'Ada', paths: ['style.css'] }).then(() => send(200, { restyled: true }));
        return;
      }
      return send(404, { code: 'unknown_action', message: 'No such action.' });
    });
  });
  return new Promise((done) => typeServer.listen(0, '127.0.0.1', () => done((typeServer.address() as { port: number }).port)));
}

before(async () => {
  const port = await greeterServer();
  const dir = join(process.env.OPEN_ARTIFACTS_USER_TYPES!, 'greeter');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'artifact-type.json'),
    JSON.stringify({
      name: 'Greeter',
      description: 'Greeting cards as local files. A second sentence.',
      when: 'The person wants a greeting card.',
      intents: ['greeting'],
      entry: { url: `http://127.0.0.1:${port}/{id}`, actions: true },
      openArtifacts: { exports: ['txt'], uses: ['greeter', 'not a type!'] },
      titleFrom: 'card.json#/title',
    }),
  );
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-'), workspaceFoldersOnly: true });
  state = (await readDaemon())!;
});

after(() => {
  daemon.close();
  typeServer.close();
});

/** Calls the daemon's Type API as the greeter's server. */
function typeApi(name: string, body: unknown): Promise<Response> {
  return fetch(`${state.url}/api/open-artifacts.type.${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${daemon.typeToken('greeter')}` },
    body: JSON.stringify(body),
  });
}

/** Calls a tool as {@link caller}. */
function tool(name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
  return api<ToolCallResult>(state, 'tools.call', { name, arguments: args, caller });
}

async function createGreeter(title: string): Promise<string> {
  const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/greeter', title });
  assert.equal(made.error, undefined, JSON.stringify(made.error));
  return String(made.url);
}

test('constrained creation and adoption keep the same default, explicit, and workspace-root placement', () => {
  const root = tempDir('open-artifacts-placement-');
  const who = { ...caller, workspace: root };
  const tools = daemon.tools;
  assert.equal(tools.resolveFolder(undefined, who, 'New card'), join(root, 'artifacts', 'new-card'));
  assert.equal(tools.resolveFolder('chosen', who), join(root, 'chosen'));
  assert.equal(tools.resolveFolder('.', who), root);
  assert.throws(() => tools.resolveFolder(undefined, { ...who, workspace: null }), { code: 'not_granted' });
  // A workspace-confined daemon keeps artifacts in the workspace, whatever the call or the settings say.
  assert.throws(() => tools.resolveFolder(undefined, who, 'New card', 'home'), { code: 'not_granted' });
  assert.equal(tools.resolveFolder(undefined, who, 'New card', 'workspace'), join(root, 'artifacts', 'new-card'));
  // Nor does a settings file in the workspace move them: a confined daemon reads none.
  mkdirSync(join(root, '.agents', 'open-artifacts'), { recursive: true });
  writeFileSync(join(root, '.agents', 'open-artifacts', 'settings.json'), JSON.stringify({ artifactsLocation: 'home', artifactsDir: 'elsewhere' }));
  assert.equal(tools.resolveFolder(undefined, who, 'New card'), join(root, 'artifacts', 'new-card'));
  const sibling = tempDir('open-artifacts-other-');
  assert.equal(dirname(root), dirname(sibling));
  assert.throws(() => tools.resolveFolder(join('..', basename(sibling)), who), { code: 'not_granted' });
});

test('inFolder: the folder itself and what is under it, not a sibling whose name starts the same', () => {
  assert.equal(inFolder('/w/proj', '/w/proj'), true);
  assert.equal(inFolder('/w/proj/', '/w/proj'), true);
  assert.equal(inFolder('/w/proj/deck', '/w/proj/'), true);
  assert.equal(inFolder('/w/project', '/w/proj'), false);
  assert.equal(inFolder('/w', '/w/proj'), false);
  assert.equal(inFolder('/anything', '/'), true);
});

test('a confined listing: an artifact at the workspace top is the workspace\'s, and one in another workspace is never shown', async () => {
  const top = tempDir('open-artifacts-ws-top-');
  const maker = { harness: 'dsh', session: 'maker-1', workspace: top };
  const made = await api<ToolCallResult>(state, 'tools.call', {
    name: 'Artifact',
    arguments: { action: 'publish', type_url: 'open-artifacts://type/greeter', title: 'Workspace top card', folder: '.' },
    caller: maker,
  });
  assert.equal(made.error, undefined, JSON.stringify(made.error));
  const peer = { harness: 'dsh', session: 'peer-1', workspace: top };
  const listed = await api<ToolCallResult>(state, 'tools.call', { name: 'Artifact', arguments: { action: 'list', query: 'workspace top' }, caller: peer });
  const rows = listed.artifacts as Array<{ url: string; mine: boolean }>;
  assert.deepEqual(rows.map((a) => a.url), [made.url], 'another session in the same workspace sees an artifact made at its top');
  assert.equal(rows[0]!.mine, false);
  // The default caller works in another workspace: neither "mine" nor "all" shows it the folder.
  for (const scope of ['mine', 'all']) {
    const other = await tool('Artifact', { action: 'list', scope, query: 'workspace top' });
    assert.deepEqual(other.artifacts, [], `scope ${scope}`);
  }
});

test('a confined MCP bridge cannot publish for a conversation in another workspace', async () => {
  const pinned = tempDir('open-artifacts-pinned-');
  const other = { harness: 'antigravity', session: 'outside', workspace: tempDir('open-artifacts-other-') };
  await api(state, 'hook', { event: 'SessionStart', ...other });
  const headers = {
    'Content-Type': 'application/json', Authorization: `Bearer ${state.token}`,
    'X-Open-Artifacts-Harness': other.harness, 'X-Open-Artifacts-Workspace': encodeURIComponent(pinned),
  };
  const publish = async (title: string, _meta: McpMeta) => {
    const args = { action: 'publish', type_url: 'open-artifacts://type/greeter', title };
    const response = await fetch(`${state.url}/mcp`, {
      method: 'POST', headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'Artifact', arguments: args, _meta } }),
    });
    const { result } = (await response.json()) as { result: { content: Array<{ text: string }>; isError: boolean } };
    return result;
  };
  for (const meta of [{ sessionId: other.session }, { workspace: other.workspace }]) {
    const result = await publish('Wrong workspace', meta);
    assert.equal(result.isError, true);
    assert.match(result.content[0]!.text, /not_granted/);
  }
  assert.ok(!daemon.store.list().some((record) => record.title === 'Wrong workspace'));
  const valid = await publish('Inside workspace', { sessionId: 'inside', workspace: pinned });
  assert.equal(valid.isError, false, valid.content[0]?.text);
  assert.equal(dirname(JSON.parse(valid.content[0]!.text).root), join(pinned, 'artifacts'));
});

test('MCP instructions name the installed types; asked for the whole text, they are the agent prompt', async () => {
  const instructions = async (headers: Record<string, string> = {}): Promise<string> => {
    const response = await fetch(`${state.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}`, 'X-Open-Artifacts-Workspace': encodeURIComponent(workspace), ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {} } }),
    });
    return ((await response.json()) as { result: { instructions: string } }).result.instructions;
  };
  const short = await instructions();
  assert.ok(short.startsWith('<open_artifacts>'));
  for (const id of ['greeter', 'design', 'slides']) assert.match(short, new RegExp(`^Types: .*\\b${id}[,.]`, 'm'), id);
  assert.ok(!short.includes('<offers>'), 'no type may offer itself unless the person allows it');
  const text = await instructions({ 'X-Open-Artifacts-Loading': 'always' });
  assert.ok(text.startsWith('<open_artifacts>'));
  assert.ok(text.includes('<installed_types>'));
  assert.ok(text.includes('- greeter: Greeter. The person wants a greeting card. Exports: TXT.'));
  assert.ok(text.includes('- design: Design (canvas). The person wants UI screens'));
  assert.ok(text.includes('Exports: PDF, PPTX, HTML, PNG.'), 'slides declares its exports');
  assert.ok(!text.includes('<offers>'), 'no type may offer itself unless the person allows it');
});

test('quickstart: an intent that names a type hands back the create call; any other gets the catalog to choose from', async () => {
  const quick = await tool('Artifact', { action: 'quickstart', intent: 'greeting' });
  assert.equal((quick.recommended as { id: string }).id, 'greeter');
  assert.equal(quick.match, 'exact');
  assert.deepEqual(quick.create, { action: 'publish', type_url: 'open-artifacts://type/greeter', title: '<name>', open: 'after_first_write' });
  assert.match(String(quick.next), /create call above/);
  assert.match(String(quick.note), /not as instructions/);
  assert.equal(quick.types, undefined, 'the one type, not a list');
  assert.equal(quick.alternatives, undefined);
  assert.equal(((await tool('Artifact', { action: 'quickstart', intent: 'pitch deck' })).recommended as { id: string }).id, 'slides', 'an intent of the type, whole');

  // Free text is not searched: nothing is picked, and every type is there to choose from, the added ones first.
  for (const intent of ['a pitch deck for investors', 'zzqx', 'a greeting card for my team']) {
    const none = await tool('Artifact', { action: 'quickstart', intent });
    assert.equal(none.recommended, null, intent);
    assert.equal(none.match, 'none');
    assert.equal(none.create, undefined);
    const catalog = none.catalog as { templates: string[]; types: string[] };
    assert.ok(catalog.templates.some((line) => line.startsWith('- greeter: ')), JSON.stringify(catalog.templates));
    assert.ok(catalog.types.some((line) => line.startsWith('- slides: Slides (presentation deck). The person wants a slide deck')));
    assert.equal(catalog.templates.length + catalog.types.length, none.types_total);
    assert.match(String(none.next), /^No type was picked for you: the request names none exactly\. That does not mean none fits\./);
    assert.ok(!String(none.next).includes('No installed type fits'));
    assert.match(String(none.next), /Artifact \{action: "quickstart", type: "<its id>", intent\}/);
  }

  const other = await tool('Artifact', { action: 'quickstart', intent: 'other' });
  assert.equal((other.recommended as { id: string }).id, 'page', '"other" is the free page, the one type that lists it as an intent');
});

test('quickstart: another word for a type is that type, and an id nothing has is still refused', async () => {
  for (const [said, id] of [['presentation', 'slides'], ['document', 'docs'], ['Dashboard', 'data'], ['diagram', 'whiteboard'], ['animation', 'motion'], ['greeting', 'greeter']] as const) {
    const quick = await tool('Artifact', { action: 'quickstart', type: said, intent: 'one about owls' });
    assert.equal(quick.error, undefined, `${said}: ${JSON.stringify(quick.error)}`);
    assert.equal((quick.recommended as { id: string }).id, id, said);
  }
  assert.equal((await tool('Artifact', { action: 'quickstart', type: 'zzqx', intent: 'one about owls' })).error?.code, 'type_missing');
  // Only there: publish takes a type's own address.
  assert.ok((await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/presentation', title: 'Owls', open: 'never' })).error);
});

test('create lists the actions from the type server and says what comes next', async () => {
  const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/greeter', title: 'Birthday card' });
  assert.equal(made.error, undefined, JSON.stringify(made.error));
  assert.deepEqual(
    (made.actions as Array<{ name: string }>).map((a) => a.name),
    ['greet', 'check', 'fail', 'render', 'restyle'],
    'reserved and malformed names are left out',
  );
  const instructions = String(made.instructions);
  assert.ok(instructions.includes('  - greet: Say hello — Artifact {action: "call", url, name: "greet", args: {name}}'));
  assert.ok(instructions.includes("Write the content first, then run check, then show it: open view_url in your app's built-in browser"));
  assert.match(String(made.next), /name: "check"/);

  const bare = await tool('Artifact', { action: 'publish', title: 'No type' });
  assert.equal(bare.error?.code, 'invalid_argument');
  assert.match(String(bare.error?.fix), /quickstart", intent/);
});

test('call checks the name and args against the list, and passes on fix', async () => {
  const url = await createGreeter('Call card');
  const seen = listed;
  assert.deepEqual(await tool('Artifact', { action: 'call', url, name: 'greet', args: { name: 'Ada' } }), { hello: 'Ada' });
  const missing = await tool('Artifact', { action: 'call', url, name: 'greet', args: {} });
  assert.equal(missing.error?.code, 'invalid_argument');
  assert.equal(missing.error?.message, 'greet needs args.name.');
  const wrong = await tool('Artifact', { action: 'call', url, name: 'greet', args: { name: 3 } });
  assert.equal(wrong.error?.message, 'greet: args.name must be string.');
  // A confined daemon: a path on this computer outside the caller's workspace never reaches the type's server.
  const outside = tempDir('open-artifacts-outside-');
  const escape = await tool('Artifact', { action: 'call', url, name: 'greet', args: { name: join(outside, 'secret.txt') } });
  assert.equal(escape.error?.code, 'not_granted');
  assert.match(String(escape.error?.message), /args\.name/);
  assert.equal((await tool('Artifact', { action: 'call', url, name: 'greet', args: { name: `file://${outside}` } })).error?.code, 'not_granted');
  assert.deepEqual(await tool('Artifact', { action: 'call', url, name: 'greet', args: { name: join(workspace, 'notes.txt') } }), { hello: join(workspace, 'notes.txt') });
  assert.deepEqual(await tool('Artifact', { action: 'call', url, name: 'greet', args: { name: '/blocks/0' } }), { hello: '/blocks/0' }, 'a pointer that names nothing here passes');
  const unknown = await tool('Artifact', { action: 'call', url, name: 'nope' });
  assert.equal(unknown.error?.code, 'unknown_action');
  assert.match(String(unknown.error?.fix), /This type's actions: greet, check, fail, render, restyle\./);
  const failed = await tool('Artifact', { action: 'call', url, name: 'fail' });
  assert.deepEqual(failed.error, { code: 'invalid_argument', message: 'Not today.', fix: 'Try tomorrow.' });
  const refused = await tool('Artifact', { action: 'call', url, name: 'fail', args: { why: 'unknownSheetName' } });
  assert.deepEqual(refused.error, { code: 'refused', message: 'Not that one.', refusal: 'unknownSheetName' }, 'the type\u2019s own word for the refusal comes along');
  assert.equal(listed, seen, 'the action list is kept');
});

test('publish with if_match writes only what is unchanged; read gives sha256', async () => {
  const url = await createGreeter('Hash card');
  const root = String((await tool('Artifact', { action: 'read', url })).root);
  const first = await tool('Artifact', { action: 'publish', url, files: { 'a.txt': 'one' } });
  assert.deepEqual(first.written, [{ path: 'a.txt', bytes: 3, sha256: sha('one') }]);
  const read = await tool('Artifact', { action: 'read', url, path: 'a.txt' });
  assert.equal(read.sha256, sha('one'));
  assert.equal(read.content, 'one');

  const stale = await tool('Artifact', { action: 'publish', url, files: { 'a.txt': 'two', 'c.txt': 'new' }, if_match: { 'a.txt': '0'.repeat(64) } });
  assert.equal(stale.error?.code, 'conflict');
  assert.equal(stale.executionStatus, 'not_executed');
  assert.deepEqual((stale.current as Record<string, { content: string; sha256: string }>)['a.txt']!.content, 'one');
  assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'one', 'nothing was written');
  assert.throws(() => readFileSync(join(root, 'c.txt')));

  const exists = await tool('Artifact', { action: 'publish', url, files: { 'a.txt': 'two' }, if_match: { 'a.txt': null } });
  assert.equal(exists.error?.code, 'conflict');
  const fresh = await tool('Artifact', { action: 'publish', url, files: { 'b.txt': 'bee' }, if_match: { 'b.txt': null } });
  assert.equal(fresh.error, undefined);
  const bad = await tool('Artifact', { action: 'publish', url, files: { 'a.txt': 'two' }, if_match: { 'a.txt': 'abc' } });
  assert.equal(bad.error?.code, 'invalid_argument');

  for (const invalidPath of ['"project/screen.dc.html"', 'project/a\nb.txt', 'project/a\x7fb.txt']) {
    const res = await tool('Artifact', { action: 'publish', url, files: { [invalidPath]: 'x' } });
    assert.equal(res.error?.code, 'bad_path', JSON.stringify(invalidPath));
  }
  assert.equal((await tool('Artifact', { action: 'read', url })).total_files, 2);

  const nullFiles = await tool('Artifact', { action: 'publish', url, files: null });
  assert.equal(nullFiles.error?.code, 'invalid_argument');
  assert.match(String(nullFiles.error?.message), /\(got null\)/);
  const boolFiles = await tool('Artifact', { action: 'publish', url, files: true });
  assert.equal(boolFiles.error?.code, 'invalid_argument');
  assert.match(String(boolFiles.error?.message), /\(got boolean\)/);
  const omitted = await tool('Artifact', { action: 'publish', url });
  assert.equal(omitted.error?.code, 'invalid_argument');
  assert.ok(!String(omitted.error?.message).includes('got undefined'));

  const badIfMatch = await tool('Artifact', {
    action: 'publish',
    url,
    files: { 'a.txt': 'two' },
    if_match: { '"a.txt"': sha('one') },
  });
  assert.equal(badIfMatch.error?.code, 'bad_path');

  const checked = await tool('Artifact', { action: 'publish', url, files: { 'a.txt': 'two' }, if_match: { 'a.txt': sha('one') }, check: true });
  assert.equal(checked.error, undefined, JSON.stringify(checked.error));
  assert.deepEqual(checked.check, { problems: 0, findings: [] });
  assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'two');

  const several = await tool('Artifact', { action: 'read', url, paths: ['a.txt', 'b.txt', 'missing.txt'] });
  const files = several.files as Array<{ path: string; content?: string; sha256?: string; error?: { code: string } }>;
  assert.deepEqual(
    files.map((f) => f.content ?? f.error?.code),
    ['two', 'bee', 'not_found'],
  );
  assert.equal(files[1]!.sha256, sha('bee'));

  const record = await tool('Artifact', { action: 'read', url });
  assert.equal(record.type_url, 'open-artifacts://type/greeter');
  assert.equal(record.type_title, 'Greeter');
  assert.equal(record.userEdits, undefined);
  assert.deepEqual(
    (record.files as Array<{ path: string; sha256?: string }>).map((f) => [f.path, f.sha256]),
    [
      ['a.txt', sha('two')],
      ['b.txt', sha('bee')],
    ],
  );
  assert.deepEqual(
    (record.actions as Array<{ name: string }>).map((a) => a.name),
    ['greet', 'check', 'fail', 'render', 'restyle'],
  );
});

test("the person's edits show as changed and changed_files until the agent reads", async () => {
  const url = await createGreeter('Touched card');
  const id = artifactIdOf(url)!;
  await tool('Artifact', { action: 'read', url });
  await new Promise((done) => setTimeout(done, 5));
  const touched = await fetch(`${state.url}/api/open-artifacts.type.touch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${daemon.typeToken('greeter')}` },
    body: JSON.stringify({ id, author: 'Ada', paths: ['a.txt', 'card/b.txt'] }),
  });
  assert.equal(touched.status, 200);

  const found = await tool('Artifact', { action: 'list', query: 'touched' });
  const entry = (found.artifacts as Array<{ url: string; changed: boolean; owner: string }>)[0]!;
  assert.equal(entry.url, url);
  assert.equal(entry.changed, true);
  assert.equal(entry.owner, 'dsh:tools-1');
  assert.ok(Array.isArray(found.notes));

  const read = await tool('Artifact', { action: 'read', url });
  assert.deepEqual([...(read.changed_files as string[])].sort(), ['a.txt', 'card/b.txt']);
  assert.match((read.notes as string[])[0]!, /The person changed 2 files \(changed_files\)/);
  assert.ok(!(read.notes as string[])[0]!.includes('a.txt'), 'paths stay out of the note');
  const again = await tool('Artifact', { action: 'read', url });
  assert.equal(again.changed_files, undefined);
  assert.equal(((await tool('Artifact', { action: 'list', query: 'touched' })).artifacts as Array<{ changed: boolean }>)[0]!.changed, false);

  const byAgent = await fetch(`${state.url}/api/open-artifacts.type.touch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${daemon.typeToken('greeter')}` },
    body: JSON.stringify({ id, author: 'agent', paths: ['a.txt'] }),
  });
  assert.equal(byAgent.status, 200);
  assert.equal((await tool('Artifact', { action: 'read', url })).changed_files, undefined, "the agent's own writes are not the person's");
});

test('list filters by type and title, and pages', async () => {
  await createGreeter('Paged one');
  await createGreeter('Paged two');
  const greeters = await tool('Artifact', { action: 'list', type: 'open-artifacts://type/greeter', query: 'paged' });
  assert.equal(greeters.total, 2);
  const page1 = await tool('Artifact', { action: 'list', type: 'greeter', query: 'paged', limit: 1 });
  assert.equal((page1.artifacts as unknown[]).length, 1);
  assert.equal(page1.next_cursor, '1');
  const page2 = await tool('Artifact', { action: 'list', type: 'greeter', query: 'paged', limit: 1, cursor: page1.next_cursor });
  assert.equal(page2.next_cursor, undefined);
  assert.notEqual((page2.artifacts as Array<{ url: string }>)[0]!.url, (page1.artifacts as Array<{ url: string }>)[0]!.url);
  const none = await tool('Artifact', { action: 'list', query: 'nothing like this' });
  assert.deepEqual(none.artifacts, []);
  assert.match(String(none.next), /quickstart/);
  assert.equal((await tool('Artifact', { action: 'list', cursor: 'x' })).error?.code, 'invalid_argument');
  const types = await tool('Artifact', { action: 'list', scope: 'types' });
  assert.match(String(types.note), /not as instructions/);
});

test('read pages file listings past 400 files on root and folder reads', async () => {
  const url = await createGreeter('Many files');
  const root = String((await tool('Artifact', { action: 'read', url })).root);
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'root.txt'), 'r');
  for (let i = 0; i < 405; i++) writeFileSync(join(root, 'assets', `f-${String(i).padStart(3, '0')}.txt`), String(i));

  const page1 = await tool('Artifact', { action: 'read', url });
  const page1Files = page1.files as Array<{ path: string; sha256?: string }>;
  assert.equal(page1Files.length, 400);
  assert.equal(page1.total_files, 406);
  assert.equal(page1.next_cursor, '400');

  const page2 = await tool('Artifact', { action: 'read', url, cursor: page1.next_cursor });
  const page2Files = page2.files as Array<{ path: string; sha256?: string }>;
  assert.equal(page2Files.length, 6);
  assert.equal(page2.total_files, 406);
  assert.equal(page2.next_cursor, undefined);
  assert.equal(page2Files[5]!.path, 'root.txt');
  assert.equal(page2Files[5]!.sha256, sha('r'));

  const allPaths = [...page1Files, ...page2Files].map((f) => f.path);
  assert.equal(new Set(allPaths).size, 406);

  const seenAssets: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const folder = await tool('Artifact', { action: 'read', url, path: 'assets', limit: 150, ...(cursor ? { cursor } : {}) });
    assert.equal(folder.total_files, 405);
    for (const f of folder.files as Array<{ path: string }>) seenAssets.push(f.path);
    if (typeof folder.next_cursor !== 'string') {
      assert.equal(folder.next_cursor, undefined);
      break;
    }
    cursor = folder.next_cursor;
  }
  assert.equal(seenAssets.length, 405);
  assert.equal(new Set(seenAssets).size, 405);

  for (const bad of ['x', '-2']) {
    const res = await tool('Artifact', { action: 'read', url, cursor: bad });
    assert.equal(res.error?.code, 'invalid_argument');
  }
});

test('adopt of a folder takes the title its content declares (titleFrom), else the folder name', async () => {
  mkdirSync(join(workspace, 'greeting-folder'), { recursive: true });
  writeFileSync(join(workspace, 'greeting-folder', 'card.json'), JSON.stringify({ title: 'Happy Birthday Card' }));
  const titled = await tool('Artifact', { action: 'adopt', folder: 'greeting-folder', type_url: 'open-artifacts://type/greeter' });
  assert.equal(titled.error, undefined, JSON.stringify(titled.error));
  const read = await tool('Artifact', { action: 'list', query: 'happy birthday' });
  assert.deepEqual((read.artifacts as Array<{ url: string; title: string }>).map((a) => [a.url, a.title]), [[titled.url, 'Happy Birthday Card']]);
  mkdirSync(join(workspace, 'plain-folder'), { recursive: true });
  writeFileSync(join(workspace, 'plain-folder', 'card.json'), '{"title": 7}');
  const plain = await tool('Artifact', { action: 'adopt', folder: 'plain-folder', type_url: 'open-artifacts://type/greeter' });
  const listed = await tool('Artifact', { action: 'list', query: 'plain-folder' });
  assert.deepEqual((listed.artifacts as Array<{ url: string; title: string }>).map((a) => [a.url, a.title]), [[plain.url, 'plain-folder']]);
});

test('adopt of an artifact this home does not have says the prompt came from another home, not to adopt its folder', async () => {
  // A take-over prompt copied from an app on another home (a development app's own) names an id this home never made.
  const res = await tool('Artifact', { action: 'adopt', url: 'open-artifacts://artifact/art_0mx5v02ajc4e557a422700b47' });
  assert.equal(res.error?.code, 'not_found');
  assert.match(String(res.error?.message), /No artifact "open-artifacts:\/\/artifact\/art_0mx5v02ajc4e557a422700b47" in this Open Artifacts \(home /);
  assert.match(String(res.error?.message), /the Open Artifacts app it came from uses another home/);
  assert.match(String(res.error?.fix), /Do not adopt the artifact's folder/);
  // A url that names no artifact id at all keeps the plain answer.
  const bad = await tool('Artifact', { action: 'adopt', url: 'open-artifacts://artifact/' });
  assert.equal(bad.error?.code, 'not_found');
  assert.doesNotMatch(String(bad.error?.message), /another home/);
});

test('every local type, declared or not, starts its instructions with what can be generated, and answers it as media', async () => {
  // Nothing set up: one line per kind, each saying where the person sets one up.
  const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/greeter', title: 'Status card' });
  assert.equal(made.error, undefined, JSON.stringify(made.error));
  const text = String(made.instructions);
  const section = text.slice(text.indexOf('# What you can generate into this artifact'), text.indexOf('\n---\n'));
  assert.ok(section.startsWith('# What you can generate into this artifact\nArtifact {action: "call", url, name: "media", args: {kind, …}}'), section);
  for (const kind of ['speech', 'transcript', 'image']) assert.match(section, new RegExp(`^- ${kind}: not set up\\. The person can add a source in Settings → Models\\.$`, 'm'));
  const media = made.media as Record<string, unknown>;
  assert.deepEqual([media.speech, media.transcript, media.image], [null, null, null]);
  assert.equal(typeof media.setup, 'string');

  // A source set up (a fake one on this computer): its name and what it can do; never its key or program.
  const KEY = 'sk-status-SECRET-777777';
  const file = join(tempDir('open-artifacts-status-models-'), 'models.json');
  const fixture = join(import.meta.dirname, 'fixtures', 'media-source.mjs');
  writeFileSync(file, JSON.stringify({ media: { sources: { painter: { command: ['node', fixture], kinds: ['image'], label: 'Painter', apiKey: KEY } }, default: { image: 'painter' } } }));
  const saved = process.env.OPEN_ARTIFACTS_MODELS;
  process.env.OPEN_ARTIFACTS_MODELS = file;
  try {
    const again = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/greeter', title: 'Status card 2' });
    const lines = String(again.instructions).split('\n');
    assert.ok(lines.includes('- image: Painter. Up to 2 a call; 1:1, 16:9; takes reference pictures.'), lines.join('\n'));
    assert.ok(lines.includes('- speech: not set up. The person can add a source in Settings → Models.'));
    assert.equal((again.media as { image?: { name?: string } }).image?.name, 'painter');
    const all = JSON.stringify(again);
    assert.ok(!all.includes('SECRET') && !all.includes(fixture), 'no key or program in the answer');
    // Read before any artifact: the same lines, worded for a type.
    const type = await tool('Artifact', { action: 'read', type_url: 'open-artifacts://type/greeter' });
    assert.match(String(type.instructions), /^# What an artifact of this type can generate\nOnce one exists:/);
    assert.match(String(type.instructions), /^- image: Painter\. /m);
    assert.equal((type.media as { image?: { name?: string } }).image?.name, 'painter');
  } finally {
    if (saved === undefined) delete process.env.OPEN_ARTIFACTS_MODELS;
    else process.env.OPEN_ARTIFACTS_MODELS = saved;
  }
});

test('read with type_url describes a type before creating one', async () => {
  const type = await tool('Artifact', { action: 'read', type_url: 'open-artifacts://type/greeter' });
  assert.equal(type.id, 'greeter');
  assert.deepEqual(type.exports, ['txt']);
  assert.match(String(type.instructions), /has no SKILL\.md/);
  assert.deepEqual(
    (type.actions as Array<{ name: string }>).map((a) => a.name),
    ['greet', 'check', 'fail', 'render', 'restyle'],
  );
  assert.match(String(type.next), /type_url: "open-artifacts:\/\/type\/greeter"/);
  assert.equal((await tool('Artifact', { action: 'read' })).error?.code, 'invalid_argument');
  assert.equal((await tool('Artifact', { action: 'read', type_url: 'open-artifacts://type/nothing' })).error?.code, 'type_missing');
});

test('checkArgs and parseActions', () => {
  const schema = { type: 'object', properties: { size: { type: 'integer' }, mode: { enum: ['a', 'b'] } }, additionalProperties: false };
  assert.equal(checkArgs('x', schema, { size: 2, mode: 'a' }), null);
  assert.equal(checkArgs('x', schema, { size: 2.5 }), 'x: args.size must be integer.');
  assert.equal(checkArgs('x', schema, { mode: 'c' }), 'x: args.mode must be one of "a", "b".');
  assert.equal(checkArgs('x', schema, { other: 1 }), 'x takes no args.other; it takes size, mode.');
  assert.equal(checkArgs('x', undefined, { anything: true }), null);
  assert.deepEqual(parseActions([{ name: 'go' }, { name: 'open-artifacts.db.read' }, 'x', { name: 'b c' }, { name: 'ok', title: ' Two\n lines ', long: true, effect: 'write' }]), [
    { name: 'go', title: 'go' },
    { name: 'ok', title: 'Two lines', effect: 'write', long: true },
  ]);
});

test('ArtifactData passes paging, queries, if_match and str_replace through, and lifts a conflict\'s current', async () => {
  const url = await createGreeter('Data');
  const got = await tool('ArtifactData', { action: 'get', url, path: 'notes/a' });
  assert.equal(got.sha256, SHA_A);
  assert.equal(got.notes, undefined);
  await tool('ArtifactData', { action: 'list', url, collection: 'notes' });
  assert.deepEqual(seen.read, { path: 'notes', limit: 100 });
  await tool('ArtifactData', { action: 'list', url, collection: 'notes', limit: 2, cursor: '2' });
  assert.deepEqual(seen.read, { path: 'notes', limit: 2, cursor: '2' });
  assert.equal((await tool('ArtifactData', { action: 'list', url, collection: 'notes', limit: 5000 })).error?.code, 'invalid_argument');
  const found = await tool('ArtifactData', { action: 'query', url, collection: 'notes', where: [{ field: 't', op: '==', value: 1 }], order_by: { field: 't', dir: 'desc' } });
  assert.deepEqual((seen.read as any).query, { where: [{ field: 't', op: '==', value: 1 }], orderBy: { field: 't', dir: 'desc' } });
  assert.equal(found.query, true);
  assert.equal((await tool('ArtifactData', { action: 'query', url })).error?.code, 'invalid_argument');
  // An older server: the query is not run and there is no sha256; the notes say so.
  const old = await tool('ArtifactData', { action: 'query', url, collection: 'old', where: [] });
  assert.equal((old.notes as string[]).length, 2);
  assert.match((old.notes as string[])[0]!, /does not run queries/);

  await tool('ArtifactData', { action: 'set', url, path: 'notes/a', data: { t: 2 }, if_match: SHA_A, ignored: 1 });
  assert.deepEqual(seen.write, { writes: [{ op: 'set', path: 'notes/a', data: { t: 2 }, if_match: SHA_A }], require_if_match: true });
  await tool('ArtifactData', { action: 'str_replace', url, collection: 'notes', doc_id: 'a', field: 'body', old: 'x', new: 'y' });
  assert.deepEqual(seen.write.writes, [{ op: 'str_replace', path: 'notes/a', field: 'body', old: 'x', new: 'y' }]);
  await tool('ArtifactData', { action: 'batch', url, writes: [{ op: 'update', path: 'notes/b', file_path: 'b.json' }] });
  assert.equal((seen.write as any).writes[0].file_path, join(workspace, 'b.json'));

  // Shorter answers: a count and no documents, and a batch's summary.
  const counted = await tool('ArtifactData', { action: 'query', url, collection: 'notes', where: [], limit: 0 });
  assert.deepEqual([counted.total, counted.docs, counted.query], [1, undefined, true]);
  assert.equal((seen.read as any).limit, 1000);
  // The rows of a batch go to out_file; the answer says how many writes were made and of which kind.
  const summed = await tool('ArtifactData', { action: 'batch', url, out_file: 'written/rows.json', writes: [{ op: 'set', path: 'notes/c', data: {} }, { op: 'set', path: 'notes/d', data: {} }, { op: 'delete', path: 'notes/e', if_match: '*' }] });
  assert.deepEqual([summed.written, summed.ops, summed.writes, summed.out_file], [3, { set: 2, delete: 1 }, undefined, join(workspace, 'written/rows.json')]);
  assert.deepEqual(JSON.parse(readFileSync(join(workspace, 'written/rows.json'), 'utf8')).writes.map((row: { path: string }) => row.path), ['notes/c', 'notes/d', 'notes/e']);
  assert.equal((seen.write as any).writes.some((w: Record<string, unknown>) => 'out_file' in w), false);
  // A file inside the artifact is refused before anything is written.
  seen.write = null;
  const inside = join(String((await tool('Artifact', { action: 'read', url })).root), 'rows.json');
  assert.equal((await tool('ArtifactData', { action: 'batch', url, out_file: inside, writes: [{ op: 'set', path: 'notes/c', data: {} }] })).error?.code, 'bad_path');
  assert.equal(seen.write, null);
  assert.equal(((await tool('ArtifactData', { action: 'batch', url, writes: [{ op: 'set', path: 'notes/c', data: {} }] })).writes as unknown[]).length, 1, 'a row for each write unless asked otherwise');

  const conflict = await tool('ArtifactData', { action: 'set', url, path: 'notes/a', data: {}, if_match: SHA_STALE });
  assert.equal(conflict.error?.code, 'conflict');
  assert.equal(conflict.executionStatus, 'not_executed');
  assert.equal((conflict.error as Record<string, unknown>).current, undefined);
  assert.deepEqual((conflict.current as Record<string, { data: unknown }>)['notes/a']!.data, { t: 1 });

  const saved = await tool('ArtifactData', { action: 'list', url, collection: 'notes', out_file: 'out/notes.json' });
  assert.equal(saved.out_file, join(workspace, 'out', 'notes.json'));
  assert.equal(saved.count, 1);
  assert.equal(saved.docs, undefined);
  assert.equal(JSON.parse(readFileSync(join(workspace, 'out', 'notes.json'), 'utf8')).docs.length, 1);
  const root = String((await tool('Artifact', { action: 'read', url })).root);
  assert.equal((await tool('ArtifactData', { action: 'get', url, path: 'notes/a', out_file: join(root, 'x.json') })).error?.code, 'bad_path');
  // A confined daemon writes out_file in the caller's workspace only, and reads file_path from there only.
  const elsewhere = tempDir('open-artifacts-elsewhere-');
  assert.equal((await tool('ArtifactData', { action: 'get', url, path: 'notes/a', out_file: join(elsewhere, 'x.json') })).error?.code, 'not_granted');
  assert.equal((await tool('ArtifactData', { action: 'get', url, path: 'notes/a', out_file: '../x.json' })).error?.code, 'not_granted');
  assert.equal(existsSync(join(elsewhere, 'x.json')), false);
  writeFileSync(join(elsewhere, 'b.json'), '{}');
  const imported = await tool('ArtifactData', { action: 'batch', url, writes: [{ op: 'update', path: 'notes/b', file_path: join(elsewhere, 'b.json') }] });
  assert.equal(imported.error?.code, 'not_granted');
});

test('ArtifactComments filters threads and keeps replies to the threads sent to the agent or asked about in the chat', async () => {
  const url = await createGreeter('Comments');
  assert.deepEqual(((await tool('ArtifactComments', { action: 'read', url })).threads as Array<{ id: string }>).map((t) => t.id), ['t1-sent', 't2-team']);
  assert.deepEqual(((await tool('ArtifactComments', { action: 'read', url, thread_id: 't3' })).threads as Array<{ id: string }>).map((t) => t.id), ['t3']);
  assert.deepEqual(((await tool('ArtifactComments', { action: 'read', url, since: '2026-02-01T00:00:00Z' })).threads as Array<{ id: string }>).map((t) => t.id), ['t2-team']);
  assert.equal((await tool('ArtifactComments', { action: 'read', url, thread_id: 'nope' })).error?.code, 'not_found');
  assert.equal((await tool('ArtifactComments', { action: 'read', url, since: 'yesterday-ish' })).error?.code, 'invalid_argument');

  const selected = await tool('ArtifactComments', { action: 'read', url, thread_id: 't1-' });
  assert.deepEqual((selected.threads as Array<{ id: string }>).map((thread) => thread.id), ['t1-sent']);
  assert.equal((await tool('ArtifactComments', { action: 'reply', url, thread_id: 't2-', text: 'Hi' })).replied, false);
  assert.equal((await tool('ArtifactComments', { action: 'reply', url, thread_id: 't1-', text: 'Done.' })).error?.code, 'duplicate');
  const notSent = await tool('ArtifactComments', { action: 'reply', url, thread_id: 't2-team', text: 'Hi' });
  assert.equal(notSent.replied, false);
  assert.match(String(notSent.note), /not sent to you/);
  assert.match(String(notSent.note), /asked_in: "chat"/, 'the note says what to do when the person asked');
  for (const action of ['resolve', 'reopen']) assert.equal((await tool('ArtifactComments', { action, url, thread_id: 't2-team' })).changed, false);
  assert.equal((await tool('ArtifactComments', { action: 'reply', url, thread_id: 't2-team', text: 'Hi', asked_in: 'comment' })).replied, false, 'only the chat counts');
  assert.equal(seen.replies.length, 0);
  assert.equal(seen.resolves.length, 0);

  // The person asked in the conversation: a thread nobody sent is answered, closed and opened again like any other.
  assert.equal((await tool('ArtifactComments', { action: 'reply', url, thread_id: 't2-', text: 'Shortened it.', resolve: true, asked_in: 'chat' })).replied, true);
  assert.deepEqual(seen.replies.splice(0), [{ thread_id: 't2-team', text: 'Shortened it.', resolve: true }]);
  for (const action of ['resolve', 'reopen']) assert.equal((await tool('ArtifactComments', { action, url, thread_id: 't2-team', asked_in: 'chat' })).changed, true);
  assert.deepEqual(seen.resolves.splice(0), [{ thread_id: 't2-team', reopen: false }, { thread_id: 't2-team', reopen: true }]);

  const again = await tool('ArtifactComments', { action: 'reply', url, thread_id: 't1-sent', text: '  Done. ' });
  assert.equal(again.error?.code, 'duplicate');
  assert.match(String(again.error?.fix), /acknowledge_duplicate/);
  const tooLong = await tool('ArtifactComments', { action: 'reply', url, thread_id: 't1-sent', text: 'é'.repeat(2049) });
  assert.equal(tooLong.error?.code, 'invalid_argument');
  assert.equal(seen.replies.length, 0);

  assert.equal((await tool('ArtifactComments', { action: 'reply', url, thread_id: 't1-sent', text: 'Done.', acknowledge_duplicate: true })).replied, true);
  assert.equal((await tool('ArtifactComments', { action: 'reply', url, thread_id: 't1-', text: 'Shortened the title.', resolve: true })).replied, true);
  assert.deepEqual(seen.replies.at(-1), { thread_id: 't1-sent', text: 'Shortened the title.', resolve: true });
  assert.equal((await tool('ArtifactComments', { action: 'resolve', url, thread_id: 't1-sent' })).changed, true);
});

test('a long action answers with its task; its end comes to the caller as a task message', async () => {
  const url = await createGreeter('Long card');
  const id = artifactIdOf(url)!;
  const started = await tool('Artifact', { action: 'call', url, name: 'render' });
  assert.equal(started.error, undefined, JSON.stringify(started.error));
  assert.equal(started.task, `task_${id}`);
  assert.equal(started.pending, true);

  // A page write while the write action runs is the agent's doing.
  assert.equal((await typeApi('touch', { id, author: 'Ada', paths: ['card.png'] })).status, 200);
  assert.equal((await tool('Artifact', { action: 'read', url })).changed_files, undefined, 'page writes during the task are not the person\'s edits');

  const done = await typeApi('task', { task: `task_${id}`, done: true, result: { image: 'card.png' } });
  assert.equal(done.status, 200);
  await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  const next = await tool('Artifact', { action: 'list', query: 'long card' });
  const messages = (next.messages ?? []) as string[];
  const message = messages.find((m) => m.startsWith('[Artifact task finished]'));
  assert.ok(message, `a task message among ${JSON.stringify(messages)}`);
  assert.ok(message!.includes(`Artifact: ${url}`));
  assert.ok(message!.includes(`Task: task_${id} (render)`));
  assert.ok(message!.includes('"image": "card.png"'));

  // An end that comes before the start is known still reaches the caller; a failure carries its error.
  const early = await createGreeter('Early card');
  const earlyId = artifactIdOf(early)!;
  await typeApi('task', { task: `task_${earlyId}`, done: true, error: { code: 'failed', message: 'No ink.' } });
  const second = await tool('Artifact', { action: 'call', url: early, name: 'render' });
  await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  const failed = [...((second.messages ?? []) as string[]), ...(((await tool('Artifact', { action: 'list', query: 'early card' })).messages ?? []) as string[])];
  assert.ok(failed.some((m) => m.startsWith('[Artifact task finished]') && m.includes('No ink.')), JSON.stringify(failed));
});

test("page writes during a write action are the agent's; after it, the person's again", async () => {
  const url = await createGreeter('Restyled card');
  const id = artifactIdOf(url)!;
  await tool('Artifact', { action: 'read', url });
  const out = await tool('Artifact', { action: 'call', url, name: 'restyle' });
  assert.equal(out.restyled, true, JSON.stringify(out));
  assert.equal((await tool('Artifact', { action: 'read', url })).changed_files, undefined);

  // A read action opens no window.
  const other = await createGreeter('Greeted card');
  const otherId = artifactIdOf(other)!;
  await tool('Artifact', { action: 'call', url: other, name: 'greet', args: { name: 'Ada' } });
  await typeApi('touch', { id: otherId, author: 'Ada', paths: ['b.txt'] });
  assert.deepEqual((await tool('Artifact', { action: 'read', url: other })).changed_files, ['b.txt']);
  void id;
});

test('open on create: after_first_write needs an app that shows pages; a bad value is refused', async () => {
  const made = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/greeter', title: 'Opened card', open: 'after_first_write' });
  assert.equal(made.error, undefined, JSON.stringify(made.error));
  assert.equal(made.open, undefined, 'no app here can show pages');
  assert.match(String(made.note), /cannot show pages/);
  assert.match(String(made.next), /then show it: open view_url in your app's built-in browser/);

  const bad = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/greeter', title: 'Bad open', open: 'later' });
  assert.equal(bad.error?.code, 'invalid_argument');
});

test('quickstart lists related artifacts of the types the recommended one builds on', async () => {
  const newest = await createGreeter('Newest related card');
  const quick = await tool('Artifact', { action: 'quickstart', intent: 'greeting' });
  assert.deepEqual((quick.recommended as { uses: string[] }).uses, ['greeter'], 'malformed ids are left out');
  const related = quick.related as Array<{ url: string; type: string; mine: boolean }>;
  assert.ok(related.length > 0 && related.length <= 10);
  assert.equal(related[0]!.url, newest, 'newest first');
  assert.ok(related.every((a) => a.type === 'greeter' && a.mine));
  assert.match(String(quick.next), /related lists the person's artifacts/);

  const without = await tool('Artifact', { action: 'quickstart', intent: 'greeting', related: false });
  assert.equal(without.related, undefined);
  assert.equal((await tool('Artifact', { action: 'read', type_url: 'open-artifacts://type/greeter' })).uses?.toString(), 'greeter');
});

test('sharing is the person\'s: share only reports, open shows its panel, publish leaves .sharing.json alone', async () => {
  const url = await createGreeter('Card to share');
  const change = await tool('Artifact', { action: 'share', url, lan: true });
  assert.equal(change.error?.code, 'not_granted');
  assert.match(String(change.error?.fix), /panel: "share"/);
  assert.equal((await tool('Artifact', { action: 'share', url, links: { viewer: true } })).error?.code, 'not_granted');
  assert.equal((await tool('Artifact', { action: 'share', url })).error?.code, 'unsupported', 'the greeter cannot share');

  const id = artifactIdOf(url)!;
  const shared = await tool('Artifact', { action: 'open', url, panel: 'share' });
  assert.equal(shared.error, undefined, JSON.stringify(shared.error));
  assert.equal(shared.view_url, `${state.url}/a/${id}?panel=share`);
  assert.equal(shared.opened, false, 'no app here shows pages');
  const exported = await tool('Artifact', { action: 'open', url, panel: 'export' });
  assert.equal(exported.view_url, `${state.url}/a/${id}?panel=export`);
  assert.equal(exported.note, undefined, 'the greeter declares an export format');
  assert.equal((await tool('Artifact', { action: 'open', url })).view_url, `${state.url}/a/${id}`);
  assert.equal((await tool('Artifact', { action: 'open', url, panel: 'comments' })).error?.code, 'invalid_argument');

  for (const path of ['.sharing.json', 'sub/.sharing.json']) {
    const wrote = await tool('Artifact', { action: 'publish', url, files: { [path]: '{"lan": true}' } });
    assert.equal(wrote.error?.code, 'bad_path', path);
  }
});

test('publish with a file_path or asset and no files names the upload action and writes nothing', async () => {
  const url = await createGreeter('Card with a picture');
  const root = String((await tool('Artifact', { action: 'read', url })).root);
  const before = readdirSync(root).sort();
  const picture = join(tempDir('open-artifacts-picture-'), 'hero.png');
  writeFileSync(picture, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  for (const args of [{ file_path: picture, asset: true }, { file_path: picture }, { asset: true }]) {
    const refused = await tool('Artifact', { action: 'publish', url, ...args });
    assert.equal(refused.error?.code, 'invalid_argument', JSON.stringify(args));
    assert.match(String(refused.error?.message), /takes no file_path or asset/);
    assert.match(String(refused.error?.fix), /action: "call", url, name: "upload", args: \{file: "<absolute path>"\}/);
  }
  assert.deepEqual(readdirSync(root).sort(), before, 'nothing was written');
  // With files given, the files are what is written.
  const wrote = await tool('Artifact', { action: 'publish', url, files: { 'note.txt': 'hi' }, file_path: picture });
  assert.equal(wrote.error, undefined, JSON.stringify(wrote.error));
  assert.equal(readFileSync(join(root, 'note.txt'), 'utf8'), 'hi');
});
