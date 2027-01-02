// PWA installability, Service Worker caching and offline fallback in Chrome, on both the local daemon and a
// self-hosted Node site (preserving the #212 Design `#preview-` standalone manifest):
//
//  (a) Local daemon (`http://127.0.0.1:<port>`): valid `/manifest.webmanifest` via CDP `Page.getAppManifest` and
//      `Page.getInstallabilityErrors`, 192/512/maskable/apple-touch PNG icons load cleanly, `/sw.js` activates with
//      root scope, Cache Storage keeps only `/_open-artifacts/{home,shell}/assets/*` and built-in icons (never `/api/*`
//      or HTML documents), and a daemon that stopped while the browser stays online renders `#oa-offline`, which says
//      that Open Artifacts is not running and opens the Library by itself once the daemon answers again.
//  (b) Self-hosted Node site (`http://localhost:<port>`): site name in `/manifest.webmanifest`, installable with zero
//      installability errors, regular Shell `/a/<id>` links `/manifest.webmanifest` and caches Shell assets, a site that
//      is away and a browser without a network each show `#oa-offline` in their own words and recover, a WebKit browser
//      gets no manifest on `/a/<id>` (its icon opens the artifact) but keeps the home page's, and hosted Design
//      `#preview-` keeps its single `data:` manifest alone.
//  (c) A type's own server, with no daemon: the icon its page declares is there.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { freePort, zipFolder } from './lib/cloudflare.mjs';
import { until } from './lib/http.mjs';
import { startSignInProxy } from './lib/proxy.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const HEADER_AUTH = path.join(repoRoot, 'examples', 'host-plugins', 'header-auth.mjs');
const DESIGN_TYPE = path.join(repoRoot, 'artifact-types', 'design');
const DESIGN_FIXTURE = path.join(repoRoot, 'e2e', 'fixtures', 'design');
const ANN = 'ann@corp.example';
const shots = screenshots();
const snap = async (page, name) => {
  if (!shots.dir) return;
  await page.cdp('Page.bringToFront', {});
  await page.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
  await shots(page, name);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = [
    'dist/daemon/home/index.html',
    'dist/daemon/home/library/index.html',
    'dist/daemon/shell/index.html',
    'dist/daemon/shell/pwa/icon-192.png',
    'dist/daemon/shell/pwa/icon-512.png',
    'dist/daemon/shell/pwa/icon-maskable-512.png',
    'dist/daemon/shell/pwa/apple-touch-icon.png',
    'artifact-types/design/scripts/cli.mjs',
  ];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `the Shell/PWA assets are not built (npm run build): no ${missing.join(', ')}` : false;
}

/**
 * A tiny reverse proxy in front of `target` whose `setOffline(true)` destroys incoming sockets so both the page and
 * its Service Worker experience a real network failure, and `setOffline(false)` restores connectivity.
 */
async function startToggleProxy(targetUrl) {
  const backend = new URL(targetUrl);
  let offline = false;
  const server = http.createServer((req, res) => {
    if (offline) {
      req.socket.destroy();
      return;
    }
    const headers = { ...req.headers, host: backend.host };
    const out = http.request(
      { hostname: backend.hostname, port: backend.port, path: req.url, method: req.method, headers },
      up => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    out.on('error', () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(out);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    setOffline(next) {
      offline = next;
    },
    close() {
      server.closeAllConnections?.();
      server.close();
    },
  };
}

/** Starts a local daemon in an isolated OPEN_ARTIFACTS_HOME and returns its URL and stop handle. */
async function startLocalDaemon(dir) {
  const home = path.join(dir, 'oa-home');
  fs.mkdirSync(home, { recursive: true });
  const env = { ...process.env, OPEN_ARTIFACTS_HOME: home };
  const cli = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
  const child = spawn(process.execPath, [cli, 'daemon', 'run', '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', c => (log += c));
  child.stderr.on('data', c => (log += c));
  const kill = () => child.exitCode === null && child.kill('SIGKILL');
  process.on('exit', kill);
  const stateFile = path.join(home, 'daemon.json');
  await until(() => fs.existsSync(stateFile) || child.exitCode !== null, 20000);
  assert.equal(child.exitCode, null, `local daemon did not start:\n${log}`);
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  return {
    url: state.url,
    async close() {
      const exited = new Promise(resolve => (child.exitCode !== null ? resolve() : child.once('exit', resolve)));
      child.kill('SIGTERM');
      await Promise.race([exited, sleep(5000)]);
      kill();
      process.off('exit', kill);
    },
  };
}

/** Starts a real Node host behind the sign-in proxy. */
async function startSite(dir) {
  const secret = randomBytes(24).toString('hex');
  const hostPort = await freePort();
  const port = await freePort();
  const app = `http://localhost:${port}`;
  const all = {
    ...process.env,
    OA_DATA_DIR: path.join(dir, 'data'),
    OA_PORT: String(hostPort),
    OA_BIND: '127.0.0.1',
    OA_APP_ORIGIN: app,
    OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`,
    OA_SIGNUP: 'open',
    OA_OWNERS: ANN,
    OA_SITE_NAME: 'Acme Artifacts',
    OA_PLUGINS: JSON.stringify([{ use: HEADER_AUTH, config: { secret: { env: 'PROXY_SECRET' } } }]),
    PROXY_SECRET: secret,
  };
  for (const key of ['OA_OWNER_KEY', 'OA_SIGNING_KEYS', 'OA_PLUGINS_FILE', 'OA_LINK_MAX_ROLE', 'OA_GUESTS']) delete all[key];
  let log = '';
  const host = spawn(process.execPath, [MAIN, 'serve'], { env: all, stdio: ['ignore', 'pipe', 'pipe'] });
  host.stdout.on('data', chunk => (log += chunk));
  host.stderr.on('data', chunk => (log += chunk));
  const kill = () => host.exitCode === null && host.kill('SIGKILL');
  process.on('exit', kill);
  await until(() => /plugins: /.test(log) || host.exitCode !== null, 30000);
  assert.equal(host.exitCode, null, `the host did not start:\n${log}`);
  let siteOffline = false;
  const rawProxy = await startSignInProxy(port, hostPort, secret);
  // Wrap the site's proxy listener so we can simulate real connectivity loss for both the page and its Service Worker.
  const proxyServer = rawProxy.server ?? rawProxy;
  const listeners = proxyServer.listeners('request');
  proxyServer.removeAllListeners('request');
  proxyServer.on('request', (req, res) => {
    if (siteOffline) {
      req.socket.destroy();
      return;
    }
    for (const fn of listeners) fn.call(proxyServer, req, res);
  });
  const sessions = {};
  const as = async (email, route, init = {}) => {
    const cookies = [email ? `e2e_who=${encodeURIComponent(email)}` : '', email && sessions[email] ? sessions[email] : ''].filter(Boolean).join('; ');
    const write = init.method && init.method !== 'GET';
    return fetch(`${app}${route}`, { ...init, redirect: 'manual', headers: { ...(cookies ? { cookie: cookies } : {}), ...(write ? { origin: app } : {}), ...(init.headers ?? {}) } });
  };
  const me = await as(ANN, '/api/open-artifacts.auth.me');
  assert.equal(me.status, 200);
  const session = (me.headers.getSetCookie?.() ?? []).map(line => line.split(';')[0]).find(pair => pair.startsWith('oa_session='));
  if (session) sessions[ANN] = session;
  return {
    app,
    as,
    sessions,
    setOffline(next) {
      siteOffline = next;
    },
    async close() {
      rawProxy?.close();
      const exited = new Promise(resolve => (host.exitCode !== null ? resolve() : host.once('exit', resolve)));
      host.kill('SIGTERM');
      await Promise.race([exited, sleep(5000)]);
      kill();
      process.off('exit', kill);
    },
  };
}

/** Prepares a design zip with a phone artboard so `#preview-phone` can be verified alongside regular Shell pages. */
async function designWithPhoneZip(dir) {
  const copy = path.join(dir, 'design-sample');
  fs.cpSync(DESIGN_FIXTURE, copy, { recursive: true });
  const canvasPath = path.join(copy, 'project', 'canvas.json');
  const canvas = JSON.parse(fs.readFileSync(canvasPath, 'utf8'));
  const mainHtml = fs.readFileSync(path.join(copy, 'project', 'Main.dc.html'), 'utf8');
  fs.writeFileSync(path.join(copy, 'project', 'Phone.dc.html'), mainHtml.replace('Smoke canvas', 'Phone preview'));
  canvas.boards['Phone.dc.html'] = { x: 1000, y: 0, w: 390, h: 844 };
  canvas.order.push('Phone.dc.html');
  fs.writeFileSync(canvasPath, JSON.stringify(canvas, null, 2));
  return zipFolder(copy);
}

const heading = page => page.evaluate("document.querySelector('#oa-offline h1')?.textContent ?? ''");
const OFFLINE_PAGE = "Boolean(document.getElementById('oa-offline'))";
/** Cuts or restores the browser's own network (`navigator.onLine`), which is not whether a server answers. */
const browserOffline = (page, offline) =>
  page.cdp('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: offline ? 0 : -1, uploadThroughput: offline ? 0 : -1 });

/** Reads every URL currently cached across all Cache Storage buckets in the page. */
async function cachedPaths(page) {
  return page.evaluate(`(async () => {
    const names = await caches.keys();
    const out = {};
    for (const name of names) {
      const cache = await caches.open(name);
      const reqs = await cache.keys();
      out[name] = reqs.map(r => new URL(r.url).pathname).sort();
    }
    return out;
  })()`);
}

describe('PWA installability, caching and offline fallback', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    ctx.dir = tmpDir('pwa-e2e');
    ctx.daemon = await startLocalDaemon(ctx.dir);
    ctx.daemonProxy = await startToggleProxy(ctx.daemon.url);
    ctx.site = await startSite(ctx.dir);
    const zip = await designWithPhoneZip(ctx.dir);
    const imported = await ctx.site.as(ANN, '/api/open-artifacts.artifacts.import', {
      method: 'POST',
      headers: { 'content-type': 'application/zip' },
      body: zip,
    });
    assert.equal(imported.status, 201, await imported.clone().text());
    ctx.designId = (await imported.json()).id;
  }, T);

  after(async () => {
    await ctx.browserLocal?.close();
    await ctx.browserSite?.close();
    ctx.daemonProxy?.close();
    await ctx.site?.close();
    await ctx.daemon?.close();
    removeTmp(ctx.dir);
  });

  it('makes the local Library installable, caches only static assets, and shows the offline screen when disconnected', T, async () => {
    ctx.browserLocal = await launch({ width: 1100, height: 760 });
    const origin = ctx.daemonProxy.url;
    const page = await ctx.browserLocal.load(`${origin}/`, {
      ready: "Boolean(document.querySelector('[data-testid=open-artifacts-page]'))",
      timeout: 30000,
    });

    // Built-in manifest & zero Chrome installability errors.
    const appManifest = await page.cdp('Page.getAppManifest', {});
    assert.equal(appManifest.url, `${origin}/manifest.webmanifest`);
    assert.deepEqual(appManifest.errors ?? [], []);
    const parsed = JSON.parse(appManifest.data);
    assert.equal(parsed.name, 'Open Artifacts');
    assert.equal(parsed.display, 'standalone');
    assert.equal(parsed.start_url, '/');
    const install = await page.cdp('Page.getInstallabilityErrors', {});
    assert.deepEqual(install.installabilityErrors ?? [], [], `installability errors: ${JSON.stringify(install)}`);

    // Light/dark theme-color and apple-touch-icon present & loadable.
    const meta = await page.evaluate(`({
      light: document.querySelector('meta[name="theme-color"][media*="light"]')?.content ?? null,
      dark: document.querySelector('meta[name="theme-color"][media*="dark"]')?.content ?? null,
      touch: document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href') ?? null,
    })`);
    assert.deepEqual(meta, {
      light: '#f2f2f0',
      dark: '#1a1a19',
      touch: '/_open-artifacts/shell/pwa/apple-touch-icon.png',
    });
    for (const icon of parsed.icons) {
      const res = await fetch(new URL(icon.src, origin));
      assert.equal(res.status, 200, icon.src);
      assert.equal(res.headers.get('content-type'), 'image/png', icon.src);
    }

    // Service Worker registers, activates, and controls after reload.
    const swUrl = await page.evaluate(`navigator.serviceWorker.ready.then(r => ({ script: r.active?.scriptURL ?? null, scope: r.scope }))`);
    assert.equal(swUrl.script, `${origin}/sw.js`);
    assert.equal(swUrl.scope, `${origin}/`);

    // Reload so static assets flow through the controlling Service Worker; mark the old document so waitFor waits for the new one.
    await page.evaluate('window.__oaBeforeReload = 1');
    await page.cdp('Page.reload', {});
    assert.ok(
      await page.waitFor("!window.__oaBeforeReload && Boolean(navigator.serviceWorker.controller && document.querySelector('[data-testid=open-artifacts-page]'))", 20000),
      'local Library did not finish reloading under Service Worker control',
    );
    await snap(page, 'pwa-local-online.png');

    // Only hashed home/shell assets and PWA icons enter Cache Storage; API and HTML stay out.
    const buckets = await cachedPaths(page);
    const cacheNames = Object.keys(buckets).filter(k => k.startsWith('open-artifacts-static-'));
    assert.equal(cacheNames.length, 1, `expected one versioned static cache: ${JSON.stringify(buckets)}`);
    const paths = buckets[cacheNames[0]];
    assert.ok(paths.some(p => p.startsWith('/_open-artifacts/home/assets/')), `expected home assets cached: ${JSON.stringify(paths)}`);
    assert.equal(paths.some(p => p === '/' || p.startsWith('/api/') || p.startsWith('/a/')), false, `dynamic paths must not be cached: ${JSON.stringify(paths)}`);

    // The daemon stops (it does by itself when idle) while the browser stays online, so no `online` event ever comes:
    // the page says what is wrong, stays while nothing answers, and opens the Library once the daemon is back.
    ctx.daemonProxy.setOffline(true);
    await page.cdp('Page.reload', {});
    assert.ok(await page.waitFor(OFFLINE_PAGE, 15000), 'the fallback page #oa-offline did not render for the local Library');
    assert.equal(await page.evaluate('navigator.onLine'), true);
    assert.equal(await heading(page), 'Open Artifacts isn’t running');
    await snap(page, 'pwa-local-offline.png');
    await page.evaluate('window.__oaSameDocument = 1');
    await sleep(4000);
    assert.equal(await page.evaluate('window.__oaSameDocument === 1'), true, 'the fallback page reloaded while the daemon was still away');

    ctx.daemonProxy.setOffline(false);
    assert.ok(
      await page.waitFor("Boolean(document.querySelector('[data-testid=open-artifacts-page]'))", 20000),
      'the local Library did not open by itself once the daemon answered again',
    );
    await page.close();
  });

  it('makes a hosted site installable, serves offline fallback for Shell pages, and preserves #212 Design #preview-', T, async () => {
    ctx.browserSite = await launch({ width: 1100, height: 760 });
    const blank = await ctx.browserSite.load('about:blank', { ready: 'true', timeout: 10000 });
    const sessionValue = (ctx.site.sessions[ANN] ?? '').replace(/^oa_session=/, '');
    await blank.cdp('Network.setCookie', { name: 'e2e_who', value: encodeURIComponent(ANN), url: ctx.site.app, httpOnly: true, sameSite: 'Lax' });
    if (sessionValue) await blank.cdp('Network.setCookie', { name: 'oa_session', value: sessionValue, url: ctx.site.app, httpOnly: true, sameSite: 'Lax' });
    await blank.close();

    // 1. Hosted site Library `/`: site name in manifest, zero installability errors, SW active.
    const home = await ctx.browserSite.load(`${ctx.site.app}/`, {
      ready: "Boolean(document.querySelector('[data-site-library] [data-testid=open-artifacts-page]'))",
      timeout: 30000,
    });
    const appManifest = await home.cdp('Page.getAppManifest', {});
    assert.equal(appManifest.url, `${ctx.site.app}/manifest.webmanifest`);
    assert.deepEqual(appManifest.errors ?? [], []);
    assert.equal(JSON.parse(appManifest.data).name, 'Acme Artifacts');
    const install = await home.cdp('Page.getInstallabilityErrors', {});
    assert.deepEqual(install.installabilityErrors ?? [], [], `site installability errors: ${JSON.stringify(install)}`);
    await home.evaluate('navigator.serviceWorker.ready');
    await snap(home, 'pwa-site-home.png');
    await home.close();

    // 2. Hosted regular Shell `/a/<id>`: links /manifest.webmanifest, caches Shell assets, shows offline screen offline.
    const shell = await ctx.browserSite.load(`${ctx.site.app}/a/${ctx.designId}`, {
      ready: "Boolean(navigator.serviceWorker.controller && document.querySelector('iframe'))",
      timeout: 30000,
    });
    const manifests = await shell.evaluate(`Array.from(document.querySelectorAll('link[rel="manifest"]')).map(l => l.getAttribute('href'))`);
    assert.deepEqual(manifests, ['/manifest.webmanifest']);
    const buckets = await cachedPaths(shell);
    const cacheName = Object.keys(buckets).find(k => k.startsWith('open-artifacts-static-'));
    assert.ok(cacheName, `expected static cache: ${JSON.stringify(buckets)}`);
    assert.ok(buckets[cacheName].some(p => p.startsWith('/_open-artifacts/shell/assets/')), `expected shell assets cached: ${JSON.stringify(buckets[cacheName])}`);
    assert.equal(buckets[cacheName].some(p => p.startsWith('/a/') || p.startsWith('/api/') || p.startsWith('/auth/')), false);
    await snap(shell, 'pwa-site-shell.png');

    // The site is away, the browser is online.
    ctx.site.setOffline(true);
    await shell.cdp('Page.reload', {});
    assert.ok(await shell.waitFor(OFFLINE_PAGE, 15000), 'the fallback page #oa-offline did not render for the hosted Shell');
    assert.equal(await heading(shell), 'Can’t reach this site');
    await snap(shell, 'pwa-site-away.png');
    ctx.site.setOffline(false);
    assert.ok(await shell.waitFor("Boolean(document.querySelector('iframe'))", 20000), 'the hosted Shell did not open by itself once the site answered again');

    // The browser has no network. It came back here within a minute, so it asks every 30 s: the `online` event is what
    // opens the page in time.
    ctx.site.setOffline(true);
    await browserOffline(shell, true);
    await shell.cdp('Page.reload', {});
    assert.ok(await shell.waitFor(OFFLINE_PAGE, 15000), 'the fallback page #oa-offline did not render without a network');
    assert.equal(await heading(shell), 'You’re offline');
    await snap(shell, 'pwa-site-offline.png');
    ctx.site.setOffline(false);
    await browserOffline(shell, false);
    assert.ok(await shell.waitFor("Boolean(document.querySelector('iframe'))", 15000), 'the hosted Shell did not open by itself once the browser was online again');
    await shell.close();

    // 3. Hosted Design `#preview-phone`: preserves #212 single `data:` manifest (never `/manifest.webmanifest`).
    const preview = await ctx.browserSite.load(`${ctx.site.app}/a/${ctx.designId}#preview-phone`, {
      ready: "Boolean(document.documentElement.hasAttribute('data-oa-home-screen') && document.querySelector('link[rel=\"manifest\"]'))",
      timeout: 30000,
    });
    const previewManifests = await preview.evaluate(`Array.from(document.querySelectorAll('link[rel="manifest"]')).map(l => l.getAttribute('href'))`);
    assert.equal(previewManifests.length, 1, `preview must emit exactly one manifest: ${JSON.stringify(previewManifests)}`);
    assert.match(previewManifests[0], /^data:application\/manifest\+json,/);
    await preview.close();
  });

  it('gives a WebKit browser no manifest on an artifact’s page, so its icon opens the artifact, and keeps the home page’s', T, async () => {
    const beforeLoad = "Object.defineProperty(Navigator.prototype, 'vendor', { configurable: true, get: () => 'Apple Computer, Inc.' })";
    const manifests = page => page.evaluate(`Array.from(document.querySelectorAll('link[rel="manifest"]')).map(l => l.getAttribute('href'))`);
    const shell = await ctx.browserSite.load(`${ctx.site.app}/a/${ctx.designId}`, { ready: "Boolean(document.querySelector('iframe'))", timeout: 30000, beforeLoad });
    assert.equal(await shell.evaluate('navigator.vendor'), 'Apple Computer, Inc.');
    assert.deepEqual(await manifests(shell), []);
    assert.equal(await shell.evaluate(`document.querySelectorAll('link[rel="apple-touch-icon"]').length`), 1);
    await shell.close();
    const home = await ctx.browserSite.load(`${ctx.site.app}/`, { ready: "Boolean(document.querySelector('[data-site-library] [data-testid=open-artifacts-page]'))", timeout: 30000, beforeLoad });
    assert.deepEqual(await manifests(home), ['/manifest.webmanifest']);
    await home.close();
  });

  it('serves the icon a type’s own server declares on its page', T, async () => {
    const home = path.join(ctx.dir, 'type-server-home');
    const root = path.join(ctx.dir, 'standalone');
    fs.mkdirSync(home, { recursive: true });
    fs.cpSync(DESIGN_FIXTURE, root, { recursive: true });
    const types = cli(DESIGN_TYPE, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(home, 'state'), HOME: home, OPEN_ARTIFACTS_USER: 'E2E' });
    try {
      const { url } = await types.json(['open', root, '--type', 'design', '--json']);
      const html = await (await fetch(url)).text();
      const icon = /<link[^>]*rel="apple-touch-icon"[^>]*href="([^"]+)"/.exec(html)?.[1];
      assert.ok(icon, 'the page declares no apple-touch-icon');
      const res = await fetch(new URL(icon, url));
      assert.equal(res.status, 200, icon);
      assert.equal(res.headers.get('content-type'), 'image/png');
    } finally {
      await types.run(['stop']).catch(() => {});
    }
  });
});
