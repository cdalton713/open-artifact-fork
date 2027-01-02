// End-to-end test of a page's picture from a tool of a connector, in Chrome: a real daemon (in this process, from source,
// in a temporary home) whose connectors.json names a stdio MCP server (e2e/fixtures/media-tools/media-mcp.mjs, a
// "studio" that answers a picture by address), and a local https server for that address (its certificate made by the
// test, trusted by this daemon only, its name pointed at this computer for this daemon only). The person has bound the
// tool as their picture source (`media.set`). Nothing reaches a service.
//
//  (f) A page's picture from the bound tool goes through the media consent dialog in the Shell (answered with the real
//      mouse), then is stored and loads from `/_blob/`.
//
// The other cases, (a)-(e), (g) and (h) (what is listed and refused, what the agent gets of every kind, where a tool's
// file may come from), need no browser: packages/daemon/test/media-connector-tools.test.ts.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { api, readDaemon } from '@openartifactsai/harness-kit';
import { findChrome, launch } from './lib/browser.mjs';
import { clickOn } from './lib/host-page.mjs';
import { selfSignedCert } from './lib/self-signed-cert.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const STUDIO = path.join(repoRoot, 'e2e', 'fixtures', 'media-tools', 'media-mcp.mjs');
const PAGE_FILE = path.join(repoRoot, 'e2e', 'fixtures', 'page-media', 'index.html');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
/** In the page's own frame. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost') && !!window.runs";
const built = () => fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html'));
const skip = () => (browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : built() ? false : 'the Shell is not built (npm run build)');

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, what = 'a condition') {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

describe('a media source that binds a tool of a connector', { skip: skip() }, () => {
  const ctx = { grantAsks: [], restore: {} };
  const call = (tool, args) => ctx.daemon.tools.call(tool, args, ctx.caller);
  const studioCalls = () =>
    fs.existsSync(ctx.studioLog)
      ? fs.readFileSync(ctx.studioLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
      : [];

  before(async () => {
    const tmp = tmpDir('media-tools');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    const set = (name, value) => {
      if (!(name in ctx.restore)) ctx.restore[name] = process.env[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_MODELS', 'OPEN_ARTIFACTS_MEDIA_PROVIDERS', 'OPEN_ARTIFACTS_CONNECTORS']) set(name, undefined);
    for (const name of Object.keys(process.env)) if (/_API_KEY$|^OPENAI_|^ELEVENLABS_|^GEMINI_|^GOOGLE_|^MINIMAX_/.test(name)) set(name, undefined);
    ctx.home = path.join(tmp, 'home');
    fs.mkdirSync(ctx.home, { recursive: true });
    set('OPEN_ARTIFACTS_HOME', ctx.home);
    set('OPEN_ARTIFACTS_USER_TYPES', path.join(tmp, 'types'));
    set('OPEN_ARTIFACTS_TYPE_SERVER_HOME', path.join(tmp, 'servers'));
    set('OPEN_ARTIFACTS_REGISTRY', 'http://127.0.0.1:9/');
    set('npm_config_registry', 'http://127.0.0.1:9/');

    // The address the picture tool answers: this test's own https server, under a name only this daemon resolves.
    const { cert, key } = selfSignedCert(['files.media.test']);
    ctx.files = createServer({ cert, key }, (req, res) => {
      if (req.url === '/a.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
      res.writeHead(404).end();
    });
    await new Promise((done) => ctx.files.listen(0, '127.0.0.1', done));
    const filesOrigin = `https://files.media.test:${ctx.files.address().port}`;

    ctx.studioLog = path.join(tmp, 'studio-calls.jsonl');
    fs.writeFileSync(
      path.join(ctx.home, 'connectors.json'),
      JSON.stringify({ mcpServers: { studio: { command: process.execPath, args: [STUDIO], env: { MEDIA_MCP_LOG: ctx.studioLog, MEDIA_MCP_FILES: filesOrigin } } } }),
    );
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({
      port: await freePort(),
      idleMs: 0,
      quiet: true,
      browse: null,
      harnessCli: async () => [],
      mediaToolFetch: { ca: cert, resolve: async () => [{ address: '127.0.0.1', family: 4 }], allowPrivateHosts: ['files.media.test'] },
    });
    const libraryEvent = ctx.daemon.libraryEvent.bind(ctx.daemon);
    ctx.daemon.libraryEvent = (event) => {
      if (event.type === 'grant/ask') ctx.grantAsks.push(event);
      return libraryEvent(event);
    };
    ctx.state = await readDaemon(ctx.home);
    // The person binds the tool as their picture source, as Settings does.
    const pictures = { kinds: ['image'], tool: { server: 'studio', name: 'draw_url' }, map: { image: { args: { prompt: '{prompt}' }, result: { from: ['url'] } } } };
    const saved = await api(ctx.state, 'media.set', { name: 'studio-pictures', source: pictures, makeDefault: ['image'] });
    assert.equal(saved.sources?.find((s) => s.name === 'studio-pictures')?.available, true, JSON.stringify(saved));
    ctx.caller = { harness: 'dsh', session: 'e2e-media-tools', workspace };
    const made = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Lighthouse', capabilities: { media: true }, open: 'never' });
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    await call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': fs.readFileSync(PAGE_FILE, 'utf8') } });
    const record = ctx.daemon.store.require(made.url);
    ctx.page = { ...made, id: record.id, root: record.root, view: `${ctx.daemon.origin}/a/${record.id}` };
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    ctx.files?.close();
    for (const [name, value] of Object.entries(ctx.restore)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    removeTmp();
  });

  const STILL = "!document.querySelector('[data-starting-style], [data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')";
  const inPage = async (page, expression) => (await page.evaluateAll(`(${IN_PAGE}) ? (${expression}) : undefined`).catch(() => [])).find((v) => v !== undefined);
  async function pointOf(page, selector) {
    const rects = await page.evaluateAll(`(() => {
      if (${IN_PAGE}) { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r && { page: [r.x + r.width / 2, r.y + r.height / 2] }; }
      const f = document.querySelector('iframe'); if (!f) return undefined;
      const r = f.getBoundingClientRect(); return { frame: [r.x + f.clientLeft, r.y + f.clientTop] };
    })()`);
    const inner = rects.find((r) => r?.page)?.page;
    assert.ok(inner, `no ${selector} in the page`);
    return rects.filter((r) => r?.frame).reduce(([x, y], f) => [x + f.frame[0], y + f.frame[1]], inner);
  }

  it("(f) a page's picture from the bound tool asks in the Shell first, then is stored and loads", T, async () => {
    const drawn = studioCalls().filter((c) => c.tool === 'draw_url').length;
    ctx.browser = await launch({ width: 1280, height: 800 });
    const page = await ctx.browser.load(ctx.page.view, { ready: `(${IN_PAGE}) && document.getElementById('status')?.dataset.ready === '1'`, ignore: [/favicon\.ico/] });
    await page.colorScheme('light');
    const limits = await inPage(page, 'window.limits');
    assert.equal(limits?.image?.name, 'studio-pictures', JSON.stringify(limits));
    await page.cdp('Page.bringToFront', {});
    await page.click(...(await pointOf(page, '#picture')));
    await until(async () => ((await inPage(page, 'window.runs.length')) ?? 0) >= 1, 5000, 'the page to start a run');
    assert.ok(await page.waitFor(`window === window.top && document.querySelector('[data-grant-media]') && ${STILL}`, 20000), 'the consent dialog opens');
    assert.equal(ctx.grantAsks.filter((a) => a.artifactId === ctx.page.id).length, 1);
    assert.equal(studioCalls().filter((c) => c.tool === 'draw_url').length, drawn, 'the tool waits for the person: nothing more is drawn yet');
    await clickOn(page, "document.querySelector('[data-grant-allow]')", 'Allow this page');
    assert.ok(await page.waitFor("window === window.top && !document.querySelector('[role=dialog]')", 10000), 'the consent dialog closes');
    const run = await until(async () => {
      const value = await inPage(page, 'JSON.parse(JSON.stringify(window.runs[0] ?? null))');
      return value?.ended ? value : null;
    }, 30000, 'the run to end');
    assert.equal(run.error, undefined, JSON.stringify(run.error));
    assert.match(run.result.images[0].ref, /^\/_blob\/[0-9a-f]{32}$/);
    assert.deepEqual(run.loaded, { w: 1, h: 1 }, 'the picture loads in the page');
    assert.equal(run.provenance?.by, 'page');
    assert.equal(run.provenance?.name, 'studio-pictures');
    assert.equal(studioCalls().filter((c) => c.tool === 'draw_url').length, drawn + 1);
    assert.equal(studioCalls().some((c) => c.tool === 'secret'), false, 'a tool outside the bindings is never called');
  });
});
