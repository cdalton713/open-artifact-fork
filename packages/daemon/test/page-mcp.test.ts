/**
 * PageMcpService: a page's connector calls through every check (declaration, connector, permission, confirmation),
 * the person's answers, counts and revoking, against the stdio MCP server in `e2e/fixtures/page-mcp` and a fake
 * adapter for `host:` servers.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { ConnectorsHost } from '@openartifactsai/server-sdk/connectors';
import type { McpAskEvent, McpStreamEvent, PageMcpLibraryEvent, PageMcpToolResult } from '@openartifactsai/protocol';
import { GrantStore } from '../src/models/grants.ts';
import { MCP_CONFIRM_INPUT_MAX_BYTES, MCP_PAGE_MAX_RUNNING, MCP_PAGE_MAX_WAITING, mcpConfirmArgumentsText } from '@openartifactsai/protocol';
import { readFileSync, existsSync } from 'node:fs';
import { PageMcpService, mcpPublishCheck, type McpArtifact, type McpHostAdapter, type PageMcpOptions } from '../src/page-mcp.ts';

const here = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(here, '../../../e2e/fixtures/page-mcp/notes-mcp.mjs');
/** One whose tool shows its answer in an app. */
const BOARD = resolve(here, '../../../e2e/fixtures/page-embed-keys/board-mcp.mjs');
const dirs: string[] = [];
const services: PageMcpService[] = [];
after(async () => {
  for (const s of services) await s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const DECLARED = { mcp: { servers: [{ server: 'notes', tools: ['list_notes', 'add_note', 'broken', 'tick'] }, { server: 'host:lent', tools: ['peek', 'poke'] }] } };
const artifact = (over: Partial<McpArtifact> = {}): McpArtifact => ({ id: 'a1', title: 'Notes page', capabilities: DECLARED, ownerHarness: 'app-b', ...over });

function setup(hosts: McpHostAdapter[] = [], extra: Partial<PageMcpOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oa-page-mcp-'));
  dirs.push(dir);
  const file = join(dir, 'connectors.json');
  writeFileSync(file, JSON.stringify({ mcpServers: { notes: { command: process.execPath, args: [SERVER] } } }));
  const events: PageMcpLibraryEvent[] = [];
  const grants = new GrantStore(join(dir, 'grants.json'));
  const service = new PageMcpService({
    grants,
    emit: (event) => events.push(event),
    shellShowing: () => true,
    shellUrl: (id) => `http://127.0.0.1/a/${id}`,
    hosts: () => hosts,
    log: () => undefined,
    connectors: new ConnectorsHost({ file }),
    usageFile: join(dir, 'connector-usage.json'),
    ...extra,
  });
  services.push(service);
  const asks = (): McpAskEvent[] => events.filter((e): e is McpAskEvent => e.type === 'mcp/ask');
  const nextAsk = async (count: number): Promise<McpAskEvent> => {
    for (let i = 0; i < 300; i++) {
      if (asks().length >= count) return asks()[count - 1]!;
      await new Promise((done) => setTimeout(done, 10));
    }
    throw new Error('no ask came');
  };
  const call = (server: string, tool: string, input: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, signal = new AbortController().signal, a = artifact()) => {
    const lines: McpStreamEvent[] = [];
    return { lines, done: service.call(a, { view: 'v1', server, tool, input, ...extra }, signal, (e) => lines.push(e)) };
  };
  return { service, grants, events, asks, nextAsk, call, dir };
}

const codeOf = (code: string) => (error: { code?: string }) => {
  assert.equal(error.code, code);
  return true;
};

describe('PageMcpService', () => {
  it('refuses an undeclared tool or connector before anything is asked', async () => {
    const { call, events } = setup();
    await assert.rejects(call('notes', 'secret').done, codeOf('not_in_manifest'));
    await assert.rejects(call('other', 'x').done, codeOf('not_in_manifest'));
    await assert.rejects(call('notes', 'list_notes', {}, {}, undefined, artifact({ capabilities: { mcp: true } })).done, codeOf('not_in_manifest'));
    assert.equal(events.length, 0);
  });

  it('a declared connector that is not set up is server_not_found; bad input is bad_request', async () => {
    const { call } = setup();
    const a = artifact({ capabilities: { mcp: { servers: [{ server: 'Notes', tools: ['list_notes'] }] } } });
    await assert.rejects(call('Notes', 'list_notes', {}, {}, undefined, a).done, codeOf('server_not_found'));
    await assert.rejects(setup().service.call(artifact(), { view: 'v1', server: 'notes', tool: 'list_notes', input: [1] }, new AbortController().signal), codeOf('bad_request'));
  });

  it('asks once per connector on the first call, then read-only tools run; tools() lists names only before', async () => {
    const { service, call, nextAsk, events } = setup();
    const before = await service.tools(artifact(), 'notes');
    assert.deepEqual(before.servers[0], { server: 'notes', kind: 'connector', authStatus: 'unknown', tools: [{ name: 'list_notes' }, { name: 'add_note' }, { name: 'broken' }, { name: 'tick' }] });
    await assert.rejects(service.describe(artifact(), 'notes', 'list_notes'), codeOf('consent_required'));
    assert.deepEqual(service.state(artifact(), 'v1').servers, { notes: 'prompt', 'host:lent': 'prompt' });

    const first = call('notes', 'list_notes');
    const second = call('notes', 'tick');
    const ask = await nextAsk(1);
    assert.equal(ask.confirm, undefined);
    assert.deepEqual(ask.tools, ['list_notes', 'add_note', 'broken', 'tick']);
    assert.equal(service.pending('a1').length, 1, 'two calls share one question');
    assert.deepEqual(first.lines, [{ t: 'wait' }]);
    service.answer({ ask: ask.ask, allow: true });
    const out = await first.done;
    assert.equal(out.readOnly, true);
    assert.deepEqual(out.result.structuredContent, { notes: ['Buy milk'] });
    await second.done;
    assert.ok(events.some((e) => e.type === 'mcp/answered' && e.allowed));

    const after = await service.tools(artifact(), 'notes');
    assert.equal(after.servers[0]!.authStatus, 'connected');
    assert.equal(after.servers[0]!.tools[0]!.annotations?.readOnlyHint, true);
    const described = await service.describe(artifact(), 'notes', 'add_note');
    assert.deepEqual(described.inputSchema.required, ['text']);
    assert.equal(service.state(artifact(), 'v1').servers.notes, 'granted');
  });

  it("a tool's app: its page and what it asks for, once the person allowed the connector", async () => {
    const { service, call, nextAsk, dir } = setup();
    writeFileSync(join(dir, 'connectors.json'), JSON.stringify({ mcpServers: { board: { command: process.execPath, args: [BOARD] } } }));
    const a = artifact({ capabilities: { mcp: { servers: [{ server: 'board', tools: ['show_board', 'count', 'forget'] }, { server: 'host:lent', tools: ['peek'] }] } } });
    await assert.rejects(service.app(a, 'board', 'show_board'), codeOf('consent_required'));
    const shown = call('board', 'show_board', {}, {}, undefined, a);
    service.answer({ ask: (await nextAsk(1)).ask, allow: true });
    await shown.done;

    const page = await service.app(a, 'board', 'show_board');
    assert.deepEqual(page.contents.map(({ uri, mimeType }) => [uri, mimeType]), [['ui://board/page', 'text/html;profile=mcp-app']]);
    assert.deepEqual(page.notForApps, ['forget']);
    assert.equal((await service.app(a, 'board', 'show_board', 'ui://board/names')).contents[0]!.text, '["Ann"]');
    // Only what a connector offers as an app's, of a declared tool that has one.
    await assert.rejects(service.app(a, 'board', 'show_board', 'file:///private'), codeOf('bad_request'));
    await assert.rejects(service.app(a, 'board', 'count'), codeOf('bad_request'));
    await assert.rejects(service.app(a, 'board', 'other'), codeOf('not_in_manifest'));
    await assert.rejects(service.app(a, 'host:lent', 'peek'), codeOf('bad_request'));
  });

  it('a write is confirmed with its arguments; once asks again, tool and server remember', async () => {
    const { service, call, nextAsk, grants } = setup();
    service.answer({ ask: (await (async () => (call('notes', 'list_notes'), nextAsk(1)))()).ask, allow: true });

    const once = call('notes', 'add_note', { text: 'one' });
    const confirm = await nextAsk(2);
    assert.deepEqual(confirm.confirm, { tool: 'add_note', input: { text: 'one' } });
    service.answer({ ask: confirm.ask, allow: true, remember: 'once' });
    assert.equal((await once.done).readOnly, false);

    const again = call('notes', 'add_note', { text: 'two' });
    const second = await nextAsk(3);
    service.answer({ ask: second.ask, allow: true, remember: 'tool' });
    await again.done;
    assert.equal(grants.read().artifacts?.a1?.mcp?.notes?.tools.add_note, 'always');
    await call('notes', 'add_note', { text: 'three' }).done;

    service.revoke({ scope: 'artifact', artifactId: 'a1', server: 'notes', tool: 'add_note' });
    const third = call('notes', 'add_note', { text: 'four' });
    const ask4 = await nextAsk(4);
    service.answer({ ask: ask4.ask, allow: true, remember: 'server' });
    await third.done;
    assert.deepEqual(grants.read().artifacts?.a1?.mcp?.notes?.tools, { list_notes: 'always', add_note: 'always', broken: 'always', tick: 'always' });
    assert.throws(() => service.answer({ ask: ask4.ask, allow: true }), codeOf('not_found'));
  });

  it('denial: a refused connector holds for the artifact (every view); a refused call cools down that tool; a closed question asks again', async () => {
    let now = 1_000_000;
    const { service, call, nextAsk, asks } = setup([], { now: () => now, confirmCooldownMs: 30_000 });
    const first = call('notes', 'list_notes');
    service.answer({ ask: (await nextAsk(1)).ask, allow: false });
    await assert.rejects(first.done, codeOf('not_granted'));
    await assert.rejects(call('notes', 'list_notes').done, codeOf('not_granted'));
    assert.equal(service.state(artifact(), 'v1').servers.notes, 'denied');
    // Another view of the same artifact (a reload, a second tab) is refused without a question.
    await assert.rejects(service.call(artifact(), { view: 'v2', server: 'notes', tool: 'list_notes' }, new AbortController().signal), codeOf('not_granted'));
    assert.equal(service.state(artifact(), 'v2').servers.notes, 'denied');
    assert.equal(asks().length, 1);
    // Taking the permission back (the panel) asks afresh; a closed question refuses that call only.
    service.revoke({ scope: 'artifact', artifactId: 'a1', server: 'notes' });
    const other = service.call(artifact(), { view: 'v2', server: 'notes', tool: 'list_notes' }, new AbortController().signal);
    service.answer({ ask: (await nextAsk(2)).ask, allow: false, dismissed: true });
    await assert.rejects(other, codeOf('not_granted'));
    const retry = service.call(artifact(), { view: 'v2', server: 'notes', tool: 'list_notes' }, new AbortController().signal);
    service.answer({ ask: (await nextAsk(3)).ask, allow: true });
    await retry;
    // "Don't allow" on a confirmation: that tool of the artifact is refused at once, in any view, for the cooldown.
    const write = call('notes', 'add_note', { text: 'x' });
    service.answer({ ask: (await nextAsk(4)).ask, allow: false });
    await assert.rejects(write.done, codeOf('not_granted'));
    await assert.rejects(service.call(artifact(), { view: 'v9', server: 'notes', tool: 'add_note', input: { text: 'y' } }, new AbortController().signal), (e: { code?: string; retryAfterMs?: number }) => e.code === 'not_granted' && e.retryAfterMs === 30_000);
    assert.equal(asks().length, 4, 'no question during the cooldown');
    now += 30_001;
    const later = call('notes', 'add_note', { text: 'z' });
    const ask5 = await nextAsk(5);
    assert.equal(ask5.confirm?.tool, 'add_note');
    service.answer({ ask: ask5.ask, allow: true });
    await later.done;
  });

  it('confirmations: one open per artifact, the next after it; the whole arguments, refused past the cap before any dialog', async () => {
    const { service, call, nextAsk, asks, grants } = setup();
    grants.setMcp('a1', 'notes', { tools: {}, at: new Date().toISOString() });
    const one = call('notes', 'add_note', { text: 'one' });
    const two = call('notes', 'add_note', { text: 'two' });
    const ask1 = await nextAsk(1);
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(asks().length, 1, 'the second confirmation waits behind the first');
    assert.ok(two.lines.some((l) => l.t === 'wait'));
    assert.deepEqual(ask1.confirm?.input, { text: 'one' });
    service.answer({ ask: ask1.ask, allow: true });
    await one.done;
    const ask2 = await nextAsk(2);
    assert.deepEqual(ask2.confirm?.input, { text: 'two' });
    service.answer({ ask: ask2.ask, allow: true });
    await two.done;
    // Calls waiting behind one that the answer settles (always allowed, refused, the permission taken back) each
    // leave without a dialog of their own, and every one after them still goes.
    for (const answer of ['always', 'revoked', 'refused'] as const) {
      const shown = asks().length;
      const calls = [1, 2, 3, 4].map((n) => call('notes', 'add_note', { text: `${answer}${n}` }));
      const first = await nextAsk(shown + 1);
      await new Promise((done) => setTimeout(done, 50));
      assert.equal(asks().length, shown + 1, `${answer}: the others wait`);
      if (answer === 'revoked') service.revoke({ scope: 'artifact', artifactId: 'a1', server: 'notes' });
      if (answer === 'always') service.answer({ ask: first.ask, allow: true, remember: 'tool' });
      else if (answer === 'revoked') service.answer({ ask: first.ask, allow: false, dismissed: true });
      else service.answer({ ask: first.ask, allow: false });
      const settled = await Promise.race([
        Promise.allSettled(calls.map((c) => c.done)),
        new Promise<null>((done) => setTimeout(() => done(null), 3000)),
      ]);
      assert.ok(settled, `${answer}: every waiting call settled`);
      const kinds = settled.map((s) => s.status);
      if (answer === 'always') assert.deepEqual(kinds, ['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
      else assert.deepEqual(kinds.slice(1), ['rejected', 'rejected', 'rejected'], `${answer}: ${JSON.stringify(settled)}`);
      assert.equal(asks().length, shown + 1, `${answer}: no other dialog`);
      if (answer === 'always') service.revoke({ scope: 'artifact', artifactId: 'a1', server: 'notes', tool: 'add_note' });
      if (answer === 'revoked') grants.setMcp('a1', 'notes', { tools: {}, at: new Date().toISOString() });
    }
    // Larger than the dialog shows: refused, and nobody is asked.
    const big = { text: 'x'.repeat(MCP_CONFIRM_INPUT_MAX_BYTES) };
    const before = asks().length;
    await assert.rejects(call('notes', 'add_note', big).done, codeOf('bad_request'));
    assert.equal(asks().length, before);
    // What the dialog shows: control and format characters are escaped, so none hides or reorders the text.
    assert.equal(mcpConfirmArgumentsText({ a: 'x\u202Ey\u200Bz\u007F' }), '{\n  "a": "x\\u202ey\\u200bz\\u007f"\n}');
  });

  it('limits: running and waiting caps per artifact, and the hourly cap', async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    const slow: McpHostAdapter = {
      harness: 'app-b',
      key: 'slow',
      listTools: async () => ({ servers: [{ server: 'lent', tools: [{ name: 'peek', annotations: { readOnlyHint: true } }] }] }),
      callTool: async () => {
        await gate;
        return { content: [] };
      },
    };
    const { call, grants } = setup([slow]);
    for (const id of ['a1', 'a2']) grants.setMcp(id, 'host:lent', { tools: {}, at: new Date().toISOString(), lender: 'app-b' });
    const calls = Array.from({ length: MCP_PAGE_MAX_RUNNING + MCP_PAGE_MAX_WAITING }, () => call('host:lent', 'peek'));
    await new Promise((done) => setTimeout(done, 50));
    await assert.rejects(call('host:lent', 'peek').done, codeOf('rate_limited'));
    // Another artifact has its own.
    const elsewhere = call('host:lent', 'peek', {}, {}, undefined, artifact({ id: 'a2' }));
    release();
    await Promise.all(calls.map((c) => c.done));
    await elsewhere.done;

    const hourly = setup([slow], { perArtifactPerHour: 2 });
    hourly.grants.setMcp('a1', 'host:lent', { tools: {}, at: new Date().toISOString(), lender: 'app-b' });
    await hourly.call('host:lent', 'peek').done;
    await hourly.call('host:lent', 'peek').done;
    await assert.rejects(hourly.call('host:lent', 'peek').done, (e: { code?: string; retryAfterMs?: number }) => e.code === 'rate_limited' && (e.retryAfterMs ?? 0) > 0);
  });

  it('counts are written in batches, and at once as the service stops', async () => {
    const { service, call, nextAsk, dir } = setup([], { usageFlushMs: 60_000 });
    const go = call('notes', 'list_notes');
    service.answer({ ask: (await nextAsk(1)).ask, allow: true });
    await go.done;
    await call('notes', 'list_notes').done;
    const file = join(dir, 'connector-usage.json');
    assert.equal(existsSync(file), false, 'not written per call');
    assert.equal(service.usage('a1')[0]!.calls, 2, 'read from memory meanwhile');
    service.flushUsage();
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).artifacts.a1.notes.list_notes.calls, 2);
  });

  it('a lent server: the permission names its lender; another app lending the same name asks again', async () => {
    const lender = (harness: string, title: string): McpHostAdapter => ({
      harness,
      title,
      key: harness,
      listTools: async () => ({ servers: [{ server: 'lent', tools: [{ name: 'peek', annotations: { readOnlyHint: true } }] }] }),
      callTool: async () => ({ content: [{ type: 'text', text: harness }] }),
    });
    const hosts = [lender('app-b', 'App B')];
    const { service, call, nextAsk, grants } = setup(hosts);
    const go = call('host:lent', 'peek');
    const ask = await nextAsk(1);
    assert.equal(ask.lender, 'App B');
    service.answer({ ask: ask.ask, allow: true });
    await go.done;
    assert.equal(grants.read().artifacts?.a1?.mcp?.['host:lent']?.lender, 'app-b');
    assert.equal(grants.read().artifacts?.a1?.mcp?.['host:lent']?.lenderTitle, 'App B');
    await call('host:lent', 'peek').done;
    // The owner's app is gone; another lends a server of the same name.
    hosts.splice(0, 1, lender('app-c', 'App C'));
    service.hostsChanged();
    const again = call('host:lent', 'peek');
    const ask2 = await nextAsk(2);
    assert.equal(ask2.lender, 'App C');
    service.answer({ ask: ask2.ask, allow: true });
    assert.equal((await again.done).result.content[0]!.text, 'app-c');
    assert.equal(grants.read().artifacts?.a1?.mcp?.['host:lent']?.lender, 'app-c');
  });

  it('a lent listing is kept per artifact: one artifact never reads another’s', async () => {
    const lists: string[] = [];
    const host: McpHostAdapter = {
      harness: 'app-b',
      key: 'conn-1',
      listTools: async ({ artifactId }) => {
        lists.push(artifactId ?? '');
        return { servers: [{ server: 'lent', tools: [{ name: 'peek', annotations: { readOnlyHint: true } }] }] };
      },
      callTool: async () => ({ content: [] }),
    };
    const { service, grants } = setup([host]);
    for (const id of ['a1', 'a2']) grants.setMcp(id, 'host:lent', { tools: {}, at: new Date().toISOString(), lender: 'app-b' });
    await service.tools(artifact(), 'host:lent');
    await service.tools(artifact({ id: 'a2' }), 'host:lent');
    await service.tools(artifact(), 'host:lent');
    assert.deepEqual(lists, ['a1', 'a2']);
  });

  it('a watch never asks: consent_required before the grant, approval_required for a write', async () => {
    const { service, call, nextAsk, asks } = setup();
    await assert.rejects(call('notes', 'tick', {}, { watch: true }).done, codeOf('consent_required'));
    assert.equal(asks().length, 0);
    const go = call('notes', 'tick');
    service.answer({ ask: (await nextAsk(1)).ask, allow: true });
    await go.done;
    const watched = await call('notes', 'tick', {}, { watch: true }).done;
    assert.equal(watched.readOnly, true);
    await assert.rejects(call('notes', 'add_note', { text: 'x' }, { watch: true }).done, codeOf('approval_required'));
    assert.equal(asks().length, 1);
  });

  it('a tool error is a result with isError, and counted as an error; counts carry no arguments', async () => {
    const { service, call, nextAsk } = setup();
    const go = call('notes', 'broken');
    service.answer({ ask: (await nextAsk(1)).ask, allow: true });
    const out = await go.done;
    assert.equal(out.result.isError, true);
    await call('notes', 'list_notes').done;
    const usage = service.usage('a1');
    const broken = usage.find((u) => u.tool === 'broken')!;
    assert.equal(broken.calls, 1);
    assert.equal(broken.errors, 1);
    assert.equal(usage.find((u) => u.tool === 'list_notes')!.errors, 0);
    assert.deepEqual(Object.keys(broken).sort(), ['artifactId', 'calls', 'errors', 'last', 'server', 'tool']);
  });

  it('cancelling a waiting call drops its question', async () => {
    const { service, call, nextAsk, events } = setup();
    const abort = new AbortController();
    const waiting = call('notes', 'list_notes', {}, {}, abort.signal);
    await nextAsk(1);
    abort.abort();
    await assert.rejects(waiting.done, codeOf('cancelled'));
    assert.equal(service.pending().length, 0);
    assert.ok(events.some((e) => e.type === 'mcp/answered' && !e.allowed));
  });

  it('revoking the connector asks again on the next call', async () => {
    const { service, call, nextAsk } = setup();
    const go = call('notes', 'list_notes');
    service.answer({ ask: (await nextAsk(1)).ask, allow: true });
    await go.done;
    assert.equal(service.revoke({ scope: 'artifact', artifactId: 'a1', server: 'notes' }), true);
    const again = call('notes', 'list_notes');
    const ask = await nextAsk(2);
    assert.equal(ask.confirm, undefined);
    service.answer({ ask: ask.ask, allow: true });
    await again.done;
    assert.throws(() => service.revoke({ scope: 'type', artifactId: 'a1', server: 'notes' }), codeOf('invalid_argument'));
  });

  it('host: servers go to the adapter that lends them, the owner’s app first; none is server_not_connected', async () => {
    const seen: string[] = [];
    const adapter = (harness: string, result: PageMcpToolResult | Error): McpHostAdapter => ({
      harness,
      key: harness,
      listTools: async () => ({ servers: [{ server: 'lent', tools: [{ name: 'peek', annotations: { readOnlyHint: true } }, { name: 'poke' }] }] }),
      callTool: async (params) => {
        seen.push(`${harness}:${params.server}:${params.tool}`);
        if (result instanceof Error) throw result;
        return result;
      },
    });
    const { service, call, nextAsk } = setup([adapter('app-a', { content: [{ type: 'text', text: 'a' }] }), adapter('app-b', { content: [{ type: 'text', text: 'b' }], structuredContent: { from: 'b' } })]);
    const go = call('host:lent', 'peek');
    const ask = await nextAsk(1);
    assert.equal(ask.host, true);
    service.answer({ ask: ask.ask, allow: true });
    assert.deepEqual((await go.done).result.structuredContent, { from: 'b' });
    assert.deepEqual(seen, ['app-b:lent:peek']);
    const listed = await service.tools(artifact(), 'host:lent');
    assert.equal(listed.servers[0]!.kind, 'host');

    const none = setup([]);
    await assert.rejects(none.call('host:lent', 'peek').done, codeOf('server_not_connected'));

    const limited = setup([adapter('app-b', Object.assign(new Error('slow down'), { data: { code: 'rate_limited', retryAfterMs: 1234 } }))]);
    const g = limited.call('host:lent', 'peek');
    limited.service.answer({ ask: (await limited.nextAsk(1)).ask, allow: true });
    await assert.rejects(g.done, (error: { code?: string; retryAfterMs?: number }) => error.code === 'rate_limited' && error.retryAfterMs === 1234);
  });

  it('hostsChanged: the listing of an adapter that went away is dropped at once', async () => {
    let listed = 0;
    const lender = (): McpHostAdapter => ({
      harness: 'app-b',
      key: 'conn-1',
      listTools: async () => {
        listed++;
        return { servers: [{ server: 'lent', tools: [{ name: 'peek', annotations: { readOnlyHint: true } }] }] };
      },
      callTool: async () => ({ content: [] }),
    });
    const hosts: McpHostAdapter[] = [lender()];
    const { service, grants } = setup(hosts);
    grants.setMcp('a1', 'host:lent', { tools: {}, at: new Date().toISOString(), lender: 'app-b' });
    await service.tools(artifact(), 'host:lent');
    await service.tools(artifact(), 'host:lent');
    assert.equal(listed, 1, 'kept while the adapter is there');
    service.hostsChanged();
    await service.tools(artifact(), 'host:lent');
    assert.equal(listed, 1, 'a change that keeps the adapter keeps its listing');
    hosts.length = 0;
    service.hostsChanged();
    hosts.push(lender());
    await service.tools(artifact(), 'host:lent');
    assert.equal(listed, 2, 'listed again after it went away');
  });

  it('a media binding checks the general listing of each connected app without starting a lookup', async (t) => {
    t.mock.timers.enable({ apis: ['Date'] });
    let listed = 0;
    const hosts: McpHostAdapter[] = [{
      harness: 'app-b',
      key: 'conn-1',
      listTools: async ({ artifactId }) => {
        listed++;
        return { servers: [{ server: artifactId ? 'lent' : 'other', tools: [{ name: 'peek' }] }] };
      },
      callTool: async () => ({ content: [] }),
    }];
    const { service } = setup(hosts);
    await service.boundTools('host:lent', artifact());
    assert.equal(service.boundProblem('host:lent'), null);
    await service.boundTools('host:other');
    assert.match(service.boundProblem('host:lent') ?? '', /host:lent/);
    assert.equal(service.boundProblem('host:other'), null);
    t.mock.timers.tick(60_001);
    assert.match(service.boundProblem('host:lent', 'status') ?? '', /host:lent/, 'expiry alone does not make a missing server appear in Settings');
    assert.equal(service.boundProblem('host:lent'), null);
    assert.equal(listed, 2);
  });

  it('forget drops an artifact’s questions and counts', async () => {
    const { service, call, nextAsk } = setup();
    const go = call('notes', 'list_notes');
    service.answer({ ask: (await nextAsk(1)).ask, allow: true });
    await go.done;
    const waiting = call('notes', 'add_note', { text: 'x' });
    await nextAsk(2);
    service.forget('a1');
    await assert.rejects(waiting.done, codeOf('not_granted'));
    assert.deepEqual(service.usage('a1'), []);
  });
});

describe('mcpPublishCheck', () => {
  it('refuses a bad shape, notes mcp:true and connectors not set up (never host: ones)', () => {
    assert.match(mcpPublishCheck({ mcp: { servers: [{ server: 'notes', tools: [] }] } }).problem ?? '', /tools/);
    assert.match(mcpPublishCheck({ mcp: true }).notes[0]!, /server_not_connected/);
    const check = mcpPublishCheck(DECLARED, () => []);
    assert.equal(check.problem, null);
    assert.match(check.notes[0]!, /notes is not set up/);
    assert.doesNotMatch(check.notes[0]!, /host:lent/);
    assert.deepEqual(mcpPublishCheck(DECLARED, () => ['notes']).notes, []);
    assert.deepEqual(mcpPublishCheck({}).notes, []);
  });
});

describe('PageMcpService.boundCall (a media source)', () => {
  it("a connector's call is given the source's time, at most 10 minutes; a lent server's goes to its app, which keeps its own limit", async () => {
    const lentCalls: string[] = [];
    const host: McpHostAdapter = {
      harness: 'app-b',
      key: 'conn-1',
      listTools: async () => ({ servers: [{ server: 'lent', tools: [{ name: 'peek' }] }] }),
      callTool: async (params) => {
        lentCalls.push(Object.keys(params).sort().join(','));
        return { content: [] };
      },
    };
    const { service } = setup([host]);
    const given: Array<number | undefined> = [];
    (service.connectors as unknown as { callTool: (...args: unknown[]) => Promise<unknown> }).callTool = async (_server, _tool, _args, control) => {
      given.push((control as { timeoutMs?: number }).timeoutMs);
      return { content: [] };
    };
    const signal = new AbortController().signal;
    await service.boundCall('notes', 'list_notes', {}, { signal, timeoutMs: 1_800_000 });
    await service.boundCall('notes', 'list_notes', {}, { signal, timeoutMs: 5000 });
    assert.deepEqual(given, [600_000, 5000]);
    await service.boundCall('host:lent', 'peek', {}, { artifact: { id: 'a1', ownerHarness: 'app-b' }, signal, timeoutMs: 1_800_000 });
    assert.deepEqual(lentCalls, ['arguments,artifactId,id,server,tool'], 'no time is handed to the app: HARNESS_MCP_CALL_TIMEOUT_MS is its limit');
  });
});
