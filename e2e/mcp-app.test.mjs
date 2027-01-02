// End-to-end test of the MCP App view (`ShowArtifact`) in an MCP Apps host that keeps apps on a public address, as
// Codex does, in Chrome: a real daemon (in this process, from source, in a temporary home) with a user type `linked`,
// a static page.
//
// Chrome's Local Network Access blocks a page on a public address from framing one on this computer unless the
// top-level page holds the `loopback-network` permission, and such a host grants only the permissions an app
// declares. The host here is a page on 127.0.0.1 that Chrome is told is public (`--ip-address-space-overrides`); it
// frames the view from another such origin, with the CSP of the view's `_meta.ui.csp`, and speaks the host side of
// MCP Apps. It grants what the view's `_meta["openai/ui"].permissions` asks for, or denies it.
//
// The desktop hosts use the same preview card. Codex filters out HTTP frame origins, Copilot and Claude block
// child frames, and OpenCode uses a sandboxed srcdoc with an opaque origin. The host answers ArtifactPreview
// from fixtures for UI checks. A separate test calls the real tool (and mcp-card-pages.test.mjs, for every type).
// The generic view gets the same pictures from a host that passes tool calls on (`pictures`), where it keeps the page out.
// `?csp=codex-live` exercises the generic view's fallback under the same restrictions as Codex Desktop.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { NEW, NEW_TEMPLATES, homeTemplate, newItem } from './lib/home.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
/** The view's waits (`HELLO_MS`, `LINK_MS` in packages/daemon/src/mcp-app.ts). */
const HELLO_MS = 4000;
const LINK_MS = 3000;
/** Chrome's permission for each network permission an MCP App declares (as Codex maps them). */
const FEATURES = { loopbackNetwork: 'loopback-network', localNetwork: 'local-network' };
/** In the view's frame. */
const IN_VIEW = "(location.pathname === '/view.html' || (location.href === 'about:srcdoc' && self.origin === 'null'))";
/** In the static page, inside the Shell, inside the view: the page shows. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost') && !!document.querySelector('h1')";
/** In the library page (ShowArtifact with no url), once it lists the artifact. */
const IN_LIBRARY = "location.pathname === '/_open-artifacts/home/library/' && !!document.querySelector('.oa-card[data-type=linked]')";
/** The library page is built (with the home page). */
const LIBRARY_BUILT = fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html'));
/** Chrome's own lines about the blocked frame. */
const BLOCKED = [/LOCAL_NETWORK/, /favicon\.ico/];
/** Chrome's lines about a frame the CSP refused. */
const REFUSED = [/Content Security Policy/, /ERR_BLOCKED_BY_CSP/];

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
}

/** A TCP port nobody listens on now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** An http server on 127.0.0.1 at a free port. */
function listen(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/** A JSON value inside a <script>. */
const inScript = value => JSON.stringify(value).replace(/</g, '\\u003c');

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const DESKTOPS = {
  codex: 'Codex Desktop',
  copilot: 'GitHub Copilot desktop',
  'claude-code': 'Claude Desktop',
  opencode: 'OpenCode',
};
/**
 * What each desktop's client calls itself in `initialize`; the card follows from it. Claude Desktop's chat starts the
 * bridge with Claude Code's harness (plugins/claude-code/README.md); Claude Code itself is in mcp-card-pages.test.mjs.
 */
const CLIENTS = { codex: 'codex-mcp-client', copilot: 'github/autopilot', 'claude-code': 'claude-ai', opencode: 'opencode' };
const ROW_LABEL = '<b id="markup">East & West</b>';
const PREVIEWS = {
  slides: [
    { image: PIXEL, page: 1, count: 2, slideId: 'one', title: 'One' },
    { image: PIXEL, page: 2, count: 2, slideId: 'two', title: 'Two' },
  ],
  data: [{
    image: PIXEL,
    charts: [
      { name: 'Orders', labels: ['North', ROW_LABEL], series: [{ name: 'Placed', values: [10, 24] }, { name: 'Shipped', values: [8, 17] }], total: 2 },
      { name: 'Returns', labels: ['South'], series: [{ name: 'Items', values: [3] }], total: 1 },
    ],
  }],
};
/** The generic view's pictures. */
const PICTURES = [
  { image: PIXEL, page: 1, count: 2, title: 'First', place: '#first' },
  { image: PIXEL, page: 2, count: 2, title: 'Second', place: '#second' },
];

/**
 * The host page: frames the view from `viewOrigin` and answers it as an MCP Apps host. `links`: how it answers
 * `ui/open-link` — `ok`, `error` (`isError`), `silent` (never), `none` (it offers no `openLinks`). `how`, the rest of what
 * it does: `pictures` (passes ArtifactPreview on), `message` (`refused`: answers `isError`; `undeclared`: takes it, and
 * does not say so in its capabilities), `result` (an answer of ShowArtifact in place of the artifact) and `cancelled`.
 */
function hostPage(viewOrigin, result, links, csp, card, how = {}) {
  const desktop = Object.hasOwn(DESKTOPS, csp);
  const opencode = csp === 'opencode';
  const frame = opencode
    ? 'sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" style="height:160px"'
    : `${desktop ? 'sandbox="allow-scripts allow-same-origin allow-popups allow-forms"' : ''} src="${viewOrigin}/view.html${csp ? `?csp=${csp}` : ''}"`;
  return `<!doctype html><meta charset="utf-8"><title>MCP Apps host</title>
<style>body{margin:0;font:14px sans-serif}iframe{display:block;border:0;width:100%;height:720px}</style>
<iframe id="view" ${frame}></iframe>
<script>
const LINKS = ${inScript(links)}, RESULT = ${inScript(result)};
const OPENCODE = ${opencode};
const previews = ${inScript(desktop ? PREVIEWS[result.type] ?? [] : how.pictures ? PICTURES : null)}, HOW = ${inScript(how)};
window.calls = [];
window.opened = [];
window.sent = [];
const view = document.getElementById('view');
addEventListener('message', (e) => {
  if (e.source !== view.contentWindow) return;
  const m = e.data;
  if (!m || m.jsonrpc !== '2.0' || m.method === undefined) return;
  const reply = (answer) => view.contentWindow.postMessage({ jsonrpc: '2.0', id: m.id, ...answer }, '*');
  if (m.method === 'ui/initialize') {
    window.cardOrigin = e.origin;
    const hostInfo = OPENCODE ? { name: 'opencode', version: '2.5.1' } : { name: 'e2e-host', version: '1' };
    const hostContext = { theme: 'light', locale: 'en-US', displayMode: 'inline', availableDisplayModes: ['inline'] };
    const hostCapabilities = OPENCODE
      ? { serverResources: {}, logging: {}, sandbox: { permissions: {}, csp: ${inScript(opencode ? card._meta.ui.csp : {})} } }
      : HOW.message === 'undeclared' ? {} : { message: {} };
    if (OPENCODE) Object.assign(hostContext, { platform: 'desktop', containerDimensions: { maxHeight: 640 } });
    if (LINKS !== 'none') hostCapabilities.openLinks = {};
    if (previews) hostCapabilities.serverTools = {};
    reply({ result: { protocolVersion: m.params.protocolVersion, hostInfo, hostCapabilities, hostContext } });
  } else if (m.method === 'ui/notifications/initialized') {
    if (OPENCODE) view.contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: RESULT.url ? { url: RESULT.url } : {} } }, '*');
    if (HOW.cancelled) view.contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: { reason: 'stopped' } }, '*');
    else view.contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: HOW.result || { content: [], structuredContent: RESULT } }, '*');
  } else if (OPENCODE && m.method === 'ui/notifications/size-changed') {
    view.style.height = Math.min(640, Math.max(0, Math.ceil(m.params.height))) + 'px';
  } else if (OPENCODE && ['ui/message', 'ui/update-model-context'].includes(m.method)) {
    reply({ error: { code: -32000, message: 'Unsupported in OpenCode' } });
  } else if (m.method === 'tools/call' && previews) {
    window.calls.push(m.params);
    const { name, arguments: args } = m.params;
    const preview = name === 'ArtifactPreview' && args && args.url === RESULT.url && previews[args.page - 1];
    if (preview) reply({ result: { content: [], structuredContent: preview } });
    else reply({ error: { code: -32602, message: 'Unexpected preview request' } });
  } else if (m.method === 'ui/message') {
    window.sent.push(m.params.content.map((c) => c.text).join(''));
    reply({ result: HOW.message === 'refused' ? { isError: true } : {} });
  } else if (m.method === 'ui/open-link') {
    window.opened.push(m.params.url);
    if (LINKS === 'ok') reply({ result: {} });
    else if (LINKS === 'error') reply({ result: { isError: true } });
  } else if (m.id !== undefined) reply({ result: {} });
});
${opencode ? `view.srcdoc = ${inScript(openCodeDocument(card.text))};` : ''}
</script>`;
}

/**
 * OpenCode 2.5.1 prepends the policy to the supplied HTML. This card declares no external origins. Scroll bars take
 * room, as they do on Windows, and on a Mac with a mouse.
 */
function openCodeDocument(html) {
  const policy = [
    "default-src 'none'", "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: data:",
    "style-src 'self' 'unsafe-inline' blob: data:", "img-src 'self' data: blob:", "font-src 'self' data: blob:",
    "media-src 'self' data: blob:", "worker-src 'self' blob:", "connect-src 'none'", "frame-src 'none'",
    "object-src 'none'", "form-action 'none'", "base-uri 'self'",
  ].join('; ');
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><style>::-webkit-scrollbar{width:15px;height:15px}</style>${html}`;
}

/** The view's CSP, as a host builds it from `_meta.ui.csp`. */
function viewCsp(csp) {
  const list = domains => (domains?.length ? domains.join(' ') : "'none'");
  return `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src ${list(csp.connectDomains)}; frame-src ${list(csp.frameDomains)}`;
}

/**
 * The view's CSPs in a Codex card: its sandbox's own (https frames only), and the app's, from `_meta.ui.csp` with the
 * frame domains that are not https left out.
 */
function codexCsp(csp) {
  return ["frame-src 'self' https: data: blob:", viewCsp({ ...csp, frameDomains: (csp.frameDomains ?? []).filter(d => d.startsWith('https:')) })];
}

/** What the view shows: its notice and the buttons and address in it. */
async function viewState(page) {
  const expression = `${IN_VIEW} ? (() => {
    const $ = (id) => document.getElementById(id);
    const on = (id) => !$(id).hidden && $(id).getClientRects().length > 0;
    return { notice: on('notice'), why: $('why').textContent, retry: on('retry'), open: on('open2'), close: on('close'), where: on('where'), addr: $('addr').value, blocked: $('stage').classList.contains('blocked'), frame: getComputedStyle($('page')).visibility };
  })() : undefined`;
  return (await page.evaluateAll(expression)).find(v => v !== undefined) ?? null;
}

/** The heights of the view's page frame and of the stage it should fill, in the view. */
async function frameHeights(page) {
  const expression = `${IN_VIEW} ? [document.getElementById('page').getBoundingClientRect().height, document.getElementById('stage').getBoundingClientRect().height] : undefined`;
  return (await page.evaluateAll(expression)).find(v => v !== undefined) ?? null;
}

/** Asserts the page's frame fills the stage under the bar (an inline view once framed it at the browser's 150px). */
async function assertFrameFills(page, what) {
  const [frame, stage] = await frameHeights(page);
  assert.ok(stage >= 400, `${what}: the stage is ${stage}px tall`);
  assert.equal(frame, stage, `${what}: the page's frame is ${frame}px tall in a ${stage}px stage`);
}

/** Whether the static page shows inside the view. */
async function pageShows(page) {
  return (await page.evaluateAll(`${IN_PAGE} ? true : undefined`)).includes(true);
}

/**
 * Clicks a button of the view with the real mouse, once the view has drawn it: Chrome picks the frame a click goes to
 * from what was last drawn, so a click on a notice that showed a moment ago would go to the page under it.
 */
async function clickInView(page, id) {
  await page.evaluateAll(`${IN_VIEW} ? new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))) : undefined`);
  const inner = (
    await page.evaluateAll(`${IN_VIEW} ? (() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return r.width ? [r.x + r.width / 2, r.y + r.height / 2] : null; })() : undefined`)
  ).find(v => v !== undefined);
  assert.ok(inner, `no #${id} to click in the view`);
  const at = await page.evaluate("(() => { const r = document.getElementById('view').getBoundingClientRect(); return [r.x, r.y]; })()");
  await page.click(at[0] + inner[0], at[1] + inner[1]);
}

describe('the MCP App view in a host on a public address', { skip: skip() }, () => {
  const ctx = {};

  /** Grants (or denies) the host page what the view declares, as the host would. */
  async function permit(setting) {
    for (const feature of ctx.features) await ctx.blank.cdp('Browser.setPermission', { permission: { name: feature }, setting, origin: ctx.hostOrigin });
  }

  /**
   * Opens the host page. `csp` selects the desktop preview or a restricted generic view.
   * `show` selects the artifact, with `library` for ShowArtifact's result without a URL. `how`: see hostPage.
   */
  function openHost(links, ready, ignore = [], csp = '', show = '', how = null) {
    return ctx.browser.load(`${ctx.hostOrigin}/host?links=${links}${csp ? `&csp=${csp}` : ''}${show ? `&show=${show}` : ''}${how ? `&how=${encodeURIComponent(JSON.stringify(how))}` : ''}`, { ready, ignore: [/favicon\.ico/, ...ignore], settle: 200 });
  }

  /** The view's bar: whether it shows, its title, and whether its Library button shows. */
  async function viewBar(page) {
    const expression = `${IN_VIEW} ? { bar: getComputedStyle(document.querySelector('.bar')).display !== 'none', title: document.getElementById('title').textContent, back: !document.getElementById('back').hidden } : undefined`;
    return (await page.evaluateAll(expression)).find(v => v !== undefined) ?? null;
  }

  /** In the Shell of artifact `id` (on the daemon's origin), or on the daemon's home page (`/`). */
  const inShell = id => `location.origin === ${JSON.stringify(ctx.daemon.origin)} && location.pathname === '/a/${id}'`;
  const inHome = () => `location.origin === ${JSON.stringify(ctx.daemon.origin)} && location.pathname === '/'`;

  /** Navigates the Shell's frame as its Switch artifact, All artifacts and close button do (`location.href`). */
  async function goFromShell(page, id, where) {
    assert.ok((await page.evaluateAll(`${inShell(id)} ? (location.href = ${JSON.stringify(where)} + location.search, true) : undefined`)).includes(true), `no Shell of ${id} to navigate`);
  }

  /** The address line under the view's title. */
  async function viewMeta(page) {
    return (await page.evaluateAll(`${IN_VIEW} ? document.getElementById('meta').textContent : undefined`)).find(v => v !== undefined);
  }

  /** The Shell bar of artifact `id`: its home button, and whether it has a close button. */
  async function shellBar(page, id) {
    const expression = `${inShell(id)} && document.querySelector('header') ? { home: !!document.querySelector('header [data-shell-home]'), close: [...document.querySelectorAll('header button')].some(b => ['Close', '关闭'].includes(b.getAttribute('aria-label'))) } : undefined`;
    return (await page.evaluateAll(expression)).find(v => v !== undefined) ?? null;
  }

  /** A row of the Shell's open menu, in either language. */
  const menuRow = (...labels) => `[...document.querySelectorAll('[role=menuitem]')].find(i => ${JSON.stringify(labels)}.includes(i.textContent.trim()))`;

  before(async () => {
    const tmp = tmpDir('mcp-app');
    const type = path.join(tmp, 'types', 'linked');
    fs.mkdirSync(type, { recursive: true });
    fs.writeFileSync(path.join(type, 'artifact-type.json'), JSON.stringify({ name: 'Linked', description: 'A static page.', when: 'Never.' }));
    fs.writeFileSync(path.join(type, 'index.html'), '<!doctype html><meta charset="utf-8"><title>One</title><h1>One</h1>\n');
    // A template with a start form, for the library's line of templates.
    fs.cpSync(path.join(repoRoot, 'e2e', 'fixtures', 'template-start', 'talk-brief'), path.join(tmp, 'types', 'talk-brief'), { recursive: true });
    const root = path.join(tmp, 'artifact');
    fs.mkdirSync(root);
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_RELEASE_NOTES: 'off',
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null });
    const id = ctx.daemon.store.create({ root, type: 'linked', title: 'Shown in the chat' }).id;
    // Another artifact, for the Shell to switch to in the view's frame.
    const other = path.join(tmp, 'other');
    fs.mkdirSync(other);
    ctx.ids = [id, ctx.daemon.store.create({ root: other, type: 'linked', title: 'Switched to' }).id];

    // What an MCP Apps client gets: the view resource and ShowArtifact's result.
    const { uiHeaders } = await import('../packages/daemon/src/mcp.ts');
    /** What the bridge adds to every request once a client of this name has said that it shows MCP Apps. */
    const shows = name => uiHeaders({ name, version: '1' }, { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } });
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${ctx.daemon.token}`, ...shows('e2e-host'), 'X-Open-Artifacts-Harness': 'dsh', 'X-Open-Artifacts-Session': 'mcp-app-e2e' };
    const rpc = async (method, params, requestHeaders = headers) => {
      const body = await (await fetch(`${ctx.daemon.origin}/mcp`, { method: 'POST', headers: requestHeaders, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
      assert.equal(body.error, undefined, `${method}: ${body.error?.message}`);
      return body.result;
    };
    const live = await rpc('tools/list', {});
    assert.equal(live.tools.find(tool => tool.name === 'ShowArtifact')?._meta?.ui?.resourceUri, 'ui://open-artifacts/view.html');
    // Offered to the live view too: it shows the picture where the app keeps the page out.
    assert.deepEqual(live.tools.find(tool => tool.name === 'ArtifactPreview')?._meta?.ui?.visibility, ['app']);
    ctx.view = (await rpc('resources/read', { uri: 'ui://open-artifacts/view.html' })).contents[0];
    const shown = await rpc('tools/call', { name: 'ShowArtifact', arguments: { url: `open-artifacts://artifact/${id}` } });
    assert.equal(shown.isError, false);
    ctx.result = shown.structuredContent;
    assert.equal(ctx.result.view_url, `${ctx.daemon.origin}/a/${id}`);
    ctx.missing = await rpc('tools/call', { name: 'ShowArtifact', arguments: { url: 'open-artifacts://artifact/art_0000000000000000000000' } });
    assert.equal(ctx.missing.isError, true);
    // Launched from an app's sidebar or side pane: no url, the library.
    const library = await rpc('tools/call', { name: 'ShowArtifact', arguments: {} });
    assert.equal(library.isError, false);
    ctx.library = library.structuredContent;
    const declared = Object.keys(ctx.view._meta?.['openai/ui']?.permissions ?? {});
    ctx.features = declared.map(name => FEATURES[name]).filter(Boolean);

    const examples = { linked: { url: ctx.result.url }, library: {} };
    ctx.roots = {};
    for (const type of ['slides', 'data']) {
      const root = path.join(tmp, type);
      ctx.roots[type] = root;
      fs.cpSync(path.join(repoRoot, 'test-artifacts', type, type === 'slides' ? 'ferry' : 'crossings'), root, { recursive: true });
      const artifact = ctx.daemon.store.create({ root, type, title: `Preview ${type}` });
      examples[type] = { url: `open-artifacts://artifact/${artifact.id}` };
    }
    ctx.desktops = new Map();
    for (const harness of Object.keys(DESKTOPS)) {
      const desktop = { ...headers, 'X-Open-Artifacts-Harness': harness, ...shows(CLIENTS[harness]) };
      const { tools } = await rpc('tools/list', {}, desktop);
      const uri = tools.find(tool => tool.name === 'ShowArtifact')?._meta?.ui?.resourceUri;
      assert.equal(uri, 'ui://open-artifacts/preview.html', harness);
      assert.deepEqual(tools.find(tool => tool.name === 'ArtifactPreview')?._meta?.ui?.visibility, ['app'], harness);
      const view = (await rpc('resources/read', { uri }, desktop)).contents[0];
      assert.deepEqual(view._meta.ui.csp, { connectDomains: [], resourceDomains: [], frameDomains: [] }, harness);
      assert.equal(view._meta['openai/ui']?.permissions, undefined, harness);
      const cards = {};
      for (const [type, args] of Object.entries(examples)) {
        const result = await rpc('tools/call', { name: 'ShowArtifact', arguments: args }, desktop);
        assert.equal(result.isError, false, harness);
        cards[type] = result.structuredContent;
        assert.equal(cards[type].url, args.url, harness);
      }
      const preview = (type, page) => rpc('tools/call', { name: 'ArtifactPreview', arguments: { url: cards[type].url, page } }, desktop);
      ctx.desktops.set(harness, { view, cards, preview });
    }

    // The host's page and the view's own origin, both on addresses Chrome takes for public ones.
    const viewServer = await listen((req, res) => {
      const url = new URL(req.url, 'http://view');
      if (url.pathname !== '/view.html') return res.writeHead(404).end();
      const mode = url.searchParams.get('csp');
      const view = ctx.desktops.get(mode)?.view ?? ctx.view;
      const policy = view._meta?.ui?.csp ?? {};
      const csp = mode === 'codex' || mode === 'codex-live'
        ? codexCsp(policy)
        : viewCsp(mode === 'copilot' || mode === 'claude-code' ? { ...policy, frameDomains: [] } : policy);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': csp }).end(view.text);
    });
    ctx.viewOrigin = `http://127.0.0.1:${viewServer.address().port}`;
    const hostServer = await listen((req, res) => {
      const url = new URL(req.url, 'http://host');
      if (url.pathname === '/blank') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>blank</title>');
      if (url.pathname !== '/host') return res.writeHead(404).end();
      const mode = url.searchParams.get('csp') ?? '';
      const show = url.searchParams.get('show');
      const desktop = ctx.desktops.get(mode);
      const result = desktop?.cards[show] ?? (show === 'library' ? ctx.library : ctx.result);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(hostPage(ctx.viewOrigin, result, url.searchParams.get('links') ?? 'ok', mode, desktop?.view, JSON.parse(url.searchParams.get('how') ?? '{}')));
    });
    ctx.hostOrigin = `http://127.0.0.1:${hostServer.address().port}`;
    ctx.servers = [viewServer, hostServer];
    ctx.browser = await launch({ width: 1100, height: 820, args: [`--ip-address-space-overrides=127.0.0.1:${hostServer.address().port}=public,127.0.0.1:${viewServer.address().port}=public`] });
    ctx.blank = await ctx.browser.load(`${ctx.hostOrigin}/blank`, { settle: 100 });
  });

  after(async () => {
    await ctx.browser?.close();
    for (const server of ctx.servers ?? []) server.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  const imageReady = `${IN_VIEW} && document.getElementById('image')?.naturalWidth > 0`;

  it('desktop hosts receive rendered slides and saved data over MCP without saving snapshots', T, async () => {
    const codex = ctx.desktops.get('codex');
    const copilot = ctx.desktops.get('copilot');
    const jpeg = result => {
      assert.equal(result.isError, false, result.content[0]?.text);
      assert.deepEqual(result.content, []);
      const { image } = result.structuredContent;
      assert.ok(image.startsWith('data:image/jpeg;base64,/9j/') && image.length < 1024 * 1024);
      return result.structuredContent;
    };
    const first = jpeg(await codex.preview('slides', 1));
    const second = jpeg(await copilot.preview('slides', 2));
    const third = jpeg(await ctx.desktops.get('opencode').preview('slides', 3));
    assert.deepEqual([first.slideId, second.slideId, third.slideId, third.count], ['route', 'boarding', 'timetable', 3]);
    assert.equal(new Set([first.image, second.image, third.image]).size, 3);
    const invalid = await copilot.preview('slides', 4);
    assert.equal(invalid.isError, true);
    assert.equal(invalid.structuredContent, undefined);
    const { charts } = jpeg(await ctx.desktops.get('claude-code').preview('data', 1));
    assert.deepEqual(charts[0].series[0].values, [260, 468, 345, 127]);
    for (const root of Object.values(ctx.roots)) assert.ok(!fs.existsSync(path.join(root, '_agent', 'snapshots')));
  });

  function onEachDesktop(description, check) {
    for (const [harness, title] of Object.entries(DESKTOPS)) {
      it(`${title} ${description}`, T, () => check(harness, ctx.desktops.get(harness).cards));
    }
  }

  onEachDesktop('pages through slides, refreshes the current slide and opens its address without framing the editor', async (harness, cards) => {
    await permit('denied');
    const page = await openHost('ok', imageReady, [], harness, 'slides');
    try {
      const atSlide = number => `${imageReady} && document.getElementById('position').textContent.trim() === '${number} / 2'`;
      assert.deepEqual(page.problems, []);
      if (harness === 'opencode') assert.equal(await page.evaluate('window.cardOrigin'), 'null');
      assert.ok(await page.waitFor(`${atSlide(1)} && document.getElementById('prev').disabled && !document.querySelector('iframe')`, 5000));
      await clickInView(page, 'next');
      assert.ok(await page.waitFor(`${atSlide(2)} && document.getElementById('next').disabled`, 5000));
      await clickInView(page, 'refresh');
      assert.ok(await page.waitFor('window.calls?.length === 3', 5000), 'Refresh made no preview request');
      await clickInView(page, 'open');
      assert.ok(await page.waitFor('window.opened?.length === 1', 5000));
      assert.deepEqual(await page.evaluate('window.opened'), [`${cards.slides.view_url}#slide-~two`]);
      await clickInView(page, 'prev');
      assert.ok(await page.waitFor(atSlide(1), 5000));
      assert.deepEqual(await page.evaluate('window.calls'), [1, 2, 2, 1].map(page => ({
        name: 'ArtifactPreview', arguments: { url: cards.slides.url, page },
      })));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  // OpenCode's frame starts 160px high and then takes the height the card says. Where scroll bars take room, a card
  // measured beside one asked for too little, and kept the bar.
  it('OpenCode shows the card without a scroll bar once its frame has the height the card asks for', T, async () => {
    const page = await openHost('ok', imageReady, [], 'opencode', 'slides');
    try {
      // As wide as a real page: the picture's height follows the card's width.
      await page.evaluateAll(`${IN_VIEW} ? new Promise(drawn => {
        const image = document.getElementById('image');
        image.onload = () => drawn(true);
        image.src = Object.assign(document.createElement('canvas'), { width: 1280, height: 800 }).toDataURL();
      }) : undefined`);
      await page.evaluate(`Object.assign(document.getElementById('view').style, { width: '480px', height: '160px' })`);
      assert.ok(await page.waitFor(`document.getElementById('view')?.offsetHeight > 300`, 5000), 'the card asked for no height');
      await new Promise(done => setTimeout(done, 300));
      const [room] = (await page.evaluateAll(`${IN_VIEW} ? [[innerWidth - document.documentElement.clientWidth,
        document.documentElement.scrollHeight - innerHeight]] : undefined`)).filter(Boolean).flat();
      assert.deepEqual(room, [0, 0], 'width a scroll bar takes, and height left out of the frame');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  onEachDesktop('switches between image and charts, changes columns and datasets, and treats row labels as text', async harness => {
    await permit('denied');
    const page = await openHost('ok', imageReady, [], harness, 'data');
    try {
      assert.deepEqual(page.problems, []);
      await clickInView(page, 'charts');
      assert.ok(await page.waitFor(`${IN_VIEW} && document.querySelectorAll('#bars button').length === 2 &&
        document.getElementById('bars').getClientRects().length > 0 && document.getElementById('image').hidden`, 5000));
      const change = async id => {
        await page.evaluateAll(`${IN_VIEW} ? (() => {
          const select = document.getElementById('${id}');
          select.value = '1';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        })() : undefined`);
      };
      await change('metric');
      await page.evaluateAll(`${IN_VIEW} ? document.querySelectorAll('#bars button')[1].click() : undefined`);
      assert.ok(await page.waitFor(`${IN_VIEW} && document.getElementById('detail').textContent.includes('17') &&
        document.getElementById('detail').textContent.includes(${inScript(ROW_LABEL)}) && !document.getElementById('markup')`, 5000),
        'the selected row should show its label as plain text and the value of the second column');
      await clickInView(page, 'refresh');
      assert.ok(await page.waitFor('window.calls.length === 2', 5000));
      assert.ok(await page.waitFor(`${IN_VIEW} && !document.getElementById('refresh').disabled &&
        document.getElementById('detail').textContent.includes('17')`, 5000), 'refresh lost the selected metric or row');
      await change('dataset');
      assert.ok(await page.waitFor(`${IN_VIEW} && document.querySelectorAll('#bars button').length === 1 &&
        document.getElementById('metric').textContent.includes('Items')`, 5000));
      await clickInView(page, 'preview');
      assert.ok(await page.waitFor(`${imageReady} && document.getElementById('image').getClientRects().length > 0`, 5000));
      assert.equal(await page.evaluate('window.calls.length'), 2, 'only opening and refreshing should fetch data');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  onEachDesktop('keeps browser editing and retry available if the preview tool fails', async harness => {
    const page = await openHost('ok', `${IN_VIEW} && document.getElementById('status')?.textContent.includes('unavailable')`, [], harness, 'linked');
    try {
      await clickInView(page, 'refresh');
      assert.ok(await page.waitFor('window.calls?.length === 2', 5000));
      await clickInView(page, 'open');
      assert.ok(await page.waitFor('window.opened?.length === 1', 5000));
      assert.deepEqual(await page.evaluate('window.opened'), [ctx.result.view_url]);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  onEachDesktop('sends the comments, or offers the message to copy where the app takes none', async harness => {
    const page = await openHost('ok', imageReady, [], harness, 'slides');
    try {
      await clickInView(page, 'send');
      if (harness === 'opencode') {
        assert.ok(await page.waitFor(`${IN_VIEW} && document.getElementById('address').getClientRects().length > 0`, 5000), 'the refused message is not offered');
        const offered = (await page.evaluateAll(`${IN_VIEW} ? [document.getElementById('address').value, document.getElementById('send').textContent] : undefined`)).find(Boolean);
        assert.ok(offered[0].includes(ctx.desktops.get(harness).cards.slides.url), offered[0]);
        assert.equal(offered[1], 'Send comments');
      } else {
        assert.ok(await page.waitFor(`${IN_VIEW} && document.getElementById('send').textContent === 'Sent'`, 5000));
        const sent = await page.evaluate('window.sent');
        assert.equal(sent.length, 1);
        assert.ok(sent[0].includes(ctx.desktops.get(harness).cards.slides.url), sent[0]);
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  onEachDesktop('offers the library link without fetching a preview and shows the address if opening fails', async harness => {
    const page = await openHost('error', `${IN_VIEW} && document.getElementById('open')?.getClientRects().length > 0`, [], harness, 'library');
    try {
      await clickInView(page, 'open');
      assert.ok(await page.waitFor(`${IN_VIEW} && document.getElementById('address').getClientRects().length > 0 &&
        document.getElementById('address').value === ${inScript(ctx.library.view_url)}`, 5000));
      assert.deepEqual(await page.evaluate('window.opened'), [ctx.library.view_url]);
      assert.deepEqual(await page.evaluate('window.calls'), []);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('declares the loopback permission, and a host that grants it shows the page', T, async () => {
    assert.deepEqual(ctx.view._meta['openai/ui'], { permissions: { loopbackNetwork: {} } }, 'the view does not ask for the network permission its frame needs');
    await permit('granted');
    const page = await openHost('ok', IN_PAGE);
    try {
      assert.ok(await pageShows(page), `the page did not show in the view: ${page.problems.join('; ')}`);
      await assertFrameFills(page, 'inline card');
      await sleep(HELLO_MS + 1000);
      const state = await viewState(page);
      assert.equal(state.notice, false, `the view says the page did not show: ${state.why}`);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('says when the host blocks the page, opens it through the host, and shows it on Retry once allowed', T, async () => {
    await permit('denied');
    const page = await openHost('ok', `${IN_VIEW} && !document.getElementById('notice').hidden`, BLOCKED);
    try {
      let state = await viewState(page);
      assert.ok(state?.notice, 'the view never said the page did not show');
      assert.ok(state.why.includes(new URL(ctx.result.view_url).host), `the notice does not name the page's address: ${state.why}`);
      assert.deepEqual([state.retry, state.open, state.where, state.close, state.blocked], [true, true, true, false, false]);
      assert.equal(state.addr, ctx.result.view_url);
      assert.equal(await pageShows(page), false, 'the blocked page shows anyway');

      await clickInView(page, 'open2');
      assert.ok(await page.waitFor(`(window.opened || []).length === 1`, 5000), 'Open in browser did not ask the host to open the page');
      assert.deepEqual(await page.evaluate('window.opened'), [ctx.result.view_url]);
      await sleep(LINK_MS + 500);
      state = await viewState(page);
      assert.doesNotMatch(state.why, /did not open/, 'the host opened the page, yet the view says it may not have');

      // The person allows the app in the host, then presses Retry.
      await permit('granted');
      await clickInView(page, 'retry');
      assert.ok(await page.waitFor(IN_PAGE, 20000), 'Retry did not show the page');
      assert.ok(await page.waitFor(`${IN_VIEW} && document.getElementById('notice').hidden`, 5000), 'the notice stayed after the page showed');
    } finally {
      await page.close();
    }
  });

  it('shows the address to copy when the host does not open the link', T, async () => {
    await permit('granted');
    for (const links of ['error', 'silent', 'none']) {
      const page = await openHost(links, IN_PAGE);
      try {
        const started = Date.now();
        await clickInView(page, 'open');
        assert.ok(await page.waitFor(`${IN_VIEW} && !document.getElementById('where').hidden`, LINK_MS + 3000), `${links}: the view never showed the address`);
        const waited = Date.now() - started;
        if (links === 'silent') assert.ok(waited >= LINK_MS - 500, `${links}: the address showed after ${waited} ms, before the host had time to answer`);
        else assert.ok(waited < LINK_MS - 500, `${links}: the address showed after ${waited} ms, at the timeout rather than on the host's answer`);
        const state = await viewState(page);
        assert.equal(state.addr, ctx.result.view_url, links);
        assert.deepEqual([state.retry, state.open, state.close], [false, false, true], links);
        assert.deepEqual(await page.evaluate('window.opened'), links === 'none' ? [] : [ctx.result.view_url], links);
        await clickInView(page, 'close');
        assert.ok(await page.waitFor(`${IN_VIEW} && document.getElementById('notice').hidden`, 3000), `${links}: Close left the notice`);
        assert.ok(await pageShows(page), `${links}: the page went away`);
      } finally {
        await page.close();
      }
    }
  });

  it('the generic live view handles a Codex-style frame refusal immediately and opens through the host', T, async () => {
    await permit('granted');
    const started = Date.now();
    const page = await openHost('ok', `${IN_VIEW} && !document.getElementById('notice').hidden`, REFUSED, 'codex-live');
    try {
      const waited = Date.now() - started;
      let state = await viewState(page);
      assert.ok(state?.notice, `the view never said the page did not show: ${page.problems.join('; ')}`);
      assert.ok(waited < HELLO_MS, `the notice showed after ${waited} ms, by the timeout rather than on the refusal`);
      assert.ok(state.blocked, 'the view did not see the refusal');
      assert.match(state.why, /does not let/);
      assert.ok(state.why.includes(new URL(ctx.result.view_url).host), `the notice does not name the page's address: ${state.why}`);
      assert.deepEqual([state.retry, state.open, state.where, state.close], [false, true, true, false], 'a refused page needs no Retry');
      assert.equal(state.addr, ctx.result.view_url);
      assert.equal(state.frame, 'hidden', "the browser's own error page shows under the notice");
      assert.equal(await pageShows(page), false);

      await clickInView(page, 'open2');
      assert.ok(await page.waitFor(`(window.opened || []).length === 1`, 5000), 'Open in browser did not ask the host to open the page');
      assert.deepEqual(await page.evaluate('window.opened'), [ctx.result.view_url]);
      await sleep(HELLO_MS + 500);
      state = await viewState(page);
      assert.deepEqual([state.notice, state.blocked, state.retry], [true, true, false], 'the notice changed after the timeout');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('shows a picture of the artifact where the host keeps the page out, and the page itself on Retry once allowed', T, async () => {
    const inPicture = `${imageReady} && document.body.classList.contains('preview') && document.getElementById('image').getClientRects().length > 0`;
    await permit('denied');
    let page = await openHost('ok', inPicture, BLOCKED, '', '', { pictures: true });
    try {
      let state = await viewState(page);
      assert.match(state.why, /picture/);
      assert.deepEqual([state.notice, state.retry, state.where, state.close], [true, true, false, false]);
      await clickInView(page, 'next');
      assert.ok(await page.waitFor(`${inPicture} && document.getElementById('position').textContent.trim() === '2 / 2'`, 5000));
      await clickInView(page, 'open');
      assert.ok(await page.waitFor('window.opened.length === 1', 5000));
      assert.deepEqual(await page.evaluate('window.opened'), [`${ctx.result.view_url}#second`]);

      await permit('granted');
      await clickInView(page, 'retry');
      assert.ok(await page.waitFor(IN_PAGE, 20000), 'Retry did not show the page');
      assert.ok(await page.waitFor(`${IN_VIEW} && !document.body.classList.contains('preview') && document.getElementById('notice').hidden`, 5000), 'the picture stayed over the page');
      await assertFrameFills(page, 'after the picture');
    } finally {
      await page.close();
    }
    // A policy that refuses the frame: the picture at once, and no Retry.
    page = await openHost('ok', inPicture, REFUSED, 'codex-live', '', { pictures: true });
    try {
      const state = await viewState(page);
      assert.match(state.why, /picture/);
      assert.deepEqual([state.blocked, state.retry, state.where], [true, false, false]);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('says that showing the artifact failed or was cancelled', T, async () => {
    const reason = JSON.parse(ctx.missing.content[0].text).error.message;
    for (const [how, said] of [[{ result: ctx.missing }, reason], [{ cancelled: true }, 'cancelled']]) {
      const page = await openHost('ok', `${IN_VIEW} && !document.getElementById('meta').textContent.startsWith('Loading')`, [], '', '', how);
      try {
        assert.ok((await viewMeta(page)).includes(said), `${await viewMeta(page)} does not say: ${said}`);
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    }
  });

  it('offers the message to copy when the host refuses it, and sends it where the host does not declare messages', T, async () => {
    await permit('granted');
    const label = `${IN_VIEW} ? document.getElementById('send').textContent : undefined`;
    let page = await openHost('ok', IN_PAGE, [], '', '', { message: 'refused' });
    try {
      await clickInView(page, 'send');
      assert.ok(await page.waitFor(`${IN_VIEW} && !document.getElementById('notice').hidden`, 5000), 'the refused message is not offered');
      const state = await viewState(page);
      assert.equal(state.addr, (await page.evaluate('window.sent'))[0]);
      assert.deepEqual([state.where, state.close, state.retry], [true, true, false]);
      assert.equal((await page.evaluateAll(label)).find(Boolean), 'Send comments', 'it says Sent');
      await clickInView(page, 'close');
      assert.ok(await page.waitFor(`${IN_VIEW} && document.getElementById('notice').hidden`, 3000));
      assert.ok(await pageShows(page));
    } finally {
      await page.close();
    }
    page = await openHost('ok', IN_PAGE, [], '', '', { message: 'undeclared' });
    try {
      await clickInView(page, 'send');
      assert.ok(await page.waitFor(`${IN_VIEW} && document.getElementById('send').textContent === 'Sent'`, 5000));
      assert.equal((await page.evaluate('window.sent')).length, 1);
    } finally {
      await page.close();
    }
  });

  it('shows the library page from a sidebar, opens an artifact in the view, goes back, and makes one from New › Templates', { ...T, skip: LIBRARY_BUILT ? false : 'the library page is not built (npm run build)' }, async () => {
    assert.equal(ctx.library.view_url, `${ctx.daemon.origin}/_open-artifacts/home/library/`);
    await permit('granted');
    // The title menu asks for the sharing state as it opens; a user type with no server of its own has none (409).
    const page = await openHost('ok', IN_LIBRARY, [/HTTP 409: \S+artifact\.share\?/], '', 'library');
    try {
      let bar = await viewBar(page);
      assert.equal(bar.bar, false, 'the view draws its bar over the library');
      // The page took the view's host_hello: the host's light theme, and shows the running daemon's version beside the title.
      assert.ok(await page.waitFor(`${IN_LIBRARY} && document.documentElement.dataset.theme === 'light'`, 5000), 'the library page did not take the view theme');
      assert.ok(
        await page.waitFor(`${IN_LIBRARY} && /^v\\d+\\./.test(document.querySelector('[data-testid=open-artifacts-version]')?.textContent ?? '')`, 5000),
        'the library page did not show the running version beside its title',
      );
      await sleep(HELLO_MS + 500);
      assert.equal((await viewState(page)).notice, false, 'the view says the library did not show');

      // A card opens its artifact in the view with no bar of the view's own: the Shell's bar starts with a home button
      // in place of its close button, and its title menu opens the page in the browser through the host.
      const [first] = ctx.ids;
      await page.evaluateAll(`${IN_LIBRARY} ? (document.querySelector('.oa-card[data-type=linked]').click(), true) : undefined`);
      assert.ok(await page.waitFor(IN_PAGE, 20000), `the artifact did not show in the view: ${page.problems.join('; ')}`);
      assert.ok(await page.waitFor(`${inShell(first)} && !!document.querySelector('header [data-shell-home]')`, 10000), `the Shell drew no home button: ${JSON.stringify(await shellBar(page, first))}`);
      assert.deepEqual(await shellBar(page, first), { home: true, close: false });
      // Past the wait for the Shell's answer: the view's bar stays away.
      await sleep(HELLO_MS + 500);
      bar = await viewBar(page);
      assert.deepEqual([bar.bar, bar.title], [false, 'Shown in the chat'], 'the view draws its bar over the Shell');
      await assertFrameFills(page, 'an artifact opened from the library');
      assert.equal((await viewState(page)).notice, false, 'the view says the page did not show');

      await page.evaluateAll(`${inShell(first)} ? (document.querySelector('header button[aria-haspopup=menu]').click(), true) : undefined`);
      assert.ok(await page.waitFor(`${inShell(first)} && !!${menuRow('Open in browser', '在浏览器中打开')}`, 5000), 'the title menu offers no Open in browser');
      assert.equal((await page.evaluateAll(`${inShell(first)} ? !!${menuRow('Open in new tab', '在新标签页打开')} : undefined`)).includes(true), false, 'Open in new tab, which this view cannot open, is still offered');
      await page.evaluateAll(`${inShell(first)} ? (${menuRow('Open in browser', '在浏览器中打开')}.click(), true) : undefined`);
      assert.ok(await page.waitFor('window.opened.length === 1', 5000), 'Open in browser did not ask the host to open the page');
      assert.deepEqual(await page.evaluate('window.opened'), [`${ctx.daemon.origin}/a/${first}`]);

      // The home button goes back to the library.
      await page.evaluateAll(`${inShell(first)} ? (document.querySelector('header [data-shell-home]').click(), true) : undefined`);
      assert.ok(await page.waitFor(IN_LIBRARY, 20000), 'the home button did not go back to the library page');
      bar = await viewBar(page);
      assert.deepEqual([bar.bar, bar.back], [false, false]);

      // The local type in New › Templates creates the artifact and opens it in this view.
      const before = ctx.daemon.store.list().length;
      for (const item of [NEW, NEW_TEMPLATES, newItem('linked')]) {
        assert.ok(await page.waitFor(`${IN_LIBRARY} && !!document.querySelector('${item}')`, 5000), `nothing to click: ${item}`);
        await page.evaluateAll(`${IN_LIBRARY} ? (document.querySelector('${item}').click(), true) : undefined`);
      }
      assert.ok(await page.waitFor(`${IN_VIEW} && !document.getElementById('back').hidden`, 20000), 'the new artifact did not show in the view');
      assert.equal(ctx.daemon.store.list().length, before + 1);
      bar = await viewBar(page);
      assert.match(bar.title, /^(Untitled|未命名)/);
      assert.equal(bar.bar, false, 'the view draws its bar over the new artifact');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('starts a template in the conversation beside the library, with nothing to copy, and shows the words when the host refuses them', { ...T, skip: LIBRARY_BUILT ? false : 'the library page is not built (npm run build)' }, async () => {
    await permit('granted');
    const inLibrary = "location.pathname === '/_open-artifacts/home/library/'";
    const card = homeTemplate('local:talk-brief');
    for (const how of [null, { message: 'refused' }]) {
      const page = await openHost('ok', `${IN_LIBRARY} && !!document.querySelector('${card}')`, [], '', 'library', how);
      try {
        // The page has the view's hello: it knows that what is started goes into the conversation.
        assert.ok(await page.waitFor(`${inLibrary} && document.documentElement.dataset.theme === 'light'`, 5000), 'the library page did not take the view theme');
        const had = new Set(ctx.daemon.store.list().map(a => a.id));
        await page.evaluateAll(`${inLibrary} ? (document.querySelector('${card}').click(), true) : undefined`);
        assert.ok(await page.waitFor(`${inLibrary} && !!document.querySelector('[data-testid=start-submit]:not(:disabled)')`, 10000), 'the start form did not open');
        const form = (await page.evaluateAll(`${inLibrary} ? { submit: document.querySelector('[data-testid=start-submit]').textContent, picker: !!document.querySelector('[data-testid=start-target]'), note: document.querySelector('[data-testid=start-target-note]')?.textContent ?? '' } : undefined`)).find(Boolean);
        assert.deepEqual([form.submit, form.picker], ['Start in this conversation', false], JSON.stringify(form));
        await page.evaluateAll(`${inLibrary} ? (() => {
          const field = document.querySelector('textarea[data-input=material]');
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, 'Tides & the moon');
          field.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })() : undefined`);
        if (!how && process.env.OA_E2E_SHOTS) await page.screenshot(path.join(process.env.OA_E2E_SHOTS, 'panel-form.png'));
        await page.evaluateAll(`${inLibrary} ? (document.querySelector('[data-testid=start-submit]').click(), true) : undefined`);
        assert.ok(await page.waitFor('window.sent.length === 1', 20000), `nothing went into the conversation: ${page.problems.join('; ')}`);
        const made = ctx.daemon.store.list().filter(a => !had.has(a.id));
        assert.equal(made.length, 1, 'one artifact is made');
        const [said] = await page.evaluate('window.sent');
        assert.ok(said.includes(`open-artifacts://artifact/${made[0].id}`), said);
        assert.ok(await page.waitFor(`${inShell(made[0].id)} && !!document.querySelector('header')`, 20000), 'the artifact does not show in the view');
        if (how) {
          assert.ok(await page.waitFor(`${IN_VIEW} && !document.getElementById('notice').hidden`, 5000), 'the refused words are not offered');
          assert.equal((await viewState(page)).addr, said);
        } else {
          await sleep(HELLO_MS + 500);
          assert.equal((await viewState(page)).notice, false, 'the view says something went wrong');
          assert.ok(await page.waitFor(`${inShell(made[0].id)} && document.body.innerText.includes('Tides & the moon')`, 5000), 'the page does not show what was asked');
          assert.ok(await page.waitFor(`${inShell(made[0].id)} && document.body.innerText.includes('Waiting for the agent in this conversation')`, 5000), 'the page does not say whom it waits for');
          assert.equal((await page.evaluateAll(`${inShell(made[0].id)} ? document.body.innerText.includes('No session') : undefined`)).includes(true), false, 'the page says that no session has it');
          if (process.env.OA_E2E_SHOTS) await page.screenshot(path.join(process.env.OA_E2E_SHOTS, 'panel-started.png'));
        }
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    }
  });

  // 2026-12-03: after the Shell switched artifacts or closed to the home page in its frame, the view's bar, Open in
  // browser and Send comments still named the first artifact (#118).
  it('follows the Shell when it switches artifacts or closes to the home page in the view', { ...T, skip: LIBRARY_BUILT ? false : 'the library page is not built (npm run build)' }, async () => {
    await permit('granted');
    const [first, second] = ctx.ids;
    const page = await openHost('ok', IN_PAGE);
    try {
      await goFromShell(page, first, `/a/${second}`);
      assert.ok(await page.waitFor(`${inShell(second)} && !!document.querySelector('iframe')`, 20000), 'the Shell did not switch');
      assert.ok(await page.waitFor(`${IN_VIEW} && document.getElementById('title').textContent === 'Switched to'`, 5000), `the bar stayed on the first artifact: ${JSON.stringify(await viewBar(page))}`);
      assert.equal(await viewMeta(page), `linked · ${ctx.daemon.origin}/a/${second}`);
      // The view follows the frame without loading it again.
      await page.evaluateAll(`${inShell(second)} ? (window.stayed = true) : undefined`);
      await sleep(1000);
      assert.ok((await page.evaluateAll(`${inShell(second)} ? window.stayed === true : undefined`)).includes(true), 'the view loaded the Shell again');

      await clickInView(page, 'send');
      assert.ok(await page.waitFor('window.sent.length === 1', 5000), 'Send comments sent nothing');
      assert.match((await page.evaluate('window.sent'))[0], new RegExp(`open-artifacts://artifact/${second}`));
      await clickInView(page, 'open');
      assert.ok(await page.waitFor('window.opened.length === 1', 5000));
      assert.deepEqual(await page.evaluate('window.opened'), [`${ctx.daemon.origin}/a/${second}`]);

      // Closed to the home page: the card shows it as its library, without the bar.
      await goFromShell(page, second, '/');
      assert.ok(await page.waitFor(inHome(), 20000), 'the home page did not open');
      assert.ok(await page.waitFor(`${IN_VIEW} && document.body.classList.contains('library')`, 5000), `the view did not go to the library: ${JSON.stringify(await viewBar(page))}`);
      assert.equal((await viewBar(page)).bar, false);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('shows the bar for an artifact when the Shell takes no host (another app declared its hosts), and hides it when the Shell closes back', { ...T, skip: LIBRARY_BUILT ? false : 'the library page is not built (npm run build)' }, async () => {
    await permit('granted');
    // Another app's adapter declared the origins it embeds the Shell from: the library page and the Shell take no
    // host_hello from the view.
    const { createHarness } = await import('../packages/harness-kit/src/index.ts');
    const other = await createHarness({ harness: 'other-app', agentName: 'Other', home: process.env.OPEN_ARTIFACTS_HOME, autoStart: false, embed: { origins: ['https://other-app.example'], mode: 'frame' }, open: () => false });
    const page = await openHost('ok', IN_LIBRARY, [], '', 'library');
    try {
      const hosts = async () => (await (await fetch(`${ctx.daemon.origin}/api/open-artifacts.embed`)).json()).hosts;
      for (let i = 0; i < 50 && (await hosts()).length === 0; i++) await sleep(100);
      assert.deepEqual(await hosts(), ['https://other-app.example']);
      // A card navigates the frame itself, as here.
      const [first] = ctx.ids;
      await page.evaluateAll(`${IN_LIBRARY} ? (location.href = '/a/${first}', true) : undefined`);
      assert.ok(await page.waitFor(IN_PAGE, 20000), 'the artifact did not show');
      assert.ok(await page.waitFor(`${IN_VIEW} && !document.body.classList.contains('library')`, 5000), 'the view kept the library');
      // The Shell keeps its close button and draws no home button; after the wait, the view's bar comes back.
      assert.ok(await page.waitFor(`${IN_VIEW} && !document.body.classList.contains('bare')`, HELLO_MS + 3000), 'the view never drew its bar back');
      assert.deepEqual(await shellBar(page, first), { home: false, close: true });
      let bar = await viewBar(page);
      assert.deepEqual([bar.bar, bar.title, bar.back], [true, 'Shown in the chat', true]);

      await goFromShell(page, first, '/');
      assert.ok(await page.waitFor(inHome(), 20000), 'the home page did not open');
      assert.ok(await page.waitFor(`${IN_VIEW} && document.body.classList.contains('library')`, 5000), 'the bar stayed over the home page');
      bar = await viewBar(page);
      assert.deepEqual([bar.bar, bar.back], [false, false]);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
      other.close();
    }
  });
});
