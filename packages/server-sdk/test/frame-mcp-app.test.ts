/**
 * A connector tool's app in a page (client/mcp-app.ts): the document it runs as and its policy, and what it asks of the
 * page and hears from it, against a fake frame and window.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { appDocument, appPolicy, runApp, type AppConnector } from '../src/frame/client/mcp-app.ts';

const PAGE = { mimeType: 'text/html;profile=mcp-app', text: '<p>Board</p>' };

describe("the document of a connector tool's app", () => {
  it('loads and connects only where its connector says, over https and wss', () => {
    const policy = appPolicy({ connectDomains: ['https://api.example.com', 'wss://live.example.com', 'http://plain.example.com'], resourceDomains: ['https://*.example.com', "https://x.test; script-src *", 7] });
    assert.match(policy, /default-src 'none'; script-src 'unsafe-inline' blob: https:\/\/\*\.example\.com;/);
    assert.match(policy, /img-src data: blob: https:\/\/\*\.example\.com;/);
    assert.match(policy, /connect-src https:\/\/api\.example\.com wss:\/\/live\.example\.com;/);
    assert.match(appPolicy(undefined), /connect-src 'none'/);
  });

  it('is the one page of the resource, as text or base64, under its policy', () => {
    const html = appDocument([{ ...PAGE, _meta: { ui: { csp: { resourceDomains: ['https://cdn.example.com'] } } } }]);
    assert.match(html!, /^<!doctype html><meta http-equiv="Content-Security-Policy" content="[^"]*https:\/\/cdn\.example\.com[^"]*"><base target="_blank"><p>Board<\/p>$/);
    assert.ok(appDocument([{ mimeType: 'text/html+mcp', blob: Buffer.from('<p>Caf\u00e9</p>').toString('base64') }])!.endsWith('<p>Caf\u00e9</p>'));
    for (const contents of [[], [PAGE, PAGE], [{ ...PAGE, mimeType: 'text/html' }], [{ mimeType: PAGE.mimeType }], [{ mimeType: PAGE.mimeType, blob: '%' }]]) assert.equal(appDocument(contents), null);
  });
});

describe("a connector tool's app in the page", () => {
  type Said = Record<string, unknown>;
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  let listeners: Set<(ev: unknown) => void>;
  beforeEach(() => {
    listeners = new Set();
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    Object.assign(globalThis, {
      window: {
        addEventListener: (_type: string, fn: (ev: unknown) => void) => listeners.add(fn),
        removeEventListener: (_type: string, fn: (ev: unknown) => void) => listeners.delete(fn),
      },
    });
  });
  afterEach(() => {
    mock.timers.reset();
    Reflect.deleteProperty(globalThis, 'window');
  });

  async function open(connector: Partial<AppConnector> = {}) {
    const said: Said[] = [];
    const seen: string[] = [];
    const calls: unknown[] = [];
    const contentWindow = { postMessage: (message: Said) => void said.push(message) };
    let onLoad = (): void => undefined;
    let scheme: 'light' | 'dark' = 'light';
    const app = runApp(
      'show_board',
      { of: 'team' },
      {
        call: async (tool, input) => (calls.push([tool, input]), { content: [], structuredContent: { tool } }),
        resource: async (uri) => ({ contents: uri ? [{ uri, text: 'names' }] : [PAGE], notForApps: ['forget'] }),
        ...connector,
      },
      {
        draw: () => (seen.push('draw'), { contentWindow, addEventListener: (_type: string, fn: () => void) => void (onLoad = fn) } as never),
        scheme: () => scheme,
        live: () => seen.push('live'),
        height: (px) => seen.push(`height ${px}`),
        open: (url) => seen.push(`open ${url}`),
        failed: (error) => seen.push(`failed: ${error instanceof Error ? error.message : JSON.stringify(error)}`),
      },
    );
    await settle();
    const hear = async (data: Said, source: unknown = contentWindow): Promise<void> => {
      for (const fn of [...listeners]) fn({ source, data: { jsonrpc: '2.0', ...data } });
      await settle();
    };
    const ask = async (method: string, params: Said = {}): Promise<unknown> => {
      await hear({ id: 7, method, params });
      const { result, error } = said.pop()!;
      return error ?? result;
    };
    return { app, said, seen, calls, hear, ask, load: () => onLoad(), dark: () => void (scheme = 'dark') };
  }

  it('calls the tool once, and hands over its input and answer when the app has started', async () => {
    const t = await open();
    const host = (await t.ask('ui/initialize')) as { protocolVersion: string; hostContext: Said; hostCapabilities: Said };
    assert.equal(host.protocolVersion, '2026-01-26');
    assert.equal(host.hostContext.theme, 'light');
    assert.deepEqual(host.hostContext.availableDisplayModes, ['inline']);
    assert.deepEqual(host.hostCapabilities, { openLinks: {}, serverTools: {}, serverResources: {} });
    assert.deepEqual(t.seen, ['draw']);
    await t.hear({ method: 'ui/notifications/size-changed', params: { height: 260 } });
    await t.hear({ method: 'ui/notifications/initialized' });
    await t.hear({ method: 'ui/notifications/initialized' });
    assert.deepEqual(t.seen, ['draw', 'height 260', 'live']);
    assert.deepEqual(t.calls, [['show_board', { of: 'team' }]]);
    assert.deepEqual(t.said.map(({ method, params }) => [method, params]), [
      ['ui/notifications/tool-input', { arguments: { of: 'team' } }],
      ['ui/notifications/tool-result', { content: [], structuredContent: { tool: 'show_board' } }],
    ]);
    t.dark();
    t.app.schemeChanged();
    assert.deepEqual(t.said.at(-1), { jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'dark' } });
  });

  it('answers what an app asks: tools of the connector but those not for apps, its resources, a link in ten seconds', async () => {
    const t = await open();
    assert.deepEqual(await t.ask('ping'), {});
    assert.deepEqual(await t.ask('ui/request-display-mode', { mode: 'fullscreen' }), { mode: 'inline' });
    assert.deepEqual(await t.ask('tools/call', { name: 'count', arguments: { a: 1 } }), { content: [], structuredContent: { tool: 'count' } });
    assert.deepEqual(t.calls.at(-1), ['count', { a: 1 }]);
    assert.deepEqual(await t.ask('tools/call', { name: 'forget' }), { code: -32000, message: "apps can't call this tool" });
    assert.deepEqual(await t.ask('resources/read', { uri: 'ui://board/names' }), { contents: [{ uri: 'ui://board/names', text: 'names' }] });
    assert.deepEqual(await t.ask('sampling/createMessage'), { code: -32601, message: 'Method not found' });
    for (const url of ['javascript:alert(1)', 'https://example.com/a', 'https://example.com/b']) assert.deepEqual(await t.ask('ui/open-link', { url }), {});
    mock.timers.tick(10_000);
    await t.ask('ui/open-link', { url: 'https://example.com/c' });
    assert.deepEqual(t.seen, ['draw', 'open https://example.com/a', 'open https://example.com/c']);
    await t.hear({ method: 'ui/notifications/initialized' }, {});
    assert.ok(!t.seen.includes('live'), 'another window is not the app');
  });

  it('waits for the person to allow the connector before it reads the page', async () => {
    let allow = (): void => undefined;
    let reads = 0;
    const allowed = new Promise<Record<string, unknown>>((resolve) => (allow = () => resolve({ content: [] })));
    const t = await open({
      call: () => allowed,
      resource: async () => {
        if (reads++ === 0) throw { code: 'consent_required' };
        return { contents: [PAGE], notForApps: [] };
      },
    });
    assert.deepEqual([reads, t.seen], [1, []]);
    allow();
    await settle();
    assert.deepEqual([reads, t.seen], [2, ['draw']]);
  });

  it('fails once: refused, without a page, not started in 30 seconds, or gone to another page', async () => {
    const refused = await open({ call: () => Promise.reject({ code: 'not_granted' }), resource: () => Promise.reject({ code: 'consent_required' }) });
    assert.deepEqual(refused.seen, ['failed: {"code":"not_granted"}']);
    assert.match((await open({ resource: async () => ({ contents: [], notForApps: [] }) })).seen.join(), /^failed: show_board has no app/);

    const slow = await open();
    mock.timers.tick(29_999);
    assert.deepEqual(slow.seen, ['draw']);
    mock.timers.tick(1);
    assert.match(slow.seen.at(-1)!, /did not start in 30 seconds/);
    assert.equal(listeners.size, 0);

    const left = await open();
    left.load();
    left.load();
    left.load();
    assert.deepEqual(left.seen.map((line) => line.split(':')[0]), ['draw', 'failed']);

    const closed = await open();
    closed.app.close();
    mock.timers.tick(60_000);
    assert.deepEqual(closed.seen, ['draw']);
  });
});
