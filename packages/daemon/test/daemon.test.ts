import { TEST_HOME, tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import {
  HARNESS_PATH,
  HARNESS_SUBPROTOCOL,
  LIBRARY_ROUTES,
  MAX_ASK_BYTES,
  MAX_HOST_TEXT,
  artifactIdOf,
  type DaemonState,
  type ShellBoot,
  type ToolCallResult,
  type WakeDeliverParams,
  TAKE_OVER_OTHER_HOME,
} from '@openartifactsai/protocol';
import { WorkspaceDirectory } from '@openartifactsai/protocol/workspace-files';
import { History } from '../../type-server/src/history.ts';
import { HarnessClient, api, readDaemon } from '../src/client.ts';
import { BOOT_PLACEHOLDER, LIBRARY_PATH, startDaemon, type Daemon } from '../src/daemon.ts';
import { harnessProfile } from '../src/harness.ts';
import { handleMcp } from '../src/mcp.ts';
import { networkPermission } from '../src/mcp-app.ts';
import { files } from '../src/paths.ts';
import { sessionKeyOf } from '../src/store.ts';

let daemon: Daemon;
const nudges = new Map<string, string | null>();
let state: DaemonState;
const shellDir = tempDir('open-artifacts-shell-');
const workspace = tempDir('open-artifacts-ws-');

before(async () => {
  writeFileSync(join(shellDir, 'index.html'), `<!doctype html><title>shell</title><script>window.__OPEN_ARTIFACTS_BOOT__ = ${BOOT_PLACEHOLDER};</script>`);
  daemon = await startDaemon({
    port: 0, quiet: true, shellDir, homeDir: join(shellDir, 'no-home'),
    nudge: (ref, payload) => { if (payload.artifactId) nudges.set(payload.artifactId, sessionKeyOf(ref)); },
  });
  state = (await readDaemon())!;
});

after(() => daemon.close());

/** POST /mcp with the daemon token. */
async function mcp(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${state.url}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}`, ...headers },
    body: JSON.stringify(body),
  });
}

/** Creates a `design` artifact through the tools as `harness`/`session`. */
async function createDesign(title: string, session: string, harness = 'dsh', into = workspace): Promise<string> {
  const made = await api<ToolCallResult>(state, 'tools.call', {
    name: 'Artifact',
    arguments: { action: 'publish', type_url: 'open-artifacts://type/design', title },
    caller: { harness, session, workspace: into },
  });
  assert.equal(made.error, undefined, JSON.stringify(made.error));
  return artifactIdOf(String(made.url))!;
}

test('daemon.json and health', async () => {
  const written = JSON.parse(readFileSync(files.daemon(), 'utf8')) as DaemonState;
  assert.equal(written.port, daemon.port);
  assert.ok(files.daemon().startsWith(TEST_HOME));
  const health = await (await fetch(`${state.url}/__open-artifacts/health`)).json();
  // nodeChildren: how type servers run; plain Node runs child processes. `openArtifact` is the marker from before the
  // rename, for adapters of that time.
  assert.deepEqual(health, { openArtifacts: 1, version: written.version, pid: written.pid, nodeChildren: { mode: 'process', reason: 'node', detail: 'plain Node.js runs child processes' }, openArtifact: 1 });
});

test('MCP: tools/list needs the token and lists the tools', async () => {
  const refused = await fetch(`${state.url}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
  assert.equal(refused.status, 401);
  const response = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { result: { tools: Array<{ name: string }> } };
  const names = body.result.tools.map((t) => t.name);
  for (const name of ['Artifact', 'ArtifactData', 'ArtifactComments']) assert.ok(names.includes(name), name);
  assert.ok(!names.includes('ShowArtifact'), 'ShowArtifact is only for clients that show MCP Apps');
});

/**
 * What Codex (0.147 and later) keeps of an MCP tool of a plugin: it adds a sentence that names the plugin to the
 * description and cuts the result at 1,000 bytes; it drops the text of every argument when the schema, with an empty
 * `properties` written into every object that has none, is over 5,000 bytes, and the arguments themselves when the whole
 * declaration is over 8,000.
 */
test('MCP: every app gets the short tools, which fit what Codex gives its model; the whole ones when asked', async () => {
  type Listed = { name: string; description: string; inputSchema: { properties: Record<string, { description?: string }> } };
  const list = async (harness: string, headers: Record<string, string> = {}): Promise<Listed[]> => {
    const response = await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'X-Open-Artifacts-Harness': harness, ...headers });
    return ((await response.json()) as { result: { tools: Listed[] } }).result.tools;
  };
  const bytes = (value: unknown): number => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value));
  const tools = await list('codex');
  assert.deepEqual(tools.map((tool) => tool.name), ['Artifact', 'ArtifactData', 'ArtifactComments']);
  for (const { name, description, inputSchema } of tools) {
    const said = `${description} This tool is part of plugin \`Open Artifacts\`.`;
    assert.ok(bytes(said) <= 1_000, `${name}: the description is ${bytes(said)} bytes, Codex keeps 1000`);
    assert.ok(bytes(inputSchema) + bytes('"properties":{},') * (JSON.stringify(inputSchema).split('"additionalProperties"').length - 1) <= 5_000, `${name}: the arguments are ${bytes(inputSchema)} bytes, over 5000 Codex drops their texts`);
    assert.ok(bytes({ type: 'function', name, description: said, strict: false, parameters: inputSchema }) <= 8_000, `${name}: over 8000 bytes Codex drops the arguments`);
  }
  for (const harness of ['claude-code', 'cursor', 'some-other-app']) assert.deepEqual(await list(harness), tools, harness);
  // `OPEN_ARTIFACTS_LOADING=always`, which the app's bridge passes on. The same arguments; Codex would cut the texts.
  const always = { 'X-Open-Artifacts-Loading': 'always' };
  const whole = await list('claude-code', always);
  assert.deepEqual(await list('codex', always), tools);
  assert.deepEqual(await list('claude-code', { 'X-Open-Artifacts-Loading': 'on-demand' }), tools);
  for (const [i, tool] of tools.entries()) {
    assert.deepEqual(Object.keys(tool.inputSchema.properties), Object.keys(whole[i]!.inputSchema.properties), tool.name);
  }
  assert.ok(bytes(whole[0]!.description) > 3_000);
});

test('MCP: an app that sends its model every tool whole gets the lean ones, and the whole ones when asked', async () => {
  const ask = async (method: string, params: Record<string, unknown>, headers: Record<string, string> = {}) =>
    ((await (await mcp({ jsonrpc: '2.0', id: 1, method, params }, { 'X-Open-Artifacts-Harness': 'copilot', ...headers })).json()) as { result: { tools: Array<Record<string, unknown>>; instructions: string } }).result;
  const { tools } = await ask('tools/list', {});
  const seen = tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  assert.ok(JSON.stringify(seen).length <= 3_600, `${JSON.stringify(seen).length} characters in every request`);
  assert.match(String(tools[0]!.description), /\/open-artifacts <type or template>/);
  assert.match(JSON.stringify(tools[0]!.inputSchema), /"help"/);
  const { instructions } = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'github-copilot', version: '1' } });
  assert.ok(instructions.length <= 600 && instructions.includes('agentAccess: protected'), instructions);
  const whole = await ask('tools/list', {}, { 'X-Open-Artifacts-Loading': 'always' });
  assert.ok(JSON.stringify(whole.tools).length > 15_000);
  // Those declare every argument, so none goes in args.
  assert.ok('library_folder' in (whole.tools[0]!.inputSchema as { properties: object }).properties);
});

test('MCP: every app gets the short instructions, whole within what it keeps; the whole ones when asked', async () => {
  const given = async (harness: string, capabilities: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<string> => {
    const params = { protocolVersion: '2025-06-18', capabilities, clientInfo: { name: 'codex-mcp-client', version: '1' } };
    const response = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params }, { 'X-Open-Artifacts-Harness': harness, ...headers });
    return ((await response.json()) as { result: { instructions: string } }).result.instructions;
  };
  const apps = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };
  const short = await given('claude-code');
  assert.match(short, /^<open_artifacts>[\s\S]*<\/open_artifacts>$/);
  assert.ok(short.length <= 1_000, `${short.length}: in every request of every session`);
  // Claude Code cuts the instructions of a server at 2,048 characters.
  for (const harness of ['claude-code', 'cursor', 'kimi', 'some-other-app']) {
    for (const capabilities of [{}, apps]) assert.ok((await given(harness, capabilities)).length <= 2_048, `${harness}: ${(await given(harness, capabilities)).length}`);
  }
  const whole = await given('claude-code', {}, { 'X-Open-Artifacts-Loading': 'always' });
  assert.ok(whole.length > 10_000 && whole.includes('<making_artifacts>'));
  for (const capabilities of [{}, apps]) {
    const text = await given('codex', capabilities);
    // A plugin's instructions reach the model as the first 1,000 bytes of the description of its tools' namespace.
    const kept = Buffer.from(text).subarray(0, 1_000).toString();
    assert.match(kept, /quickstart/, 'how to begin');
    assert.match(kept, /ArtifactComments/, 'comments');
    assert.match(kept, /agentAccess: protected/, 'the permission now');
    for (const type of daemon.types.list(workspace).filter((t) => t.enabled && t.runnable && t.scope === 'builtin')) {
      assert.match(kept, new RegExp(`[ ,]${type.id}[,.]`), `the type ${type.id}`);
    }
    assert.match(kept.trimEnd(), /<\/open_artifacts>$/, 'whole');
    // What the app is told besides comes after it, for a server written in config.toml, which is not cut.
    assert.equal(text.split('<open_artifacts>').length, 2, 'said once');
  }
});

test('MCP Apps: the view asks for the network permission its frame needs', () => {
  for (const origin of ['http://127.0.0.1:4800', 'http://127.1.2.3:80', 'http://localhost:4800', 'http://a.frame.localhost:4800', 'http://[::1]:4800']) {
    assert.equal(networkPermission(origin), 'loopbackNetwork', origin);
  }
  for (const origin of ['http://192.168.1.5:4800', 'http://10.0.0.2', 'http://172.20.0.1', 'http://169.254.1.1', 'http://studio.local:4800', 'http://[fd00::1]:4800']) {
    assert.equal(networkPermission(origin), 'localNetwork', origin);
  }
  for (const origin of ['https://example.com', 'http://172.32.0.1', 'http://8.8.8.8', 'not a url']) assert.equal(networkPermission(origin), null, origin);
});

test('MCP Apps: a client that shows them gets ShowArtifact and the view of the live page', async () => {
  type Rpc = { result: Record<string, any>; error?: { message: string } };
  const rpc = async (method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<Rpc> =>
    (await (await mcp({ jsonrpc: '2.0', id: 1, method, params }, headers)).json()) as Rpc;
  const apps = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };

  const plain = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  assert.equal(plain.result.capabilities.resources, undefined);
  assert.doesNotMatch(plain.result.instructions, /ShowArtifact/);
  const other = await rpc('initialize', { capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/other'] } } } });
  assert.equal(other.result.capabilities.resources, undefined, 'a client that takes no mcp-app HTML gets none');
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: apps });
  assert.deepEqual(init.result.capabilities.resources, {});
  assert.match(init.result.instructions, /ShowArtifact \{url\}/);
  assert.match(init.result.instructions, /built-in browser.*Do not use ShowArtifact in place of the built-in browser/s);

  const agInit = await rpc(
    'initialize',
    { protocolVersion: '2025-06-18', capabilities: apps },
    { 'X-Open-Artifacts-Harness': 'antigravity', 'X-Open-Artifacts-Session': 'ag-apps-1' },
  );
  assert.match(agInit.result.instructions, /^The rules of Antigravity.*built-in Browser pane/s);
  assert.ok(agInit.result.instructions.indexOf('built-in Browser pane') < agInit.result.instructions.indexOf('<open_artifacts>'));

  const ui = { 'X-Open-Artifacts-UI': '1', 'X-Open-Artifacts-Harness': 'dsh', 'X-Open-Artifacts-Session': 'apps-1' };
  const tools = (await rpc('tools/list', {}, ui)).result.tools as Array<{
    name: string;
    inputSchema?: { required?: string[] };
    _meta?: {
      ui?: { resourceUri?: string };
      'com.google.antigravity/ui'?: { entrypoints?: Array<{ type: string; title?: string }> };
    };
  }>;
  const show = tools.find((t) => t.name === 'ShowArtifact');
  assert.equal(show?._meta?.ui?.resourceUri, 'ui://open-artifacts/view.html');
  assert.equal(show?.inputSchema?.required, undefined, 'url is optional so sidebar/pane entrypoints can launch with {}');
  assert.deepEqual(show?._meta?.['com.google.antigravity/ui']?.entrypoints, [
    { type: 'aux_pane', title: 'Open Artifacts' },
    { type: 'global', title: 'Open Artifacts' },
  ]);

  const listed = (await rpc('resources/list', {}, ui)).result.resources as Array<{ uri: string; mimeType: string }>;
  assert.deepEqual(listed.map((r) => [r.uri, r.mimeType]), [['ui://open-artifacts/view.html', 'text/html;profile=mcp-app']]);
  const view = (await rpc('resources/read', { uri: 'ui://open-artifacts/view.html' }, ui)).result.contents[0];
  assert.equal(view.mimeType, 'text/html;profile=mcp-app');
  assert.deepEqual(view._meta.ui.csp.frameDomains, [state.url], 'the view frames the daemon origin, nothing else');
  assert.deepEqual(view._meta['openai/ui'], { permissions: { loopbackNetwork: {} } }, 'a host on a public origin may frame this computer');
  const listedMeta = (listed[0] as { _meta?: Record<string, unknown> })._meta;
  assert.deepEqual(listedMeta?.['openai/ui'], view._meta['openai/ui'], 'the listing declares it too');
  assert.match(view.text, /shell_hello/, 'the view knows the page showed when the Shell greets it');
  assert.match(view.text, /securitypolicyviolation/, 'the view knows when the host refuses to frame the page');
  assert.match(view.text, /ui\/initialize/);
  assert.match(view.text, /ui\/notifications\/tool-result/);
  assert.doesNotMatch(view.text, /__OPEN_ARTIFACTS_VERSION__/);
  assert.match((await mcp({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'ui://nope' } }, ui).then((r) => r.json()) as Rpc).error?.message ?? '', /No resource/);

  const library = (await rpc('tools/call', { name: 'ShowArtifact', arguments: {} }, ui)).result;
  assert.equal(library.isError, false);
  assert.equal(library.structuredContent.kind, 'library');
  assert.equal(library.structuredContent.title, 'Open Artifacts');
  assert.equal(library.structuredContent.view_url, `${state.url}/`, 'the home page while this build has no library page');
  // With the library page built, the view shows it: the page the DSH plugin and Desktop show, cards and type tiles.
  const libraryDir = join(shellDir, 'no-home', 'library');
  mkdirSync(libraryDir, { recursive: true });
  writeFileSync(join(libraryDir, 'index.html'), '<!doctype html><title>library</title>');
  try {
    const built = (await rpc('tools/call', { name: 'ShowArtifact', arguments: {} }, ui)).result;
    assert.equal(built.structuredContent.view_url, `${state.url}${LIBRARY_PATH}`);
    assert.equal(LIBRARY_PATH, '/_open-artifacts/home/library/');
  } finally {
    rmSync(join(shellDir, 'no-home'), { recursive: true, force: true });
  }
  assert.match(view.text, /home_hello/, 'the view answers the library page with host_hello');
  assert.match(view.text, /id="back"/, 'the view has a way back to the library');

  const id = await createDesign('Shown inline', 'apps-1');
  const called = (await rpc('tools/call', { name: 'ShowArtifact', arguments: { url: `open-artifacts://artifact/${id}` } }, ui)).result;
  assert.equal(called.isError, false);
  assert.equal(called.structuredContent.url, `open-artifacts://artifact/${id}`);
  assert.equal(called.structuredContent.title, 'Shown inline');
  assert.equal(called.structuredContent.type, 'design');
  assert.equal(called.structuredContent.view_url, `${state.url}/a/${id}`);
  assert.match(called.structuredContent.note, /view_url/);
  assert.match(called.structuredContent.note, /built-in browser/);
  const missing = (await rpc('tools/call', { name: 'ShowArtifact', arguments: { url: 'open-artifacts://artifact/art_missing' } }, ui)).result;
  assert.equal(missing.isError, true);
  assert.equal(missing.structuredContent, undefined);
});

test('Artifact quickstart and publish make a design artifact from the built-in root', async () => {
  const call = async (args: Record<string, unknown>): Promise<ToolCallResult> => {
    const response = await mcp(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'Artifact', arguments: args } },
      { 'X-Open-Artifacts-Harness': 'dsh', 'X-Open-Artifacts-Session': 'mcp-1', 'X-Open-Artifacts-Workspace': encodeURIComponent(workspace) },
    );
    const body = (await response.json()) as { result: { content: Array<{ text: string }>; isError: boolean } };
    assert.equal(body.result.isError, false, body.result.content[0]?.text);
    return JSON.parse(body.result.content[0]!.text) as ToolCallResult;
  };
  // Without an intent, quickstart lists every type, one line each: the nine built-in types.
  const listing = await call({ action: 'quickstart' });
  assert.deepEqual(
    (listing.catalog as { templates: string[]; types: string[] }).types.map((line) => line.slice(2, line.indexOf(':'))),
    ['data', 'design', 'design-system', 'docs', 'motion', 'page', 'sheets', 'slides', 'whiteboard'],
    'only allow-listed built-in types',
  );
  assert.deepEqual((listing.catalog as { templates: string[] }).templates, []);
  assert.equal(listing.types_total, 9);
  // An intent that is a type's id names it.
  const quick = await call({ action: 'quickstart', intent: 'design' });
  const design = quick.recommended as { id: string; scope: string; type_url: string };
  assert.equal(design.id, 'design');
  assert.equal(design.scope, 'builtin');

  const made = await call({ action: 'publish', type_url: design.type_url, title: 'Landing page' });
  const id = artifactIdOf(String(made.url))!;
  const record = daemon.store.require(id);
  assert.equal(record.type, 'design');
  assert.equal(record.typeSource, 'builtin');
  assert.ok(record.root.startsWith(join(workspace, 'artifacts')), record.root);
  assert.deepEqual(record.owner, { harness: 'dsh', session: 'mcp-1', workspace });
  assert.match(String(made.instructions), /# This artifact/);
  assert.ok(String(made.instructions).length > 500, 'carries the SKILL.md body');
  // The instructions are the part every artifact needs: the rest is the type's reference files, read one at a time.
  assert.match(String(made.instructions), /A reference\/<file> they name is in .*reference: read one when you reach the work it is for, with your file tool or Artifact \{action: "read", type_url: "open-artifacts:\/\/type\/design", path: "reference\/<file>"\}/);
  const reference = await call({ action: 'read', type_url: design.type_url, path: 'reference/craft.md' });
  assert.equal(reference.path, 'reference/craft.md');
  assert.equal(reference.type_url, 'open-artifacts://type/design');
  assert.equal(reference.content, readFileSync(join(daemon.types.get('design')!.dir, 'reference', 'craft.md'), 'utf8'));
  assert.equal(reference.instructions, undefined, 'a reference file, not the instructions again');
  // Only the reference folder is read this way, and a name the type does not have lists the ones it has.
  const refused = async (path: string): Promise<{ code?: string; error?: string; fix?: string }> => {
    const response = await mcp(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'Artifact', arguments: { action: 'read', type_url: design.type_url, path } } },
      { 'X-Open-Artifacts-Harness': 'dsh', 'X-Open-Artifacts-Session': 'mcp-1', 'X-Open-Artifacts-Workspace': encodeURIComponent(workspace) },
    );
    const body = (await response.json()) as { result: { content: Array<{ text: string }>; isError: boolean } };
    assert.equal(body.result.isError, true, path);
    return JSON.parse(body.result.content[0]!.text) as { code?: string; error?: string; fix?: string };
  };
  for (const path of ['SKILL.md', 'scripts/cli.mjs', 'reference/../SKILL.md', '/etc/hosts', 'reference']) {
    assert.match(JSON.stringify(await refused(path)), /invalid_argument/, path);
  }
  const missing = await refused('reference/no-such-file.md');
  assert.match(JSON.stringify(missing), /not_found/);
  assert.match(JSON.stringify(missing), /reference\/craft\.md/, 'names the files it has');
});

test('hook: take false registers the session and leaves the messages for the next hook (Copilot\'s prompt)', async () => {
  const ref = { harness: 'copilot', session: 'copilot-take', workspace };
  const key = sessionKeyOf(ref)!;
  daemon.inbox.append(key, { kind: 'wake', text: 'Rename the board' });
  const left = await api<{ messages: string[] }>(state, 'hook', { event: 'SessionStart', ...ref, pids: [], take: false });
  assert.deepEqual(left.messages, []);
  assert.equal(daemon.inbox.count(key), 1);
  const taken = await api<{ messages: string[] }>(state, 'hook', { event: 'UserPromptSubmit', ...ref, pids: [] });
  assert.deepEqual(taken.messages, ['Rename the board']);
  assert.equal(daemon.inbox.count(key), 0);
});

test('MCP from a plugin folder: the session’s folder, from its hook or its Codex thread record', async () => {
  // Codex starts a plugin's MCP server in the plugin's folder: the bridge names no folder, only the thread in `_meta`.
  const call = async (thread: string, args: Record<string, unknown>): Promise<ToolCallResult> => {
    const response = await mcp(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'Artifact', arguments: args, _meta: { threadId: thread } } },
      { 'X-Open-Artifacts-Harness': 'codex' },
    );
    const body = (await response.json()) as { result: { content: Array<{ text: string }>; isError: boolean } };
    assert.equal(body.result.isError, false, body.result.content[0]?.text);
    return JSON.parse(body.result.content[0]!.text) as ToolCallResult;
  };
  const publish = async (thread: string, title: string): Promise<string> => {
    const design = (await call(thread, { action: 'quickstart', intent: 'design' })).recommended as { type_url: string };
    const made = await call(thread, { action: 'publish', type_url: design.type_url, title });
    return daemon.store.require(artifactIdOf(String(made.url))!).root;
  };

  // A trusted hook said where the thread works.
  const hooked = tempDir('open-artifacts-hooked-');
  await api(state, 'hook', { event: 'SessionStart', harness: 'codex', session: 'thread-hooked', workspace: hooked, pids: [] });
  // A later hook that does not know the folder keeps it.
  await api(state, 'hook', { event: 'Stop', harness: 'codex', session: 'thread-hooked', workspace: null, pids: [] });
  assert.ok((await publish('thread-hooked', 'Hooked')).startsWith(join(hooked, 'artifacts')));

  // No hook ran (Codex runs plugin hooks only once trusted): the thread's rollout file names its folder.
  const codexHome = tempDir('open-artifacts-codex-');
  const rolled = tempDir('open-artifacts-rolled-');
  const day = join(codexHome, 'sessions', '2026', '11', '17');
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, 'rollout-2026-11-17T10-00-00-thread-rolled.jsonl'), `${JSON.stringify({ type: 'session_meta', payload: { id: 'thread-rolled', cwd: rolled } })}\n{"type":"x"}\n`);
  process.env.CODEX_HOME = codexHome;
  try {
    assert.ok((await publish('thread-rolled', 'Rolled')).startsWith(join(rolled, 'artifacts')));
  } finally {
    delete process.env.CODEX_HOME;
  }
});

test('direct MCP calls resolve a named conversation without inheriting the previous folder', async () => {
  const seen: unknown[] = [];
  await handleMcp({ id: 1, method: 'tools/call', params: { name: 'Artifact', arguments: {}, _meta: { conversationId: 'b' } } }, {
    version: 'test',
    caller: { harness: 'antigravity', session: 'a', workspace: '/a' },
    workspaceOf: (ref) => ref.session === 'b' ? '/b' : null,
    tools: {
      instructions: () => '',
      definitions: () => [],
      call: async (_name, _args, caller) => { seen.push(caller); return {}; },
    },
  });
  assert.deepEqual(seen, [{ harness: 'antigravity', session: 'b', workspace: '/b' }]);
});

test('Antigravity: MCP binds a design and its comments only to an identifiable conversation', async (t) => {
  assert.equal(harnessProfile('antigravity').sessionEnv, 'ANTIGRAVITY_CONVERSATION_ID');

  const wsA = tempDir('open-artifacts-ag-a-');
  const wsB = tempDir('open-artifacts-ag-b-');
  const wsUnseen = tempDir('open-artifacts-ag-c-');

  const publish = async (title: string, headers: Record<string, string>, meta = {}, folder?: string) => {
    const args = { action: 'publish', type_url: 'open-artifacts://type/design', title, folder };
    const response = await mcp({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'Artifact', arguments: args, _meta: meta } }, headers);
    const body = (await response.json()) as { result: { content: Array<{ text: string }>; isError: boolean } };
    assert.equal(body.result.isError, false, body.result.content[0]?.text);
    const made = JSON.parse(body.result.content[0]!.text) as ToolCallResult;
    return { ...daemon.store.require(artifactIdOf(String(made.url))!), url: made.url, notes: made.notes };
  };

  const a = { harness: 'antigravity', session: 'ag-conv-a', workspace: wsA };
  const b = { harness: 'antigravity', session: 'ag-conv-b', workspace: wsB };
  const shared = { 'X-Open-Artifacts-Harness': 'antigravity', 'X-Open-Artifacts-PPID': '99001' };
  await api(state, 'hook', { event: 'SessionStart', ...b, pids: [99001] });
  await api(state, 'hook', { event: 'SessionStart', harness: 'claude-code', session: 'claude-other', workspace: wsA, pids: [99002] });

  // Without a matching PID, a single recent conversation still gets the artifact and the next request.
  const noPid = await publish('AG No PID', { 'X-Open-Artifacts-Harness': 'antigravity', 'X-Open-Artifacts-PPID': '88888' });
  assert.deepEqual(noPid.owner, { harness: 'antigravity', session: 'ag-conv-b', workspace: wsB });
  assert.ok(noPid.root.startsWith(join(wsB, 'artifacts')), noPid.root);

  const ask = await api<{ via: string }>(state, LIBRARY_ROUTES.ask, { id: noPid.id, text: 'Change the hero title' });
  assert.equal(ask.via, 'inbox');
  assert.equal(daemon.inbox.count('unowned'), 0);
  assert.equal(nudges.get(noPid.id), sessionKeyOf(b));
  const delivered = await api<{ messages: string[] }>(state, 'hook', { event: 'UserPromptSubmit', ...b, pids: [99001] });
  assert.equal(delivered.messages.length, 1);
  assert.match(delivered.messages[0]!, /Change the hero title/);

  // Both conversations now share a language server. Repeated hooks must not make it private to the last one.
  await api(state, 'hook', { event: 'SessionStart', ...a, pids: [99003, 99001] });
  await api(state, 'hook', { event: 'UserPromptSubmit', ...b, pids: [99004, 99001] });
  for (const [label, ppid] of [['shared parent', '99001'], ['no matching parent', '88888']] as const) {
    await t.test(label + ' leaves the artifact outside both projects and holds comments for handover', async () => {
      const made = await publish('AG ' + label, { ...shared, 'X-Open-Artifacts-PPID': ppid });
      assert.equal(made.owner, null);
      assert.match(String(made.notes), /No session could be identified/);
      assert.equal(made.project, undefined);
      assert.equal(dirname(made.root), join(process.env.OPEN_ARTIFACTS_HOME_WORKSPACE!, 'artifacts'));
      await daemon.wake.queue(made.id, { thread: { id: 't1', messages: [{ from: 'user', text: 'Change the hero' }] } });
      assert.equal(nudges.has(made.id), false);
      for (const ref of [a, b]) assert.equal(daemon.inbox.count(sessionKeyOf(ref)!), 0);
      assert.ok(daemon.inbox.peek('unowned').some((item) => item.artifactId === made.id));
    });
  }

  // An explicit destination can be outside either project. It does not identify the caller.
  const folder = join(wsB, 'chosen');
  const placed = await publish('AG Explicit Folder', shared, {}, folder);
  assert.equal(placed.root, folder);
  assert.equal(placed.owner, null);

  await t.test('the wake watcher resolves the same conversation as a tool call', async () => {
    const lookup = async (pids: number[], workspace?: string) =>
      (await api<{ session: unknown }>(state, 'session.resolve', { harness: 'antigravity', pids, workspace })).session;
    assert.equal(await lookup([99001]), null);
    assert.equal(await lookup([99001, 99003]), null);
    assert.equal(await lookup([]), null);
    assert.deepEqual(await lookup([99001], wsA), a);
    assert.deepEqual(await lookup([99004], wsA), a);
    assert.equal(await lookup([99004], wsUnseen), null);
  });

  // A private child, an explicit conversation or a unique workspace still selects the right owner.
  const byChild = await publish('AG Child', { ...shared, 'X-Open-Artifacts-PPID': '99003,99001' });
  assert.deepEqual(byChild.owner, a);
  const named = await publish('AG Named', shared, { conversationId: a.session });
  assert.deepEqual(named.owner, a);
  assert.equal(dirname(named.root), join(wsA, 'artifacts'));
  await api(state, LIBRARY_ROUTES.ask, { id: named.id, text: 'Shorten the title' });
  assert.equal(nudges.get(named.id), sessionKeyOf(a));
  assert.equal(daemon.inbox.count(sessionKeyOf(b)!), 0);
  const received = await api<{ messages: string[] }>(state, 'hook', { event: 'UserPromptSubmit', ...a, pids: [99001] });
  assert.equal(received.messages.length, 1);
  assert.match(received.messages[0]!, /Shorten the title/);
  assert.deepEqual((await publish('AG Meta Workspace', shared, { workspace: wsB })).owner, b);
  const byWs = await publish('AG Workspace A', {
    'X-Open-Artifacts-Harness': 'antigravity',
    'X-Open-Artifacts-Workspace': encodeURIComponent(wsA),
    'X-Open-Artifacts-PPID': '99001',
  });
  assert.deepEqual(byWs.owner, { harness: 'antigravity', session: 'ag-conv-a', workspace: wsA });
  assert.ok(byWs.root.startsWith(join(wsA, 'artifacts')), byWs.root);

  await t.test('a shared bridge cannot pair a conversation with another project', async () => {
    const fromA = { ...shared, 'X-Open-Artifacts-Session': a.session, 'X-Open-Artifacts-Workspace': encodeURIComponent(wsA) };
    for (const meta of [{ sessionId: b.session }, { conversationId: b.session }, { threadId: b.session }, { chatSessionId: b.session }, { workspace: wsB }]) {
      const made = await publish('AG Request B', fromA, meta);
      assert.deepEqual(made.owner, b);
      assert.equal(dirname(made.root), join(wsB, 'artifacts'));
    }
    const fromPlugin = { ...shared, 'X-Open-Artifacts-Session': a.session };
    assert.deepEqual((await publish('AG Header A', fromPlugin)).owner, a);
    assert.deepEqual((await publish('AG Workspace B', fromPlugin, { workspace: wsB })).owner, b);
  });

  // An unseen workspace does not take another workspace's session.
  const unseen = await publish('AG Unseen WS', {
    'X-Open-Artifacts-Harness': 'antigravity',
    'X-Open-Artifacts-Workspace': encodeURIComponent(wsUnseen),
    'X-Open-Artifacts-PPID': '99001',
  });
  assert.deepEqual(unseen.owner, { harness: 'antigravity', session: null, workspace: wsUnseen });

  // A PID from a different app does not identify this conversation.
  const isolated = await publish('AG PID Isolated', {
    'X-Open-Artifacts-Harness': 'antigravity',
    'X-Open-Artifacts-Workspace': encodeURIComponent(wsA),
    'X-Open-Artifacts-PPID': '99002',
  });
  assert.deepEqual(isolated.owner, { harness: 'antigravity', session: 'ag-conv-a', workspace: wsA });

  // A plain unnamed client cannot use this app's recent sessions.
  const plain = await publish('Plain MCP', { 'X-Open-Artifacts-Workspace': encodeURIComponent(wsB) });
  assert.deepEqual(plain.owner, { harness: 'mcp', session: null, workspace: wsB });

  await t.test('two conversations in one workspace cannot be told apart by recency', async () => {
    await api(state, 'hook', { event: 'SessionStart', ...a, session: 'ag-conv-c', pids: [99001] });
    assert.equal(daemon.harnesses.recentSession('antigravity', wsA), null);
    assert.deepEqual(daemon.harnesses.recentSession('antigravity', wsB), b);
    const made = await publish('AG Shared workspace', shared, { workspace: wsA });
    assert.equal(dirname(made.root), join(wsA, 'artifacts'));
    assert.equal(made.owner, null);
    await api(state, LIBRARY_ROUTES.ask, { id: made.id, text: 'Whose request?' });
    const write = async (meta: Record<string, string>) => {
      const args = { action: 'publish', url: made.url, files: { 'project/note.txt': 'Update' } };
      const response = await mcp({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'Artifact', arguments: args, _meta: meta } }, shared);
      const { result } = (await response.json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
      assert.equal(result.isError, false, result.content[0]?.text);
      return result.content.slice(1).filter((part) => part.text.includes('Whose request?')).length;
    };
    assert.equal(await write({ workspace: wsA }), 0);
    assert.equal(daemon.store.require(made.id).owner, null);
    const wrong = await api<{ messages: string[] }>(state, 'hook', { event: 'UserPromptSubmit', ...a, pids: [99001] });
    assert.deepEqual(wrong.messages, []);
    assert.ok(daemon.inbox.peek('unowned').some((item) => item.artifactId === made.id));
    assert.equal(await write({ sessionId: a.session }), 1);
    assert.deepEqual(daemon.store.require(made.id).owner, a);
    assert.equal(await write({ sessionId: a.session }), 0);
  });

  await t.test('after earlier conversations stop, the sole active turn owns new artifacts and receives comments', async () => {
    // End every other conversation's turn with Stop, leaving only b actively running.
    await api(state, 'hook', { event: 'Stop', ...a, pids: [99001] });
    await api(state, 'hook', { event: 'Stop', ...a, session: 'ag-conv-c', pids: [99001] });
    await api(state, 'hook', { event: 'UserPromptSubmit', ...b, pids: [99001] });
    const made = await publish('AG Sole Active Turn', shared);
    assert.deepEqual(made.owner, b);
    assert.equal(dirname(made.root), join(wsB, 'artifacts'));
    await api(state, LIBRARY_ROUTES.ask, { id: made.id, text: 'Tighten the intro' });
    assert.equal(nudges.get(made.id), sessionKeyOf(b));
    assert.equal(daemon.inbox.count(sessionKeyOf(b)!), 1);
    assert.equal(daemon.inbox.peek('unowned').some((item) => item.artifactId === made.id), false);

    // Once b also stops (first Stop delivers its inbox and keeps running; second Stop ends the turn), multiple idle conversations are ambiguous again.
    const continued = await api<{ messages: string[] }>(state, 'hook', { event: 'Stop', ...b, pids: [99001] });
    assert.equal(continued.messages.length, 1);
    const ended = await api<{ messages: string[] }>(state, 'hook', { event: 'Stop', ...b, pids: [99001] });
    assert.deepEqual(ended.messages, []);
    assert.equal(daemon.harnesses.recentSession('antigravity', null), null);
  });

  await t.test('Antigravity subagent hooks (parentConversationId) do not register, taint PIDs, or steal inbox messages', async () => {
    const appHome = tempDir('open-artifacts-ag-sub-home-');
    const hubDir = join(appHome, '.gemini', 'antigravity', 'daemon');
    mkdirSync(hubDir, { recursive: true });
    const hubServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { conversationId?: string };
        const isSub = body.conversationId === 'ag-sub-browser';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: body.conversationId,
            metadata: {
              rootConversationId: 'ag-root-only',
              ...(isSub ? { parentConversationId: 'ag-root-only' } : {}),
            },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => hubServer.listen(0, '127.0.0.1', resolve));
    const port = (hubServer.address() as AddressInfo).port;
    writeFileSync(join(hubDir, `hub_${port}.json`), JSON.stringify({ pid: process.pid, httpPort: port, csrfToken: 'tok-sub' }));
    const prevAppHome = process.env.OPEN_ARTIFACTS_APP_HOME;
    process.env.OPEN_ARTIFACTS_APP_HOME = appHome;
    try {
      const rootWs = tempDir('open-artifacts-ag-root-ws-');
      const root = { harness: 'antigravity', session: 'ag-root-only', workspace: rootWs };
      const sub = { harness: 'antigravity', session: 'ag-sub-browser', workspace: rootWs };
      // Root runs a turn under language server PID 99123, then spawns a browser subagent under the same PID.
      await api(state, 'hook', { event: 'UserPromptSubmit', ...root, pids: [99123] });
      daemon.inbox.append(sessionKeyOf({ harness: 'antigravity', session: null, workspace: rootWs })!, { kind: 'wake', text: 'For root only', at: new Date().toISOString() });
      const subOut = await api<{ messages: string[] }>(state, 'hook', { event: 'PreInvocation', ...sub, pids: [99123] });
      assert.deepEqual(subOut.messages, [], 'subagent must not drain the workspace inbox');
      // PID 99123 was not tainted by the subagent and root is still uniquely identified.
      const made = await publish('AG Root With Subagent', { 'X-Open-Artifacts-Harness': 'antigravity', 'X-Open-Artifacts-PPID': '99123' });
      assert.deepEqual(made.owner, root);
      assert.equal(dirname(made.root), join(rootWs, 'artifacts'));
      // Subagent never entered recentSessions.
      assert.equal(daemon.harnesses.recentSessions(() => true).some((s) => s.session === sub.session), false);
    } finally {
      if (prevAppHome === undefined) delete process.env.OPEN_ARTIFACTS_APP_HOME;
      else process.env.OPEN_ARTIFACTS_APP_HOME = prevAppHome;
      hubServer.close();
    }
  });

  // Stale sessions outside the freshness window are not matched.
  process.env.OPEN_ARTIFACTS_RECENT_SESSION_MS = '1';
  try {
    await new Promise((done) => setTimeout(done, 10));
    assert.equal(daemon.harnesses.recentSession('antigravity', wsB), null);
    assert.equal(daemon.harnesses.recentSession('antigravity', null), null);
  } finally {
    delete process.env.OPEN_ARTIFACTS_RECENT_SESSION_MS;
  }
});

test('MCP bridge: refreshes daemon token on 401 after a daemon restart', async () => {
  const bin = resolve(import.meta.dirname, '..', 'src', 'bin', 'open-artifacts.ts');
  const child = spawn(process.execPath, [bin, 'mcp', '--harness', 'antigravity'], {
    env: { ...process.env, OPEN_ARTIFACTS_HOME: TEST_HOME, ANTIGRAVITY_CONVERSATION_ID: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  lines.on('line', (line) => {
    try {
      const msg = JSON.parse(line) as Record<string, unknown>;
      if (typeof msg.id === 'number') pending.get(msg.id)?.(msg);
    } catch {
      /* ignore */
    }
  });
  const call = (id: number, method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolveCall, rejectCall) => {
      // The first answer waits for the bridge's process to start, which takes many seconds on a busy computer.
      const timer = setTimeout(() => rejectCall(new Error(`timeout waiting for ${method}`)), 30_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        pending.delete(id);
        resolveCall(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  try {
    const first = await call(1, 'ping');
    assert.deepEqual(first.result, {});
    // Restart the daemon on the same port with a new token while the MCP bridge stays alive (forces HTTP 401).
    const samePort = daemon.port;
    daemon.close();
    await new Promise((done) => setTimeout(done, 50));
    daemon = await startDaemon({ port: samePort, quiet: true, shellDir, homeDir: join(shellDir, 'no-home') });
    state = (await readDaemon())!;
    assert.equal(daemon.port, samePort);
    const second = await call(2, 'ping');
    assert.deepEqual(second.result, {}, 'recovers on HTTP 401 after daemon restart with a new token');
  } finally {
    lines.close();
    child.kill();
  }
});

test('GET /a/<id> injects the boot object into the Shell', async () => {
  const id = await createDesign('</script><b>x</b>', 'boot-1');
  const response = await fetch(`${state.url}/a/${id}`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(!html.includes(BOOT_PLACEHOLDER));
  assert.ok(!html.includes('</script><b>'), 'the title is escaped');
  const json = /window\.__OPEN_ARTIFACTS_BOOT__ = (.*);<\/script>/.exec(html)![1]!;
  assert.ok(json.includes('\\u003c/script>'));
  const boot = JSON.parse(json) as ShellBoot;
  assert.equal(boot.id, id);
  assert.equal(boot.type, 'design');
  assert.equal(boot.empty, true, 'no project/canvas.json yet');
  assert.equal(boot.pending, undefined, 'an empty artifact has no page to wait for (shell-boot.test.ts has the pending boot)');
  assert.equal(boot.page, null);
  assert.match(String(boot.prompt), new RegExp(`^Take over artifact open-artifacts://artifact/${id} \\(Design \\(canvas\\) "`));
  assert.match(String(boot.prompt), /call Artifact \{action: "adopt", url: "open-artifacts:\/\/artifact\//);
  // Nothing says what it should be: the agent asks the person rather than stopping with nothing to build.
  assert.match(String(boot.prompt), /if neither this message nor the title says, ask the person in one short question what it should be, and build it once they answer\. /);
  // An agent whose Open Artifacts uses another home (a development app's own) stops rather than adopt the folder.
  assert.ok(String(boot.prompt).endsWith(TAKE_OVER_OTHER_HOME), String(boot.prompt));
  assert.equal(boot.agentName, 'Agent');
  assert.equal((await fetch(`${state.url}/a/art_nothere`)).status, 404);
  assert.equal((await fetch(`${state.url}/_open-artifacts/shell/../daemon.json`)).status, 404);
  assert.equal((await fetch(`${state.url}/_open-artifacts/shell/index.html`)).status, 200);
});

test('Harness API: hello with a bad token is refused', async () => {
  const ws = new WebSocket(`${state.url.replace(/^http/, 'ws')}${HARNESS_PATH}`, [HARNESS_SUBPROTOCOL]);
  await new Promise<void>((resolveOpen, rejectOpen) => {
    ws.addEventListener('open', () => resolveOpen(), { once: true });
    ws.addEventListener('error', () => rejectOpen(new Error('no connection')), { once: true });
  });
  const answer = new Promise<{ error?: { code: number; data?: { code?: string } } }>((resolveAnswer) =>
    ws.addEventListener('message', (event) => resolveAnswer(JSON.parse(String(event.data))), { once: true }),
  );
  ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'hello', params: { harness: 'dsh', caps: {}, token: 'wrong' } }));
  const reply = await answer;
  assert.ok(reply.error, 'an error answer');
  ws.close();
});

test('wake: delivered live to a connected HarnessClient', async () => {
  const delivered: WakeDeliverParams[] = [];
  const client = new HarnessClient({
    harness: 'dsh',
    caps: { wake: {} },
    autoStart: false,
    handlers: {
      'wake.deliver': (params) => {
        delivered.push(params);
        return { status: 'delivered' };
      },
    },
  });
  try {
    await client.connect();
    await client.attach({ session: 'live-1', workspace, status: 'idle' });
    const id = await createDesign('Live', 'live-1');
    const text = 'Please make it blue 🟦'.padStart(4022, 'x');
    const result = await api<{ via: string }>(state, LIBRARY_ROUTES.ask, { id, text: ` ${text}\n` });
    assert.equal(result.via, 'live');
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0]!.session, 'live-1');
    assert.equal(delivered[0]!.artifactId, id);
    assert.ok(delivered[0]!.text.includes(text), 'the whole request reaches the live session');
    assert.equal(delivered[0]!.source.requests[0]?.text, text);
    assert.match(delivered[0]!.text, /sent to agent/i);
    // The limit counts UTF-8 bytes, as claude.ai's Ask box does: 2,667 CJK characters are 8,001 bytes.
    const wide = '蓝'.repeat(Math.ceil((MAX_ASK_BYTES + 1) / 3));
    assert.ok(wide.length < MAX_HOST_TEXT);
    for (const tooLarge of [text.padEnd(MAX_ASK_BYTES + 1, '!'), wide]) {
      const rejected = await api<{ code: string }>(state, LIBRARY_ROUTES.ask, { id, text: tooLarge });
      assert.equal(rejected.code, 'too_large');
    }
    assert.equal(delivered.length, 1);
    const info = await api<{ sessions: Array<{ session: string; live: boolean }> }>(state, 'harnesses');
    assert.ok(info.sessions.some((s) => s.session === 'live-1' && s.live));
  } finally {
    client.close();
  }
});

test('create: the page opens in the app after the first write by default; open: "never" keeps it closed', async () => {
  const opened: string[] = [];
  const client = new HarnessClient({
    harness: 'dsh',
    caps: { open: true },
    autoStart: false,
    handlers: {
      'host.open': (params) => {
        opened.push(params.url);
        return { opened: true };
      },
    },
  });
  const create = (title: string, extra: Record<string, unknown> = {}) =>
    api<ToolCallResult>(state, 'tools.call', {
      name: 'Artifact',
      arguments: { action: 'publish', type_url: 'open-artifacts://type/design', title, ...extra },
      caller: { harness: 'dsh', session: 'open-1', workspace },
    });
  try {
    await client.connect();
    await client.attach({ session: 'open-1', workspace, status: 'idle' });
    const made = await create('Opens by default');
    assert.equal(made.open, 'after_first_write');
    assert.equal(made.note, undefined);
    const closed = await create('Stays closed', { open: 'never' });
    assert.equal(closed.open, undefined);
    assert.equal(closed.note, undefined);
    assert.deepEqual(opened, [], 'nothing opens while the folder is empty');
    writeFileSync(join(String(made.root), 'index.html'), '<!doctype html><title>x</title>');
    writeFileSync(join(String(closed.root), 'index.html'), '<!doctype html><title>x</title>');
    await until(() => opened.length > 0, 10_000);
    await new Promise((done) => setTimeout(done, 3000)); // past the poll and settle for the second one
    assert.deepEqual(opened, [made.url]);
  } finally {
    client.close();
  }
});

test('wake: with no adapter connected it waits in the inbox', async () => {
  const id = await createDesign('Offline', 'gone-1');
  const result = await api<{ via: string }>(state, LIBRARY_ROUTES.ask, { id, text: 'Are you there?' });
  assert.equal(result.via, 'inbox');
  const key = sessionKeyOf({ harness: 'dsh', session: 'gone-1', workspace })!;
  const waiting = daemon.inbox.peek(key);
  assert.equal(waiting.length, 1);
  assert.match(waiting[0]!.text, /Are you there\?/);
  // The polling API hands it over on attach.
  const attached = await api<{ key: string; inbox: Array<{ text: string }> }>(state, 'session.attach', { harness: 'dsh', session: 'gone-1', workspace });
  assert.equal(attached.key, key);
  assert.equal(attached.inbox.length, 1);
  assert.equal(daemon.inbox.count(key), 0);
  await api(state, 'session.detach', { harness: 'dsh', session: 'gone-1', workspace });
});

test('Type API: wake with the type token', async () => {
  const id = await createDesign('Type wake', 'type-1');
  const url = `${state.url}/api/open-artifacts.type.wake`;
  const body = JSON.stringify({ id, threads: [{ id: 'th_1', where: 'Board "Home"', messages: [{ from: 'user', text: 'Tighten the heading' }] }] });
  const refused = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` }, body });
  assert.equal(refused.status, 401, 'the daemon token is not a type token');
  const otherType = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${daemon.typeToken('other')}` }, body });
  assert.equal(otherType.status, 404, "another type's artifact is as good as none");
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${daemon.typeToken('design')}` }, body });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'inbox', via: 'inbox' });
  const waiting = daemon.inbox.peek(sessionKeyOf({ harness: 'dsh', session: 'type-1', workspace })!);
  assert.match(waiting.at(-1)!.text, /Tighten the heading/);
  assert.match(waiting.at(-1)!.text, /th_1/);

  const presence = await fetch(`${state.url}/api/open-artifacts.type.presence?id=${id}`, { headers: { Authorization: `Bearer ${daemon.typeToken('design')}` } });
  type Said = { waiting: number; requests: Array<{ id: string; kind: string; state: string; at: string }> };
  const { requests, ...said } = (await presence.json()) as Said;
  assert.deepEqual(said, { presence: 'offline', canSend: true, canSendSession: true, busy: false, agentName: 'Agent', wakesIdle: true, waiting: 1 });
  // Where each thing sent stands, by its id: the thread waits.
  assert.deepEqual(requests.map(({ id, kind, state }) => ({ id, kind, state })), [{ id: 'th_1', kind: 'thread', state: 'waiting' }]);
  // 2026-12-03, issue #120: the page hears that the session took what waited (its request was left "Queued").
  daemon.inbox.take(sessionKeyOf({ harness: 'dsh', session: 'type-1', workspace })!);
  const taken = (await (await fetch(`${state.url}/api/open-artifacts.type.presence?id=${id}`, { headers: { Authorization: `Bearer ${daemon.typeToken('design')}` } })).json()) as Said;
  assert.equal(taken.waiting, 0);
  assert.deepEqual(taken.requests.map(({ id, state }) => ({ id, state })), [{ id: 'th_1', state: 'taken' }]);
});

test('Type API: presence says when an idle agent is not woken (Cursor), so the page can say what to do', async () => {
  const presenceOf = async (id: string) =>
    (await (await fetch(`${state.url}/api/open-artifacts.type.presence?id=${id}`, { headers: { Authorization: `Bearer ${daemon.typeToken('design')}` } })).json()) as Record<string, unknown>;
  const cursor = await presenceOf(await createDesign('Cursor deck', 'cursor-1', 'cursor'));
  assert.equal(cursor.agentName, 'Cursor');
  assert.equal(cursor.wakesIdle, false);
  assert.equal((await presenceOf(await createDesign('Codex deck', 'codex-1', 'codex'))).wakesIdle, true);
});

test('Type API: presence is busy only for the artifacts the running turn works on', async () => {
  const presenceOf = async (id: string) =>
    (await (await fetch(`${state.url}/api/open-artifacts.type.presence?id=${id}`, { headers: { Authorization: `Bearer ${daemon.typeToken('design')}` } })).json()) as { busy: boolean };
  const workingOn = (id: string) => daemon.artifactView(daemon.store.require(id)).owner?.working;
  const ref = { harness: 'dsh', session: 'turn-scope-1', workspace };
  await api(state, 'session.attach', { ...ref, status: 'idle' });
  try {
    // Made in an earlier turn (calls while the session is idle do not count).
    const asked = await createDesign('Asked about', ref.session);
    const read = await createDesign('Read', ref.session);
    const other = await createDesign('Not this turn', ref.session);

    await api(state, 'session.status', { ...ref, status: 'running' });
    for (const id of [asked, read, other]) {
      assert.equal((await presenceOf(id)).busy, false, 'a turn about something else');
      assert.equal(workingOn(id), false);
    }

    // The turn reads one artifact, and a request from another one's page reaches it.
    const result = await api<ToolCallResult>(state, 'tools.call', { name: 'Artifact', arguments: { action: 'read', url: `open-artifacts://artifact/${read}` }, caller: ref });
    assert.equal(result.error, undefined, JSON.stringify(result.error));
    assert.equal((await api<{ via: string }>(state, LIBRARY_ROUTES.ask, { id: asked, text: 'Make it blue' })).via, 'live');
    assert.equal((await presenceOf(read)).busy, true);
    assert.equal(workingOn(read), true);
    assert.equal((await presenceOf(asked)).busy, true);
    assert.equal((await presenceOf(other)).busy, false);
    assert.equal(workingOn(other), false);

    // The turn ends: nothing is busy, and the next turn starts with none of them.
    await api(state, 'session.status', { ...ref, status: 'idle' });
    for (const id of [asked, read, other]) assert.equal((await presenceOf(id)).busy, false);
    await api(state, 'session.status', { ...ref, status: 'running' });
    for (const id of [asked, read, other]) assert.equal((await presenceOf(id)).busy, false);

    // A turn that makes an artifact is at work on it at once.
    const made = await createDesign('Made this turn', ref.session);
    assert.equal((await presenceOf(made)).busy, true);
  } finally {
    await api(state, 'session.detach', ref);
  }
});

test('Library API: a duplicate leaves out _agent/ (the agent channel: snapshots)', async () => {
  const id = await createDesign('Copy me', 'dup-1');
  const root = daemon.store.require(id).root;
  mkdirSync(join(root, '_agent', 'snapshots'), { recursive: true });
  writeFileSync(join(root, '_agent', 'snapshots', 'snapshot-2026-01-01T00-00-00-000Z.png'), 'png');
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'assets', 'cover.png'), 'png');
  const copy = await api<{ id: string }>(state, LIBRARY_ROUTES.duplicate, { id });
  const copied = daemon.store.require(copy.id).root;
  assert.notEqual(copied, root);
  assert.equal(existsSync(join(copied, '_agent')), false);
  assert.equal(readFileSync(join(copied, 'assets', 'cover.png'), 'utf8'), 'png', 'a folder of the artifact comes over');
  assert.ok(existsSync(join(root, '_agent', 'snapshots')), 'the original keeps its own');
});

test('Library API: a duplicate copies the folders of an artifact whose path holds characters outside ASCII', async () => {
  // A Windows user folder often has a name like this, and artifacts live under it.
  const id = await createDesign('Copy 副本', 'dup-2', 'dsh', tempDir('open-artifacts-ws-测试-'));
  const root = daemon.store.require(id).root;
  mkdirSync(join(root, '素材'), { recursive: true });
  writeFileSync(join(root, '素材', '封面.png'), 'png');
  const copy = await api<{ id: string }>(state, LIBRARY_ROUTES.duplicate, { id });
  assert.equal(readFileSync(join(daemon.store.require(copy.id).root, '素材', '封面.png'), 'utf8'), 'png');
});

test('Library API: a workspace-confined duplicate copies what a link inside points to, and refuses a link that leads out', async () => {
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  const id = await createDesign('Linked', 'dup-3');
  const record = daemon.store.require(id);
  const root = record.root;
  mkdirSync(join(root, 'images'), { recursive: true });
  writeFileSync(join(root, 'images', 'cover.png'), 'png');
  symlinkSync(join(root, 'images'), join(root, 'current'), kind);
  daemon.store.save({ ...record, workspaceDirectory: new WorkspaceDirectory(dirname(root)).identity });
  try {
    const copy = await api<{ id: string }>(state, LIBRARY_ROUTES.duplicate, { id });
    const copied = daemon.store.require(copy.id).root;
    assert.equal(lstatSync(join(copied, 'current')).isSymbolicLink(), false, 'the copy holds the folder, not the link');
    assert.equal(readFileSync(join(copied, 'current', 'cover.png'), 'utf8'), 'png');
    const outside = tempDir('open-artifacts-outside-');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    symlinkSync(outside, join(root, 'leak'), kind);
    const refused = await api<{ code?: string }>(state, LIBRARY_ROUTES.duplicate, { id });
    assert.equal(refused.code, 'not_granted');
    assert.equal(existsSync(join(dirname(root), `${basename(root)}-copy-2`, 'leak', 'secret.txt')), false);
  } finally {
    daemon.store.save(record);
  }
});

test('Library API: a new file under _agent/ (a snapshot) does not make the artifact look updated', async () => {
  const id = await createDesign('Stamp me', 'stamp-1');
  const record = daemon.store.require(id);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const stamp = (): string => { (daemon as any).contentStamps.delete(record.root); return (daemon as any).contentAt(record); };
  const was = stamp();
  const file = join(record.root, '_agent', 'snapshots', 'snapshot-2099-01-01T00-00-00-000Z.png');
  mkdirSync(join(record.root, '_agent', 'snapshots'), { recursive: true });
  writeFileSync(file, 'png');
  const later = new Date(Date.parse(was) + 3_600_000);
  utimesSync(file, later, later);
  assert.equal(stamp(), was);
});

test('Library API: writes need the token or the same origin', async () => {
  const id = await createDesign('Rename me', 'lib-1');
  const anonymous = await fetch(`${state.url}/api/open-artifacts.${LIBRARY_ROUTES.update}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, title: 'x' }) });
  assert.equal(anonymous.status, 403);
  const foreign = await fetch(`${state.url}/api/open-artifacts.${LIBRARY_ROUTES.update}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' },
    body: JSON.stringify({ id, title: 'x' }),
  });
  assert.equal(foreign.status, 403);
  const renamed = await api<{ title: string; pinned: boolean }>(state, LIBRARY_ROUTES.update, { id, title: 'Renamed', pinned: true });
  assert.equal(renamed.title, 'Renamed');
  assert.equal(renamed.pinned, true);
  const list = await api<{ artifacts: Array<{ id: string }> }>(state, 'artifacts');
  assert.equal(list.artifacts[0]!.id, id, 'pinned first');
  // fetch cannot set Host: a plain request can (a DNS-rebound page would send its own name).
  const misdirected = await new Promise<number>((resolveStatus, rejectStatus) => {
    const req = request(`${state.url}/__open-artifacts/health`, { headers: { Host: 'evil.example' } }, (res) => {
      res.resume();
      resolveStatus(res.statusCode ?? 0);
    });
    req.on('error', rejectStatus);
    req.end();
  });
  assert.equal(misdirected, 421);
});

test('Library API: runtime.status returns running version and runtime.update refuses agent sessions and foreign origins', async () => {
  const status = await api<{ running: string | null; policy: { update: string } }>(state, LIBRARY_ROUTES.runtimeStatus);
  assert.equal(typeof status.running, 'string');
  assert.ok(status.running && status.running.length > 0);
  assert.ok(['auto', 'prompt', 'bundled', 'off'].includes(status.policy.update));

  const fromAgent = await fetch(`${state.url}/api/open-artifacts.${LIBRARY_ROUTES.runtimeUpdate}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}`, 'X-Open-Artifacts-Agent': 'antigravity' },
    body: JSON.stringify({}),
  });
  assert.equal(fromAgent.status, 403);

  const policyFromAgent = await fetch(`${state.url}/api/open-artifacts.${LIBRARY_ROUTES.runtimePolicy}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}`, 'X-Open-Artifacts-Agent': 'antigravity' },
    body: JSON.stringify({ policy: 'auto' }),
  });
  assert.equal(policyFromAgent.status, 403);

  const restartFromAgent = await fetch(`${state.url}/api/open-artifacts.${LIBRARY_ROUTES.runtimeRestart}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}`, 'X-Open-Artifacts-Agent': 'antigravity' },
    body: JSON.stringify({}),
  });
  assert.equal(restartFromAgent.status, 403);

  const policyGet = await fetch(`${state.url}/api/open-artifacts.${LIBRARY_ROUTES.runtimePolicy}`, {
    headers: { Authorization: `Bearer ${state.token}` },
  });
  assert.equal(policyGet.status, 400);

  const badPolicy = await fetch(`${state.url}/api/open-artifacts.${LIBRARY_ROUTES.runtimePolicy}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}` },
    body: JSON.stringify({ policy: 'sometimes' }),
  });
  assert.equal(badPolicy.status, 400);

  const setBundled = await api<{ policy: { update: string; source: string } }>(state, LIBRARY_ROUTES.runtimePolicy, { policy: 'bundled' });
  assert.deepEqual(setBundled.policy, { update: 'bundled', source: 'settings' });
  const restored = await api<{ policy: { update: string; source: string } }>(state, LIBRARY_ROUTES.runtimePolicy, { policy: 'default' });
  assert.equal(restored.policy.source, 'default');

  const noRestart = await api<{ restarting: boolean; to: string | null }>(state, LIBRARY_ROUTES.runtimeRestart, {});
  assert.deepEqual(noRestart, { restarting: false, to: null });

  const foreign = await fetch(`${state.url}/api/open-artifacts.${LIBRARY_ROUTES.runtimeStatus}`, {
    headers: { Origin: 'http://evil.example' },
  });
  assert.equal(foreign.status, 403);

  const changelog = await api<{ version: string; releases: Array<{ version: string }>; upcoming: unknown[] }>(
    state,
    LIBRARY_ROUTES.runtimeChangelog,
  );
  assert.equal(changelog.version, status.running);
  assert.ok(Array.isArray(changelog.releases) && changelog.releases.length > 0);
  assert.deepEqual(changelog.upcoming, []);

  const foreignChangelog = await fetch(`${state.url}/api/open-artifacts.${LIBRARY_ROUTES.runtimeChangelog}`, {
    headers: { Origin: 'http://evil.example' },
  });
  assert.equal(foreignChangelog.status, 403);
});

// The Artifact tool had no way into an artifact's version history, and read had no `at` (#190).
test('MCP: history lists the versions and read at gives a file as a version left it', async () => {
  const caller = { harness: 'dsh', session: 'history-1', workspace };
  const call = (args: Record<string, unknown>): Promise<ToolCallResult> => api<ToolCallResult>(state, 'tools.call', { name: 'Artifact', arguments: args, caller });
  const id = await createDesign('Versions', 'history-1');
  const url = `open-artifacts://artifact/${id}`;
  const root = String((await call({ action: 'read', url })).root);
  const approved = '<!doctype html><p>Approved</p>\n';
  mkdirSync(join(root, 'project'), { recursive: true });
  writeFileSync(join(root, 'project', 'Board.html'), approved);

  const first = await call({ action: 'history', url });
  assert.equal(first.error, undefined, JSON.stringify(first.error));
  const kept = (first.versions as Array<{ n: number; files: Array<{ path: string }> }>)[0]!;
  assert.ok(kept.files.some((f) => f.path === 'project/Board.html'), JSON.stringify(first.versions));
  new History(root).setNote(kept.n, 'Approved');

  writeFileSync(join(root, 'project', 'Board.html'), '<!doctype html><p>Changed later</p>\n');
  const listed = await call({ action: 'history', url });
  const versions = listed.versions as Array<{ n: number; author: { kind: string } }>;
  assert.ok(versions[0]!.n > kept.n, JSON.stringify(versions));
  assert.equal(versions[0]!.author.kind, 'agent');

  const then = await call({ action: 'read', url, path: 'project/Board.html', at: kept.n });
  assert.equal(then.error, undefined, JSON.stringify(then.error));
  assert.equal(then.content, approved);
  assert.equal(then.at, kept.n);
  const listing = await call({ action: 'read', url, at: kept.n });
  assert.ok((listing.files as Array<{ path: string }>).some((f) => f.path === 'project/Board.html'));
  const missing = await call({ action: 'read', url, path: 'project/Board.html', at: 9999 });
  assert.equal((missing.error as { code: string }).code, 'not_found');
  assert.match(String((missing.error as { fix?: string }).fix), /history/);
  // A snapshot of a version not kept is refused before any picture (#191).
  const snapshot = await call({ action: 'call', url, name: 'snapshot', args: { at: 9999 } });
  assert.equal((snapshot.error as { code: string }).code, 'not_found', JSON.stringify(snapshot));
});
