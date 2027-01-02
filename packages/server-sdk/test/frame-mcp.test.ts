/**
 * `mcp` on frame-host's side (mcp-relay.ts): what is refused before the daemon is asked (shape, declaration, an old
 * broker generation, a snapshot's view, a host without the service), and the relay of the daemon's NDJSON stream.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FRAME_MCP_ROUTES, type TypeApiMcpPageCallRequest } from '@openartifactsai/protocol';
import type { FrameViewer } from '../src/frame/env.ts';
import { FrameMcp, checkMcpCall, mcpServed, relayMcp, type FrameMcpContext, type FrameMcpService } from '../src/frame/mcp-relay.ts';

const DECLARED = { mcp: { servers: [{ server: 'notes', tools: ['list_notes', 'add_note'] }] } };
const viewer = {} as FrameViewer;
const enc = new TextEncoder();

async function lines(stream: AsyncIterable<Uint8Array>): Promise<Array<Record<string, unknown>>> {
  let text = '';
  for await (const chunk of stream) text += new TextDecoder().decode(chunk);
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function service(chunks: string[] | Error, seen: TypeApiMcpPageCallRequest[] = []): FrameMcpService {
  return {
    start: async (body) => {
      seen.push(body);
      if (chunks instanceof Error) throw chunks;
      return (async function* () {
        for (const c of chunks) yield enc.encode(c);
      })();
    },
    tools: async (body) => ({ servers: [{ server: body.server ?? 'notes', kind: 'connector', authStatus: 'unknown', tools: [{ name: 'list_notes' }] }] }),
    describe: async () => ({ name: 'list_notes', inputSchema: { type: 'object' } }),
    state: async () => ({ servers: { notes: 'prompt' } }),
  };
}

function core(over: Partial<FrameMcpContext> = {}, svc: FrameMcpService | undefined = service([])): FrameMcp {
  return new FrameMcp({
    id: () => 'art_1',
    service: () => svc,
    capabilities: () => DECLARED,
    stub: () => undefined,
    granted: () => true,
    disabled: () => false,
    brokerGen: () => 3,
    validClient: (c) => c === 'client01',
    log: () => undefined,
    ...over,
  });
}

describe('mcp on frame-host', () => {
  it('checkMcpCall: names, input and the declaration', () => {
    assert.equal((checkMcpCall({ server: 'notes', tool: 'secret' }, [{ server: 'notes', tools: ['list_notes'] }]) as { code: string }).code, 'not_in_manifest');
    assert.equal((checkMcpCall({ server: 'no spaces', tool: 'x' }, []) as { code: string }).code, 'bad_request');
    assert.equal((checkMcpCall({ server: 'notes', tool: 'list_notes', input: [1] }, [{ server: 'notes', tools: ['list_notes'] }]) as { code: string }).code, 'bad_request');
    assert.deepEqual(checkMcpCall({ server: 'notes', tool: 'list_notes', watch: true }, [{ server: 'notes', tools: ['list_notes'] }]), { server: 'notes', tool: 'list_notes', input: {}, watch: true });
  });

  it('served only with a service and a declaration that names tools', () => {
    assert.equal(mcpServed(service([]), DECLARED), true);
    assert.equal(mcpServed(undefined, DECLARED), false);
    assert.equal(mcpServed(service([]), { mcp: true }), false);
  });

  it('refuses before the daemon: old generation, snapshot, no service, stub, bad client', () => {
    const body = { server: 'notes', tool: 'list_notes', client: 'client01', brokerGen: 3 };
    assert.deepEqual(core().call(body, viewer), { id: 'art_1', view: 'client01', server: 'notes', tool: 'list_notes', input: {} });
    assert.equal((core().call({ ...body, brokerGen: 2 }, viewer) as { code: string }).code, 'capability_removed');
    assert.equal((core({ disabled: () => true }).call(body, viewer) as { code: string }).code, 'capability_disabled');
    assert.equal((core({ service: () => undefined }).call(body, viewer) as { code: string }).code, 'server_not_connected');
    assert.equal((core({ stub: () => 'server_not_connected' }).call(body, viewer) as { code: string }).code, 'server_not_connected');
    assert.equal((core({ granted: () => false }).call(body, viewer) as { code: string }).code, 'not_granted');
    assert.equal((core().call({ ...body, client: 'x' }, viewer) as { code: string }).code, 'bad_request');
  });

  it('relays the stream up to done, and says upstream_error when it breaks off or cannot start', async () => {
    const request = { id: 'a', view: 'v', server: 'notes', tool: 'list_notes' };
    const done = await lines(relayMcp(service(['{"t":"wait"}\n{"t":"do', 'ne","result":{"content":[]},"payload":null,"readOnly":true}\n{"t":"wait"}\n']), request, new AbortController().signal, () => undefined));
    assert.deepEqual(done.map((e) => e.t), ['wait', 'done']);
    const cut = await lines(relayMcp(service(['{"t":"wait"}\n']), request, new AbortController().signal, () => undefined));
    assert.deepEqual(cut.map((e) => [e.t, e.code]), [['wait', undefined], ['error', 'upstream_error']]);
    const failed = await lines(relayMcp(service(new Error('refused')), request, new AbortController().signal, () => undefined));
    assert.equal(failed[0]!.code, 'upstream_error');
  });

  it('tools, describe and state answer {result} or {error}', async () => {
    const mcp = core();
    const q = new URLSearchParams({ client: 'client01' });
    assert.deepEqual(await mcp.answer(FRAME_MCP_ROUTES.state, {}, q, viewer), { result: { servers: { notes: 'prompt' } } });
    const tools = (await mcp.answer(FRAME_MCP_ROUTES.tools, { client: 'client01' }, q, viewer)) as { result: { servers: unknown[] } };
    assert.equal(tools.result.servers.length, 1);
    const undeclared = (await mcp.answer(FRAME_MCP_ROUTES.describe, { client: 'client01', server: 'notes', tool: 'secret' }, q, viewer)) as { error: { code: string } };
    assert.equal(undeclared.error.code, 'not_in_manifest');
    // An app's page and its resources, where the service has them.
    const app = { client: 'client01', server: 'notes', tool: 'list_notes' };
    assert.equal(((await mcp.answer(FRAME_MCP_ROUTES.app, app, q, viewer)) as { error: { code: string } }).error.code, 'server_not_connected');
    const asked: unknown[] = [];
    const page = { contents: [{ uri: 'ui://notes' }], notForApps: [] };
    const withApps = core({}, { ...service([]), app: async (body) => (asked.push(body), page) });
    assert.deepEqual(await withApps.answer(FRAME_MCP_ROUTES.app, app, q, viewer), { result: page });
    await withApps.answer(FRAME_MCP_ROUTES.app, { ...app, uri: 'ui://other' }, q, viewer);
    assert.deepEqual(asked, [{ id: 'art_1', view: 'client01', server: 'notes', tool: 'list_notes' }, { id: 'art_1', view: 'client01', server: 'notes', tool: 'list_notes', uri: 'ui://other' }]);
    assert.equal(((await withApps.answer(FRAME_MCP_ROUTES.app, { ...app, tool: 'secret' }, q, viewer)) as { error: { code: string } }).error.code, 'not_in_manifest');
    // A snapshot's view may read the state, nothing else.
    const snap = core({ disabled: () => true });
    assert.ok('result' in (await snap.answer(FRAME_MCP_ROUTES.state, {}, q, viewer)));
    assert.equal(((await snap.answer(FRAME_MCP_ROUTES.tools, { client: 'client01' }, q, viewer)) as { error: { code: string } }).error.code, 'capability_disabled');
  });
});
