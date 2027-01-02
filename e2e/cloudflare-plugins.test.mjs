// End-to-end test of host plugins on the product Worker under `wrangler dev`. The plugins are bundled at build time
// from a module of their own (`OA_PLUGINS_MODULE=e2e/fixtures/host-plugins/cloudflare-plugins.mjs`, the five examples
// and the guard and media source), built into a folder of their own (`OA_BUILD_DIST=deploy/cloudflare/dist-e2e-plugins`) so
// the other Cloudflare suites' `deploy/cloudflare/dist` is untouched, and chosen at run time by `OA_PLUGINS`.
//
// The Worker sits behind a stand-in sign-in proxy (`e2e/lib/proxy.mjs`), as a company runs it: the proxy adds the
// e-mail header and the shared secret to every request, and the site rechecks its session against them.
// Over HTTP: `header-auth` signs in whoever sends the e-mail header with the shared secret (and nobody without it);
// a session holds only while the proxy says the same person; the admin API lists the plugins for a site admin; `static-groups` makes Bob an editor of Ann's artifact (the site's
// isolate); the guard refuses the archive with its sentence. `http-authz` asks a permission service of this test for
// Cat: when the service takes her role back after the site hub has hibernated, her open page is cut off at once.
// In Chrome (skipped with E2E_BROWSER=0): Bob opens Ann's artifact; the framed page's session, answered by the
// artifact's own Durable Object (another isolate, with its own copy of the plugins), says editor, and his edit is
// taken.
//
// Skipped (with the reason) when deploy/cloudflare has no node_modules.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { SITE_MEDIA_ROUTE } from '@openartifactsai/protocol';
import { wavOf } from './fixtures/host-plugins/media-house.mjs';
import { findChrome, launch } from './lib/browser.mjs';
import { buildSeparateWorkers, DEPLOY, freePort, startWrangler, wranglerMissing, zipFolder } from './lib/cloudflare.mjs';
import { abilities } from './lib/host-page.mjs';
import { requestWithHost, until } from './lib/http.mjs';
import { startSignInProxy } from './lib/proxy.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 300000 };
const SAMPLE = path.join(repoRoot, 'test-artifacts', 'whiteboard', 'elements');
const MODULE = path.join(repoRoot, 'e2e', 'fixtures', 'host-plugins', 'cloudflare-plugins.mjs');
const DIST = path.join(DEPLOY, 'dist-e2e-plugins');
const SIGNING_KEY = randomBytes(32).toString('hex');
const SECRET = randomBytes(24).toString('hex');
const REFUSAL = 'Downloads are turned off on this site; ask an administrator.';
const ANN = 'ann@corp.example';
const BOB = 'bob@corp.example';
const CAT = 'cat@corp.example';
const IGNORE = [/favicon\.ico/];
const DRAWN = "location.hostname.endsWith('.content.localhost') && document.getElementById('root')?.childElementCount > 0";

function browserSkip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/server/editors/whiteboard/index.html', 'dist/server/support.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `the host's pages are not built (npm run build): no ${missing.join(', ')}` : false;
}

/** Builds the Workers with the test plugins into `DIST`; answers the wrangler config to serve them with. */
function buildWithPlugins() {
  const { config, stdout } = buildSeparateWorkers({ dist: DIST, name: 'open-artifacts-e2e-plugins', env: { OA_PLUGINS_MODULE: MODULE } });
  assert.match(stdout, /host plugins from .*cloudflare-plugins\.mjs/);
  return config;
}

describe('cloudflare: host plugins bundled into the Worker, under wrangler dev', { skip: wranglerMissing() }, () => {
  const ctx = { sessions: {} };
  /** A request through the proxy as `email` (null: nobody), with that person's site session once they have one. */
  const as = (email, route, init = {}) => {
    const write = init.method && init.method !== 'GET';
    const cookies = [email ? `e2e_who=${encodeURIComponent(email)}` : '', email && ctx.sessions[email] ? `oa_session=${ctx.sessions[email]}` : ''].filter(Boolean).join('; ');
    return fetch(`${ctx.app}${route}`, { ...init, redirect: 'manual', headers: { ...(cookies ? { cookie: cookies } : {}), ...(write ? { origin: ctx.app } : {}), ...(init.headers ?? {}) } });
  };
  const signIn = async email => {
    const me = await as(email, '/api/open-artifacts.auth.me');
    assert.equal(me.status, 200);
    const session = (me.headers.getSetCookie?.() ?? []).map(line => line.split(';')[0]).find(pair => pair.startsWith('oa_session='));
    if (session) ctx.sessions[email] = session.slice('oa_session='.length);
    return me.json();
  };

  before(async () => {
    const config = buildWithPlugins();
    ctx.state = tmpDir('cloudflare-plugins');
    ctx.port = await freePort();
    ctx.workerPort = await freePort();
    ctx.app = `http://localhost:${ctx.port}`;
    // The permission service: a role for those it knows, and nothing to say of the others.
    ctx.roles = new Map();
    ctx.service = http.createServer(async (req, res) => {
      const { user } = JSON.parse((await req.toArray()).join(''));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(ctx.roles.has(user.email) ? { role: ctx.roles.get(user.email) } : {}));
    });
    await new Promise(resolve => ctx.service.listen(0, '127.0.0.1', resolve));
    const list = [
      { use: 'header-auth', config: { secret: { env: 'PROXY_SECRET' } } },
      { use: 'static-groups', config: { groups: { design: BOB }, roles: { design: `editor:${ANN}` } } },
      { use: 'no-export' },
      { use: 'http-authz', config: { url: `http://127.0.0.1:${ctx.service.address().port}/`, secret: { env: 'AUTHZ_SECRET' } } },
      { use: 'media-house' },
    ];
    ctx.proxy = await startSignInProxy(ctx.port, ctx.workerPort, SECRET);
    ctx.server = await startWrangler({
      port: ctx.workerPort,
      state: ctx.state,
      config,
      vars: {
        OA_APP_ORIGIN: ctx.app,
        OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${ctx.port}`,
        OA_SIGNING_KEYS: SIGNING_KEY,
        // The owner-key sign-in stays on (the default); a Worker needs its key set.
        OA_OWNER_KEY: `owner-${randomBytes(12).toString('hex')}`,
        OA_OWNERS: ANN,
        OA_SIGNUP: 'open',
        OA_PLUGINS: JSON.stringify(list),
        PROXY_SECRET: SECRET,
        AUTHZ_SECRET: SECRET,
        OA_DEBUG_STATS: '1',
      },
      ready: async origin => (await fetch(`${origin}/__open-artifacts/health`)).status === 200,
    });
    await signIn(ANN);
    const made = await as(ANN, '/api/open-artifacts.artifacts.import', { method: 'POST', headers: { 'content-type': 'application/zip' }, body: await zipFolder(SAMPLE) });
    assert.equal(made.status, 201, await made.clone().text());
    ctx.artifact = await made.json();
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.server?.stop();
    ctx.proxy?.close();
    ctx.service?.close();
    fs.rmSync(DIST, { recursive: true, force: true });
    removeTmp();
  });

  it('header-auth signs in with the secret, and nobody without it; the admin API lists the bundled plugins', T, async () => {
    const bob = await signIn(BOB);
    assert.equal(bob.principal.kind, 'user');
    assert.equal(bob.principal.email, BOB);
    assert.equal(bob.site?.brand?.name, 'Acme Artifacts');
    // Straight to the Worker, with a guessed secret: nobody.
    // (Under the app's name: fetch would send the listener's, which is not the site's.)
    const forged = await requestWithHost(`http://127.0.0.1:${ctx.workerPort}/api/open-artifacts.auth.me`, new URL(ctx.app).host, { headers: { 'x-forwarded-email': 'ceo@corp.example', 'x-proxy-secret': 'guess' } });
    assert.equal(forged.status, 200, forged.body);
    assert.equal(JSON.parse(forged.body).principal.kind, 'anonymous');
    // Bob's session with the proxy now saying Ann (someone else at this browser): Ann's. With the proxy saying no one
    // (signed out upstream): nobody, and the session is gone.
    const other = await fetch(`${ctx.app}/api/open-artifacts.auth.me`, { headers: { cookie: `e2e_who=${encodeURIComponent(ANN)}; oa_session=${ctx.sessions[BOB]}` } });
    assert.equal((await other.json()).principal.email, ANN);
    await signIn(BOB);
    const gone = await fetch(`${ctx.app}/api/open-artifacts.auth.me`, { headers: { cookie: `oa_session=${ctx.sessions[BOB]}` } });
    assert.equal((await gone.json()).principal.kind, 'anonymous');
    delete ctx.sessions[BOB];
    assert.equal((await signIn(BOB)).principal.email, BOB);
    const plugins = await as(ANN, '/api/open-artifacts.admin.plugins');
    assert.equal(plugins.status, 200);
    const text = await plugins.text();
    assert.ok(!text.includes(SECRET));
    assert.deepEqual(JSON.parse(text).plugins.map(p => p.id), ['header-auth', 'static-groups', 'no-export', 'http-authz', 'media-house']);
    assert.equal((await as(BOB, '/api/open-artifacts.admin.plugins')).status, 403);
  });

  it("static-groups makes Bob an editor of Ann's artifact; the guard refuses the archive with its sentence", T, async () => {
    const view = await as(BOB, `/api/open-artifacts.artifact?id=${ctx.artifact.id}`);
    assert.equal(view.status, 200, await view.clone().text());
    assert.equal((await view.json()).role, 'editor');
    const archive = await as(ANN, `/api/open-artifacts.artifact.archive?id=${ctx.artifact.id}`);
    assert.equal(archive.status, 403);
    assert.deepEqual(await archive.json(), { code: 'not_granted', message: REFUSAL });
  });

  it("the site's media plugin makes an editor a sound effect and counts it toward the artifact's limit", T, async () => {
    const artifact = ctx.artifact.id;
    const make = (email) => as(email, SITE_MEDIA_ROUTE, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ artifact, request: { kind: 'sfx', prompt: 'A chime', seconds: 1 } }),
    });
    const response = await make(BOB);
    assert.equal(response.status, 200, await response.clone().text());
    const { made } = await response.json();
    assert.equal(made.model, 'house-chime');
    assert.equal(made.files[0].mime, 'audio/wav');
    assert.deepEqual(Buffer.from(made.files[0].data, 'base64'), wavOf(1));
    const { hour } = await (await as(ANN, `${SITE_MEDIA_ROUTE}?artifact=${artifact}`)).json();
    assert.deepEqual(hour.sfx, { calls: 1, limit: 1 });
    const over = await make(ANN);
    assert.equal(over.status, 429);
    assert.equal((await over.json()).code, 'rate_limited');
  });

  it('a role the permission service takes back while the site hub is asleep closes the open page', T, async t => {
    ctx.roles.set(CAT, 'editor');
    assert.equal((await signIn(CAT)).principal.email, CAT);
    const boot = await as(CAT, `/api/open-artifacts.artifacts.boot?id=${ctx.artifact.id}`);
    assert.equal(boot.status, 200, await boot.clone().text());
    const ws = new WebSocket(`${(await boot.json()).pageUrl.replace(/^http/, 'ws')}_api/events?client=cat`);
    const closed = new Promise(resolve => ws.addEventListener('close', resolve, { once: true }));
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('the page did not connect')), { once: true });
    });
    const hub = async () => (await (await fetch(`${ctx.app}/__open-artifacts/stats`)).json()).hub.instance;
    const before = await hub();
    let slept = false;
    for (let i = 0; i < 4 && !slept; i++) {
      await new Promise(resolve => setTimeout(resolve, 20_000));
      slept = (await hub()) !== before;
    }
    if (!slept) return t.skip('the hub did not hibernate here');
    assert.equal(ws.readyState, WebSocket.OPEN);
    ctx.roles.set(CAT, null);
    const body = '{}';
    const told = await fetch(`${ctx.app}/plugins/http-authz/invalidate`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-oa-signature': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}` }, body });
    assert.equal(told.status, 200, await told.clone().text());
    assert.ok(await until(() => ws.readyState !== WebSocket.OPEN, 5000, 50), 'her page is still connected 5 s after');
    await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 1000))]);
    ws.close();
  });

  it("inside the artifact's room, Bob's framed page is an editor's: its session says so and his edit is taken", { ...T, skip: browserSkip() }, async () => {
    ctx.browser = await launch();
    const first = await ctx.browser.load(`${ctx.app}/__open-artifacts/health`, { ready: 'true', ignore: IGNORE });
    await first.cdp('Network.setCookie', { name: 'e2e_who', value: encodeURIComponent(BOB), url: ctx.app, httpOnly: true, sameSite: 'Lax' });
    await first.cdp('Network.setCookie', { name: 'oa_session', value: ctx.sessions[BOB], url: ctx.app, httpOnly: true, sameSite: 'Lax' });
    await first.close();
    const page = await ctx.browser.load(`${ctx.app}/a/${ctx.artifact.id}`, { ready: DRAWN, timeout: 60000, ignore: IGNORE });
    assert.deepEqual(await abilities(page), { role: 'editor', comment: 200, edit: 200 });
    await page.close();
  });
});
