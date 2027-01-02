// End-to-end test of the MCP Apps card a cloud host's `/mcp` serves (`ui://open-artifacts/card.html`,
// `packages/protocol/src/mcp-card.ts`), in Chrome: the real host on a free port with an imported deck and whiteboard, one MCP
// connection of the owner, and a chat app's page that frames the card, sandboxed and under the content policy the card's
// `_meta.ui.csp` asks for, and speaks the host side of MCP Apps.
//
// `ShowArtifact` answers the card a read-only page of the artifact, in `_meta`. The card shows it once the page says it has
// drawn: the deck with its pager, the whiteboard as a picture that opens the artifact. An address that ran out is asked for
// again; under a policy that keeps frames out the card is its title and buttons. An ordinary `snapshot` address stays out
// of every frame. A page has one too: it opens in a browser signed in to nothing, light or dark as the window asks, and
// writes nothing.
//
// Skipped (with the reason) with E2E_BROWSER=0, without Chrome, or before `npm run build`. OA_E2E_SHOTS=<folder> keeps pictures.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { freePort } from './lib/cloudflare.mjs';
import { until } from './lib/http.mjs';
import { CLIENT, connect, mcpClient, ownerSession } from './lib/mcp-host.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const SAMPLES = { slides: 'slides/ferry', whiteboard: 'whiteboard/elements' };
const CARD_URI = 'ui://open-artifacts/card.html';
const PAGE = 'open-artifacts/page';
/** In the card's frame, and in the artifact's page inside it. */
const IN_CARD = "location.pathname === '/card.html'";
const IN_PAGE = "location.hostname.endsWith('.content.localhost')";
const REFUSED = [/Content Security Policy/, /ERR_BLOCKED_BY_CSP/, /ERR_BLOCKED_BY_RESPONSE/, /frame-ancestors/];

const inScript = value => JSON.stringify(value).replace(/</g, '\\u003c');

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/frame-host/client/shell.html', 'dist/server/editors/slides/index.html', 'dist/server/editors/whiteboard/index.html', 'dist/server/support.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `the host's pages are not built (npm run build): no ${missing.join(', ')}` : false;
}

/** A chat app's page: frames the card and answers it, passing its tool calls on to the site. */
function chatPage(cardUrl, result) {
  return `<!doctype html><meta charset="utf-8"><title>Chat</title><style>body{margin:0}iframe{display:block;border:0;width:700px;height:620px}</style>
<iframe id="card" sandbox="allow-scripts allow-same-origin" src="${cardUrl}"></iframe>
<script>
window.asked = [];
const card = document.getElementById('card');
addEventListener('message', async (e) => {
  const m = e.data;
  if (e.source !== card.contentWindow || m?.jsonrpc !== '2.0' || m.method === undefined) return;
  const post = (message) => card.contentWindow.postMessage({ jsonrpc: '2.0', ...message }, '*');
  if (m.id !== undefined) window.asked.push({ method: m.method, params: m.params });
  if (m.method === 'ui/initialize') post({ id: m.id, result: { protocolVersion: m.params.protocolVersion, hostInfo: { name: 'chat', version: '1' }, hostCapabilities: { serverTools: {}, openLinks: {}, message: {} }, hostContext: { theme: 'light', locale: 'en-US' } } });
  else if (m.method === 'ui/notifications/initialized') post({ method: 'ui/notifications/tool-result', params: ${inScript(result)} });
  else if (m.method === 'tools/call') post({ id: m.id, result: await (await fetch('/tool', { method: 'POST', body: JSON.stringify(m.params) })).json() });
  else if (m.id !== undefined) post({ id: m.id, result: {} });
});
</script>`;
}

describe('cloud host: the chat card of a remote MCP connection', { skip: skip() }, () => {
  const ctx = { ids: {}, shown: {} };
  const shots = screenshots();

  /** The card of `type`; `mode`: `blocked` (no frames in the policy), `expired` (the address in the result ran out). */
  const open = (type, ready, mode = '') =>
    ctx.browser.load(`${ctx.chat}/chat?type=${type}&mode=${mode}`, { ready, ignore: [/favicon\.ico/, ...(mode === 'blocked' ? REFUSED : [])], settle: 300 });
  const inCard = async (page, expression) => (await page.evaluateAll(`${IN_CARD} ? (${expression}) : undefined`)).find(v => v !== undefined);
  const asked = async (page, method) => (await page.evaluate('window.asked')).filter(m => m.method === method).map(m => m.params);
  const shownStage = `${IN_CARD} && document.getElementById('stage').classList.contains('ready')`;
  /** Clicks a point of the card's `#id`, `x` and `y` as fractions of it. */
  async function clickInCard(page, id, x = 0.5, y = 0.5) {
    const at = await inCard(page, `(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [r.x + r.width * ${x}, r.y + r.height * ${y}]; })()`);
    await page.click(at[0], at[1]);
  }

  before(async () => {
    const data = path.join(tmpDir('host-mcp-card'), 'data');
    const port = await freePort();
    ctx.app = `http://localhost:${port}`;
    const env = {
      ...process.env,
      OA_DATA_DIR: data, OA_PORT: String(port), OA_BIND: '127.0.0.1', OA_APP_ORIGIN: ctx.app,
      OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`, OA_OAUTH_CLIENTS: JSON.stringify([CLIENT]),
      // The client in ./lib/mcp-host.mjs speaks revision 2026-07-28, which the site answers with its events.
      OA_MCP_EVENTS: 'poll',
    };
    delete env.OA_OWNER_KEY;
    delete env.OA_SIGNING_KEYS;
    for (const [type, sample] of Object.entries(SAMPLES)) {
      const imported = spawnSync(process.execPath, [MAIN, 'import', path.join(repoRoot, 'test-artifacts', sample)], { env, encoding: 'utf8', timeout: 60000 });
      assert.equal(imported.status, 0, `import failed: ${imported.stderr}`);
      ctx.ids[type] = /as (art_[0-9a-z]+)/.exec(imported.stdout)?.[1];
      assert.ok(ctx.ids[type], imported.stdout);
    }
    ctx.log = '';
    ctx.host = spawn(process.execPath, [MAIN, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.host.stdout.on('data', chunk => (ctx.log += chunk));
    ctx.host.stderr.on('data', chunk => (ctx.log += chunk));
    ctx.stopHost = () => ctx.host.exitCode === null && ctx.host.kill('SIGKILL');
    process.on('exit', ctx.stopHost);
    const key = () => /\/auth\/sign-in#key=(\S+)/.exec(ctx.log)?.[1];
    await until(key, 30000);
    assert.ok(key(), `the host printed no sign-in address:\n${ctx.log}`);
    ctx.mcp = mcpClient(ctx.app, await connect(ctx.app, await ownerSession(ctx.app, decodeURIComponent(key()))));

    const { tools } = await ctx.mcp.rpc('tools/list');
    assert.equal(tools.find(tool => tool.name === 'ShowArtifact')._meta.ui.resourceUri, CARD_URI);
    ctx.card = (await ctx.mcp.rpc('resources/read', { uri: CARD_URI })).contents[0];
    for (const [type, id] of Object.entries(ctx.ids)) {
      ctx.shown[type] = await ctx.mcp.rpc('tools/call', { name: 'ShowArtifact', arguments: { url: `open-artifacts://artifact/${id}` } });
      assert.ok(!ctx.shown[type].isError, JSON.stringify(ctx.shown[type]));
    }

    // The chat app's page, and the card on an origin of its own.
    const listen = handler => new Promise((resolve, reject) => {
      const server = http.createServer(handler);
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
    const cardServer = await listen((req, res) => {
      const frames = new URL(req.url, 'http://card').searchParams.get('mode') === 'blocked' ? [] : ctx.card._meta.ui.csp.frameDomains;
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-src ${frames.join(' ') || "'none'"}`,
      }).end(ctx.card.text);
    });
    const cardOrigin = `http://127.0.0.1:${cardServer.address().port}`;
    const chatServer = await listen(async (req, res) => {
      const url = new URL(req.url, 'http://chat');
      if (url.pathname === '/tool') {
        let body = '';
        for await (const chunk of req) body += chunk;
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(await ctx.mcp.rpc('tools/call', JSON.parse(body))));
      }
      if (url.pathname === '/frame') return res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>frame</title><iframe src="${url.searchParams.get('of')}"></iframe>`);
      if (url.pathname !== '/chat') return res.writeHead(404).end();
      const mode = url.searchParams.get('mode');
      const shown = ctx.shown[url.searchParams.get('type')];
      const result = mode === 'expired' ? { ...shown, _meta: { ...shown._meta, [PAGE]: { ...shown._meta[PAGE], until: 1 } } } : shown;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(chatPage(`${cardOrigin}/card.html?mode=${mode}`, result));
    });
    ctx.servers = [cardServer, chatServer];
    ctx.chat = `http://127.0.0.1:${chatServer.address().port}`;
    ctx.browser = await launch({ width: 900, height: 700 });
  });

  after(async () => {
    await ctx.browser?.close();
    for (const server of ctx.servers ?? []) server.close();
    if (ctx.host) {
      const exited = new Promise(resolve => (ctx.host.exitCode !== null ? resolve() : ctx.host.once('exit', resolve)));
      ctx.host.kill('SIGTERM');
      await Promise.race([exited, new Promise(r => setTimeout(r, 5000))]);
      ctx.stopHost();
      process.off('exit', ctx.stopHost);
    }
    removeTmp();
  });

  it('the page is in the result for the card, not in what the model reads', T, () => {
    for (const [type, id] of Object.entries(ctx.ids)) {
      const { content, structuredContent, _meta } = ctx.shown[type];
      const page = new URL(_meta[PAGE].url);
      assert.equal(page.hostname, `${id.replace('_', '-')}.content.localhost`);
      assert.ok(_meta[PAGE].until > Date.now() + 60_000);
      assert.ok(!JSON.stringify([content, structuredContent]).includes(page.pathname.split('/')[2]));
    }
    assert.deepEqual(ctx.card._meta.ui.csp.frameDomains, [`http://*.content.localhost:${new URL(ctx.app).port}`]);
  });

  it('shows the deck and turns its slides in the card, and sends the comments', T, async () => {
    const page = await open('slides', shownStage);
    try {
      assert.ok(await page.waitFor(`${IN_PAGE} && document.body.innerText.includes('The evening ferry')`, 15000), 'the first slide does not show');
      await shots(page, 'site-card-slides.png');
      const next = (await page.evaluateAll(`${IN_PAGE} ? !!document.querySelector('[data-open-artifacts-inline-view]') : undefined`)).find(v => v !== undefined);
      assert.equal(next, true, 'the deck is not at its inline view');
      // A press in the page reaches it (the card's stage is no link here), and the arrow key turns to the next slide.
      await clickInCard(page, 'stage');
      await page.press('ArrowRight');
      assert.ok(await page.waitFor(`${IN_PAGE} && document.body.innerText.includes('Meet at the blue gate')`, 10000), 'the arrow key does not turn the slide');
      assert.deepEqual(await asked(page, 'ui/open-link'), []);
      await clickInCard(page, 'send');
      assert.ok(await page.waitFor(`${IN_CARD} && document.getElementById('send').textContent === 'Sent'`, 5000));
      const [message] = await asked(page, 'ui/message');
      assert.ok(message.content[0].text.includes(ctx.ids.slides), message.content[0].text);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('shows the whiteboard as a picture that opens the artifact', T, async () => {
    const page = await open('whiteboard', shownStage);
    try {
      await shots(page, 'site-card-whiteboard.png');
      await clickInCard(page, 'stage');
      assert.ok(await until(async () => (await asked(page, 'ui/open-link')).length > 0, 5000), 'a press on the picture opens nothing');
      assert.deepEqual(await asked(page, 'ui/open-link'), [{ url: `${ctx.app}/a/${ctx.ids.whiteboard}` }]);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('asks for a new address when the one in the result ran out', T, async () => {
    const page = await open('slides', shownStage, 'expired');
    try {
      assert.deepEqual(await asked(page, 'tools/call'), [{ name: 'ShowArtifact', arguments: { url: `open-artifacts://artifact/${ctx.ids.slides}` } }]);
    } finally {
      await page.close();
    }
  });

  it('is its title and buttons where the app keeps frames out', T, async () => {
    const page = await open('slides', `${IN_CARD} && document.getElementById('stage').hidden && !document.getElementById('open').disabled`, 'blocked');
    try {
      await shots(page, 'site-card-blocked.png');
      await clickInCard(page, 'open');
      assert.ok(await until(async () => (await asked(page, 'ui/open-link')).length > 0, 5000));
      assert.deepEqual(await asked(page, 'ui/open-link'), [{ url: `${ctx.app}/a/${ctx.ids.slides}` }]);
    } finally {
      await page.close();
    }
  });

  it('a snapshot address for the agent\'s own browser stays out of frames', T, async () => {
    const snapshot = await ctx.mcp.tool('Artifact', { action: 'call', url: `open-artifacts://artifact/${ctx.ids.slides}`, name: 'snapshot' });
    const framed = async of => {
      const page = await ctx.browser.load(`${ctx.chat}/frame?of=${encodeURIComponent(of)}`, { ignore: [/favicon\.ico/, ...REFUSED], settle: 1500 });
      try {
        return (await page.evaluateAll(`${IN_PAGE} && document.body.innerText.length > 0`)).includes(true);
      } finally {
        await page.close();
      }
    };
    assert.equal(await framed(snapshot.page_url), false);
    assert.equal(await framed(ctx.shown.slides._meta[PAGE].url), true);
  });

  // The address answered 403 for every page (#219).
  it('a page\'s snapshot address opens for the agent\'s own browser, drawn as asked, and writes nothing', T, async () => {
    const artifact = args => ctx.mcp.tool('Artifact', args);
    const made = await artifact({ action: 'publish', type_url: 'open-artifacts://type/page', title: 'Team poll', capabilities: { db: { rules: [{ path: 'votes', write: 'view' }] }, comments: true, user: true, artifact: true, sample: {} } });
    const fixture = name => fs.readFileSync(path.join(repoRoot, 'e2e', 'fixtures', 'page-site', name), 'utf8');
    const index = fixture('index.html').replace('</style>', '@media (prefers-color-scheme: dark) { body { background: rgb(20, 24, 32); color: rgb(230, 232, 238); } }</style>');
    const wrote = await artifact({ action: 'publish', url: made.url, files: { 'index.html': index, 'logo.svg': fixture('logo.svg') } });
    assert.ok(!wrote.error, JSON.stringify(wrote));
    const vote = await ctx.mcp.tool('ArtifactData', { action: 'set', url: made.url, path: 'votes/ada', data: { choice: 'noodles' } });
    assert.ok(!vote.error, JSON.stringify(vote));
    const inPage = (page, expression) => page.evaluateAll(`/--[a-z2-7]{24}\\./.test(location.hostname) ? (${expression}) : undefined`).then(values => values.find(v => v !== undefined && v !== null), () => undefined);
    for (const [scheme, background] of [['light', 'rgba(0, 0, 0, 0)'], ['dark', 'rgb(20, 24, 32)']]) {
      const look = await artifact({ action: 'call', url: made.url, name: 'snapshot', args: { width: 900, height: 700, scheme } });
      assert.ok(look.page_url, JSON.stringify(look));
      const page = await ctx.browser.load(look.page_url, { ready: 'true', ignore: [/favicon\.ico/, /HTTP 40[134]/, /Failed to load resource/] });
      try {
        await page.colorScheme(scheme);
        assert.ok(await until(async () => (await inPage(page, "document.querySelector('[data-vote=ada]')?.textContent")) === 'noodles', 20000), `it does not show the vote: ${JSON.stringify(await page.evaluateAll('location.href + " " + (document.body?.innerText ?? "").slice(0, 200)'))}`);
        assert.equal(await inPage(page, 'getComputedStyle(document.body).backgroundColor'), background);
        // The rules let every level vote; a look at the page still writes nothing.
        assert.notEqual(await inPage(page, "pageTest.vote('look', 'soup')"), 'ok');
        assert.equal(await inPage(page, "document.querySelector('[data-vote=look]')"), undefined);
        // Nor does it ask a model: refused at once, with nobody's key around it to wait for.
        assert.equal(await inPage(page, "window.openArtifacts.use('sample').then(sample => sample('hi')).then(() => 'answered', e => e?.code)"), 'capability_disabled');
        await shots(page, `site-page-snapshot-${scheme}.png`);
      } finally {
        await page.close();
      }
    }
    const kept = await ctx.mcp.tool('ArtifactData', { action: 'list', url: made.url, path: 'votes' });
    assert.deepEqual(kept.docs?.map(doc => doc.id ?? doc.path), ['ada'], JSON.stringify(kept));
  });
});
