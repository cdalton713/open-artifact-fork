import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import type { McpMessage } from '@openartifactsai/protocol';
import { handleMcp, previewBridgeReply, uiFromRequest, uiHeaders } from '../src/mcp.ts';
import { MCP_APP_EXTENSION, MCP_APP_MIME, MCP_APP_NOTE, SHOW_TOOL, VIEW_URI, clientAppMode, type McpAppMode } from '../src/mcp-app.ts';
import { FIRST_PREVIEW_META, FIRST_PREVIEW_MS, LEGACY_COPILOT_URI, PREVIEW_NOTE, PREVIEW_VIEW, type PreviewRequest } from '../src/mcp-preview.ts';

const capabilities = { extensions: { [MCP_APP_EXTENSION]: { mimeTypes: [MCP_APP_MIME, 'text/html+skybridge'] } } };
const desktops = [
  { name: 'github/autopilot', version: '1.8.0' },
  { name: 'codex-mcp-client', title: 'Codex', version: '0.178.0-alpha.5' },
  { name: 'claude-ai', version: '0.1.0' },
  { name: 'local-agent-mode-Open Artifacts', version: '1.0.0' },
  { name: 'claude-code', title: 'Claude Code', version: '2.1.355' },
  { name: 'opencode', version: '2.5.1' },
];
/** Claude Desktop's chat shares Claude Code's `--harness`, not its name: its card still follows the artifact. */
const modeOf = (info: { name: string }) => (info.name === 'claude-code' ? 'preview-checked' : 'preview');
const url = 'open-artifacts://artifact/art_example';
const image = 'data:image/jpeg;base64,AQ==';

function client(ui: McpAppMode, picture = async (request: PreviewRequest): Promise<Record<string, unknown>> => ({ image, page: request.page })) {
  const calls: string[] = [];
  const previews: PreviewRequest[] = [];
  async function rpc(method: string, params: McpMessage['params'] = {}) {
    const reply = await handleMcp({ id: 1, method, params }, {
      caller: { harness: 'mcp', workspace: null, session: null }, ui, origin: 'http://127.0.0.1:3010', version: '1',
      tools: {
        definitions: () => [],
        instructions: () => 'Make artifacts.',
        call: async (name) => {
          calls.push(name);
          return { url, note: 'live', messages: ['feedback'] };
        },
      },
      preview: async (request) => {
        previews.push(request);
        return picture(request);
      },
    });
    return reply?.result as Record<string, any> | undefined;
  }
  return { calls, previews, rpc };
}

test('Hosts negotiate a card only for the MCP Apps MIME type', () => {
  for (const info of desktops) {
    assert.equal(clientAppMode(info, {}), false);
    assert.equal(clientAppMode(info, { extensions: { [MCP_APP_EXTENSION]: { mimeTypes: ['text/html'] } } }), false);
    assert.equal(clientAppMode(info, capabilities), modeOf(info));
  }
  for (const name of ['Visual Studio Code', 'vscode-agent-host', 'antigravity-client', 'cursor-vscode', 'Cursor', 'other']) {
    assert.equal(clientAppMode({ name }, capabilities), 'live', name);
  }
  assert.equal(clientAppMode(null, capabilities), 'live');
});

test('What every request carries for the card is short, and says to show it, the browser and the address', () => {
  for (const [note, limit] of [[PREVIEW_NOTE, 160], [MCP_APP_NOTE, 320], [SHOW_TOOL.description, 420]] as const) {
    assert.ok(note.length <= limit, `${note.length} of ${limit}: ${note}`);
    assert.match(note, /view_url.*built-in browser|built-in browser.*view_url/);
    assert.match(note, /in your reply/);
  }
  for (const note of [PREVIEW_NOTE, MCP_APP_NOTE]) assert.match(note, /^After making or changing an artifact.*ShowArtifact \{url\}/);
});

test('OpenCode companion serves just the card and forwards only negotiated preview calls', async () => {
  const headers = uiHeaders({ name: 'opencode' }, capabilities);
  const reply = (method: string, params: McpMessage['params'] = {}, ui = headers) =>
    previewBridgeReply({ id: 1, method, params }, ui, '1');
  const init = await reply('initialize');
  assert.match((init!.result as { instructions: string }).instructions, /read-only preview/);
  const list = (await reply('tools/list'))!.result as { tools: { name: string }[] };
  assert.deepEqual(list.tools.map(tool => tool.name), ['ShowArtifact', 'ArtifactPreview']);
  assert.deepEqual((await reply('resources/list'))!.result, { resources: [PREVIEW_VIEW] });
  assert.ok((await reply('resources/read', { uri: PREVIEW_VIEW.uri }))!.result);
  assert.ok((await reply('resources/read', { uri: VIEW_URI }))!.error);
  for (const name of ['ShowArtifact', 'ArtifactPreview']) {
    assert.equal(await reply('tools/call', { name }), undefined);
  }
  for (const name of ['Artifact', 'ArtifactData', 'ArtifactComments']) {
    assert.equal(((await reply('tools/call', { name }))!.result as { isError: boolean }).isError, true);
  }
  for (const ui of [{}, uiHeaders({ name: 'other' }, capabilities)]) {
    assert.deepEqual((await reply('tools/list', {}, ui))!.result, { tools: [] });
    assert.deepEqual((await reply('resources/list', {}, ui))!.result, { resources: [] });
    const blocked = await reply('tools/call', { name: 'ShowArtifact' }, ui);
    assert.equal((blocked!.result as { isError: boolean }).isError, true);
  }
  assert.equal(await previewBridgeReply({ method: 'notifications/initialized' }, headers, '1'), null);
});

test('The bridge selects a preview only with UI support and accepts earlier desktop bridges', () => {
  const mode = (headers: Record<string, string>) => uiFromRequest({ headers } as IncomingMessage);
  const ui = { 'x-open-artifacts-ui': '1' };
  const codex = { 'x-open-artifacts-harness': 'codex' };
  const legacy = { 'x-open-artifacts-copilot-app': '1' };
  const preview = { 'x-open-artifacts-preview': '1' };
  for (const info of desktops) {
    assert.deepEqual(uiHeaders(info, {}), {});
    const headers = uiHeaders(info, capabilities);
    assert.equal(mode(headers), modeOf(info));
    // A daemon from before Claude Code's own card shows it the preview.
    assert.equal(headers['x-open-artifacts-preview'], '1');
    assert.equal(headers['x-open-artifacts-copilot-app'], info.name === 'github/autopilot' ? '1' : undefined);
  }
  assert.equal(mode({ ...codex, ...uiHeaders({ name: 'other' }, capabilities) }), 'live');
  for (const headers of [codex, legacy, preview]) {
    assert.equal(mode(headers), false);
    assert.equal(mode({ ...ui, ...headers }), 'preview');
  }
  assert.equal(mode({ ...ui, ...codex, 'x-open-artifacts-preview': '0' }), 'live');
  assert.equal(mode({ ...ui, 'x-open-artifacts-harness': 'copilot' }), 'live');
});

test('Plain clients get no preview tool; live embeds get it for their view alone, with their own resource', async () => {
  const cli = client(false);
  for (const clientInfo of desktops) {
    assert.doesNotMatch((await cli.rpc('initialize', { clientInfo, capabilities: {} }))!.instructions, /ShowArtifact/);
  }
  assert.deepEqual((await cli.rpc('tools/list'))!.tools, []);
  for (const host of [cli, client('live')]) {
    assert.equal(await host.rpc('resources/read', { uri: PREVIEW_VIEW.uri }), undefined);
  }
  await cli.rpc('tools/call', { name: 'ArtifactPreview', arguments: { url } });
  assert.deepEqual(cli.previews, []);
  const app = client('live');
  const tools = (await app.rpc('tools/list'))!.tools;
  assert.deepEqual(tools.map((tool: { name: string }) => tool.name), ['ShowArtifact', 'ArtifactPreview']);
  assert.equal(tools[0]._meta.ui.resourceUri, VIEW_URI);
  assert.deepEqual(tools[0]._meta.ui.entrypoints, [{ type: 'global' }, { type: 'thread' }]);
  assert.deepEqual(tools[1]._meta.ui.visibility, ['app']);
  assert.deepEqual((await app.rpc('tools/call', { name: 'ArtifactPreview', arguments: { url } }))!.structuredContent, { image, page: 1 });
  assert.deepEqual((await app.rpc('resources/read', { uri: VIEW_URI }))!.contents[0]._meta.ui.availableDisplayModes, ['inline', 'fullscreen']);
  assert.equal((await app.rpc('tools/call', { name: 'ShowArtifact' }))!.structuredContent.note, 'live');
});

test('The desktop hosts share a frame-free card and one app-only helper', async () => {
  const { rpc } = client('preview');
  for (const clientInfo of desktops) {
    assert.match((await client(false).rpc('initialize', { clientInfo, capabilities }))!.instructions, /read-only preview/);
  }
  assert.deepEqual((await rpc('resources/list'))!.resources, [PREVIEW_VIEW]);
  const [show, helper] = (await rpc('tools/list'))!.tools;
  assert.equal(show._meta.ui.resourceUri, 'ui://open-artifacts/preview.html');
  assert.equal(helper.name, 'ArtifactPreview');
  assert.deepEqual(helper._meta.ui.visibility, ['app']);
  assert.equal(helper.annotations.readOnlyHint, true);
  const view = (await rpc('resources/read', { uri: show._meta.ui.resourceUri }))!.contents[0];
  for (const uri of [LEGACY_COPILOT_URI, VIEW_URI]) {
    const cached = (await rpc('resources/read', { uri }))!.contents[0];
    assert.equal(cached.uri, uri);
    assert.equal(cached.text, view.text);
  }
  assert.deepEqual(view._meta.ui.csp, { connectDomains: [], resourceDomains: [], frameDomains: [] });
  assert.doesNotMatch(view.text, /<iframe|innerHTML|fetch\(/);
  const shown = await rpc('tools/call', { name: 'ShowArtifact', arguments: { url } });
  assert.match(shown!.structuredContent.note, /browser/);
  assert.equal(shown!.content[1].text, 'feedback');
  assert.equal(shown!.structuredContent.image, undefined);
});

test('Claude Code gets the first picture with the ShowArtifact result, outside what the agent reads', async (t) => {
  const show = { name: 'ShowArtifact', arguments: { url } };
  const claude = client('preview-checked');
  const result = (await claude.rpc('tools/call', show))!;
  assert.deepEqual(result._meta, { [FIRST_PREVIEW_META]: { image, page: 1 } });
  assert.deepEqual(claude.previews, [{ url, page: 1 }]);
  assert.doesNotMatch(JSON.stringify([result.content, result.structuredContent]), /base64/);
  // The other apps' cards ask for it: their calls are not held up.
  const other = client('preview');
  assert.equal((await other.rpc('tools/call', show))!._meta, undefined);
  assert.deepEqual(other.previews, []);
  // No picture, or none in time: the result comes without it, and the card asks and says why.
  const without = async (picture: () => Promise<Record<string, unknown>>) => (await client('preview-checked', picture).rpc('tools/call', show))!;
  for (const failed of [async () => ({ error: { code: 'no_browser', message: 'No browser.' } }), async () => { throw new Error('gone'); }]) {
    const plain = await without(failed);
    assert.deepEqual([plain.isError, plain._meta, plain.structuredContent.url], [false, undefined, url]);
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const late = without(() => new Promise(() => {}));
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(FIRST_PREVIEW_MS);
  assert.equal((await late)._meta, undefined);
});

test('Claude Code gets the picture in content too, and a card that calls only for the person', async () => {
  const call = { name: 'ArtifactPreview', arguments: { url } };
  const claude = client('preview-checked');
  assert.deepEqual(await claude.rpc('tools/call', call), {
    content: [{ type: 'text', text: '{"page":1}' }, { type: 'image', data: 'AQ==', mimeType: 'image/jpeg' }],
    isError: false,
    structuredContent: { image, page: 1 },
  });
  const card = async (of: typeof claude) => (await of.rpc('resources/read', { uri: PREVIEW_VIEW.uri }))!.contents[0].text as string;
  assert.match(await card(claude), /watches: false/);
  assert.match(await card(client('preview')), /watches: true/);
});

test('Card calls do not consume feedback, duplicate image data as text or accept browser parameters', async () => {
  const { rpc, calls, previews } = client('preview');
  const preview = (args: Record<string, unknown>) => rpc('tools/call', { name: 'ArtifactPreview', arguments: args });
  for (const args of [{}, { url, page: 0 }, { url, page: 1.5 }, { url, page: null }, { url, read: 'location.href' }, { url, since: 7 }, { url, since: 'x'.repeat(65) }, { url, comments: 1 }]) {
    assert.equal((await preview(args))!.isError, true);
  }
  assert.deepEqual((await preview({ url }))!.content, []);
  assert.deepEqual((await preview({ url, page: 2 }))!.structuredContent, { image, page: 2 });
  await preview({ url, page: 2, since: 's1' });
  await preview({ url, comments: true });
  await preview({ url, comments: false });
  await preview({ url, open: '' });
  await preview({ url, open: "#artboard-Trail%20map-(2)'.jsx" });
  assert.deepEqual(previews, [{ url, page: 1 }, { url, page: 2 }, { url, page: 2, since: 's1' }, { url, page: 1, comments: true }, { url, page: 1 },
    { url, page: 1, open: '' }, { url, page: 1, open: "#artboard-Trail%20map-(2)'.jsx" }]);
  assert.deepEqual(calls, []);
});
