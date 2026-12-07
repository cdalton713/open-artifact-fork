/**
 * The inner shell's `mcp` (client/mcp-shell.ts), run with a fake `window`, `document` and `fetch`: identical calls of a
 * tool `listTools` or `describeTool` showed as read-only are one call from the first, and `invalidate` during a watch's
 * poll polls once more after it.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { McpShellHost, McpShellModule } from '../src/frame/client/mcp-shell.ts';

type Reply = { result?: unknown; error?: unknown };

interface Pending {
  body: Record<string, unknown>;
  finish(line: Record<string, unknown>): void;
}

let loads = 0;

/** Loads a fresh copy of the script against fakes; `calls` are the `mcp/call` requests not answered yet. */
async function load(tools: Record<string, unknown>) {
  const calls: Pending[] = [];
  let made = 0;
  const g = globalThis as Record<string, unknown>;
  let mod: McpShellModule | null = null;
  const host: McpShellHost = { client: 'client01', gen: () => 1, api: (name) => `http://frame.test/api/frame/${name}`, toPage: () => undefined, ask: () => undefined };
  g.window = { __openArtifactsMcpShell: (factory: (h: McpShellHost) => McpShellModule) => void (mod = factory(host)) };
  g.document = { visibilityState: 'visible', addEventListener: () => undefined };
  const realFetch = globalThis.fetch;
  g.fetch = async (url: string, init?: { body?: string }) => {
    const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (url.endsWith('/mcp/call')) {
      made++;
      let push!: (line: Record<string, unknown>) => void;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          push = (line) => {
            controller.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`));
            controller.close();
          };
        },
      });
      calls.push({ body, finish: (line) => push(line) });
      return new Response(stream, { status: 200 });
    }
    if (url.includes('/mcp/tools')) return Response.json({ result: tools });
    if (url.includes('/mcp/describe')) {
      const server = (tools as { servers: Array<{ server: string; tools: Array<{ name: string }> }> }).servers.find((s) => s.server === body.server);
      return Response.json({ result: { ...server?.tools.find((t) => t.name === body.tool), inputSchema: { type: 'object' } } });
    }
    return Response.json({ error: { code: 'bad_request', message: url } });
  };
  await import(`../src/frame/client/mcp-shell.ts?copy=${++loads}`);
  assert.ok(mod, 'the script registered');
  const m = mod as McpShellModule;
  const ask = (id: string, method: string, args: unknown[]): Promise<Reply> => new Promise((resolve) => m.answer({ id, method, args }, resolve));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  return { m, ask, calls, made: () => made, settle, restore: () => (g.fetch = realFetch) };
}

const done = (readOnly: boolean, text = 'ok') => ({ t: 'done', result: { content: [{ type: 'text', text }] }, payload: text, readOnly });

const TOOLS = {
  servers: [
    { server: 'notes', kind: 'connector', authStatus: 'connected', tools: [{ name: 'list_notes', annotations: { readOnlyHint: true } }, { name: 'add_note' }] },
    { server: 'later', kind: 'connector', authStatus: 'unknown', tools: [{ name: 'peek' }] },
  ],
};

describe('mcp-shell', () => {
  it('identical calls at once are one call when listTools showed the tool read-only; never for a tool that may write', async () => {
    const s = await load(TOOLS);
    try {
      await s.ask('l', 'listTools', []);
      const a = s.ask('c1', 'callTool', ['notes', 'list_notes', { q: 1 }]);
      const b = s.ask('c2', 'callTool', ['notes', 'list_notes', { q: 1 }]);
      await s.settle();
      assert.equal(s.made(), 1, 'one call for both');
      s.calls[0]!.finish(done(true, 'shared'));
      assert.deepEqual([((await a).result as { payload: unknown }).payload, ((await b).result as { payload: unknown }).payload], ['shared', 'shared']);

      void s.ask('w1', 'callTool', ['notes', 'add_note', { text: 'x' }]);
      void s.ask('w2', 'callTool', ['notes', 'add_note', { text: 'x' }]);
      await s.settle();
      assert.equal(s.made(), 3, 'a tool not marked read-only is never shared');

      // A connector not allowed yet lists names only: nothing is learnt from it.
      void s.ask('p1', 'callTool', ['later', 'peek', {}]);
      void s.ask('p2', 'callTool', ['later', 'peek', {}]);
      await s.settle();
      assert.equal(s.made(), 5);
    } finally {
      s.m.drop();
      s.restore();
    }
  });

  it('describeTool teaches the same', async () => {
    const s = await load(TOOLS);
    try {
      await s.ask('d', 'describeTool', ['notes', 'list_notes']);
      void s.ask('c1', 'callTool', ['notes', 'list_notes', {}]);
      void s.ask('c2', 'callTool', ['notes', 'list_notes', {}]);
      await s.settle();
      assert.equal(s.made(), 1);
    } finally {
      s.m.drop();
      s.restore();
    }
  });

  it('invalidate during a watch poll polls once more right after it', async () => {
    const s = await load(TOOLS);
    try {
      await s.ask('w', 'watch', ['watch-1', 'notes', 'list_notes', {}, { refetchInterval: 60_000 }]);
      await s.settle();
      assert.equal(s.made(), 1, 'the first poll runs');
      await s.ask('i', 'invalidate', ['notes']);
      await s.settle();
      assert.equal(s.made(), 1, 'not a second call while one is under way');
      s.calls[0]!.finish(done(true, 'before'));
      await s.settle();
      assert.equal(s.made(), 2, 'one more poll after it');
      assert.equal(s.calls[1]!.body.watch, true);
      s.calls[1]!.finish(done(true, 'after'));
      await s.settle();
      assert.equal(s.made(), 2, 'and no more until its interval');
    } finally {
      s.m.drop();
      s.restore();
    }
  });
});
