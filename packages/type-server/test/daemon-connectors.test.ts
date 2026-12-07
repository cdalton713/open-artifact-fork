/**
 * A type server with a daemon reaches the connectors through it (`DaemonConnectors`): calls and listings go to the
 * Type API, its failures keep their connector codes, and a daemon without the routes (`not_found`) hands everything
 * to the server's own host from then on.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DaemonConnectors, daemonMcpApiOf, type DaemonMcpApi } from '@openartifactsai/server-sdk/connectors/daemon';
import type { ConnectorsHost } from '@openartifactsai/server-sdk/connectors';

const failure = (code: string, message = code) => Object.assign(new Error(message), { code });

function own(): { host: ConnectorsHost; calls: string[] } {
  const calls: string[] = [];
  const host = {
    file: '/x/connectors.json',
    listTools: async (server?: string) => (calls.push(`list:${server ?? '*'}`), [{ server: 'own', kind: 'connector', authStatus: 'connected', tools: [] }]),
    callTool: async (server: string, tool: string) => (calls.push(`call:${server}:${tool}`), { content: [{ type: 'text', text: 'own' }] }),
    close: async () => undefined,
  } as unknown as ConnectorsHost;
  return { host, calls };
}

describe('DaemonConnectors', () => {
  it('only a connected Type API client with both calls is used', () => {
    const api = { mcpTools: async () => ({ servers: [] }), mcpCall: async () => ({}) };
    assert.equal(daemonMcpApiOf(api), api);
    assert.equal(daemonMcpApiOf({ ...api, available: false }), null);
    assert.equal(daemonMcpApiOf({ mcpTools: api.mcpTools }), null);
    assert.equal(daemonMcpApiOf(null), null);
  });

  it('forwards listings and calls to the daemon, with the timeout', async () => {
    const seen: unknown[] = [];
    const api: DaemonMcpApi = {
      mcpTools: async (server) => (seen.push(['tools', server]), { servers: [{ server: 'sales', kind: 'connector', authStatus: 'connected', tools: [{ name: 'run_sql' }] }] }) as never,
      mcpCall: async (body) => (seen.push(['call', body]), { content: [{ type: 'text', text: 'daemon' }] }),
    };
    const fallback = own();
    const connectors = new DaemonConnectors(api, () => fallback.host);
    assert.equal((await connectors.listTools('sales'))[0]!.server, 'sales');
    const out = await connectors.callTool('sales', 'run_sql', { q: 1 }, { timeoutMs: 5000 });
    assert.equal((out.content[0] as { text: string }).text, 'daemon');
    assert.deepEqual(seen, [['tools', 'sales'], ['call', { server: 'sales', tool: 'run_sql', args: { q: 1 }, timeoutMs: 5000 }]]);
    assert.deepEqual(fallback.calls, []);
  });

  it('keeps connector codes; anything else is a retryable upstream_error', async () => {
    const api: DaemonMcpApi = {
      mcpTools: async () => {
        throw failure('needs_reauth');
      },
      mcpCall: async () => {
        throw failure('daemon_failed', 'socket hang up');
      },
    };
    const connectors = new DaemonConnectors(api, () => own().host);
    await assert.rejects(connectors.listTools(), (error: { code: string }) => error.code === 'needs_reauth');
    await assert.rejects(connectors.callTool('s', 't', {}), (error: { code: string; retryable: boolean }) => error.code === 'upstream_error' && error.retryable === true);
  });

  it('a daemon without the routes: the own host, from then on', async () => {
    let asked = 0;
    const api: DaemonMcpApi = {
      mcpTools: async () => {
        asked++;
        throw failure('not_found');
      },
      mcpCall: async () => {
        asked++;
        throw failure('not_found');
      },
    };
    const fallback = own();
    const connectors = new DaemonConnectors(api, () => fallback.host);
    assert.equal((await connectors.listTools())[0]!.server, 'own');
    await connectors.callTool('s', 't', {});
    assert.equal(asked, 1);
    assert.deepEqual(fallback.calls, ['list:*', 'call:s:t']);
  });
});
