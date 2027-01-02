// End-to-end test of a page's `media` on the Node site (`packages/host`), in Chrome: the real host on a free port (its
// app on `localhost`, each artifact on its own `*.content.localhost` origins), the page-media fixture imported into it
// (`open-artifacts-host import`), a fake OpenAI-compatible picture service (CORS on) that the browser calls straight
// from the outer Shell (and answering ElevenLabs' music and sound-effect routes with silent WAVs), and a host plugin as
// the site's own source (`e2e/fixtures/host-plugins/media-house.mjs`).
//
// - The owner adds a picture source in Settings → Models (OpenAI's provider, the fake's address, a pasted key): the
//   form says the key stays in this browser and goes only to that address. The page's call asks in the Shell's
//   consent dialog, then makes a picture: the fake was called from the app origin with the key; the picture is the
//   artifact's upload, loads in the page, and says how it was made. The key is in the app origin's storage only: not
//   in the page's frame, not in the inner shell's, not in the site's log or data.
// - Music and a sound effect with the viewer's own key: an ElevenLabs source at the fake's address added in Settings
//   (from the music row, with sound effects ticked); each kind asks in the dialog, then its clip is one of the
//   artifact's uploads, measured from its own bytes, plays in the page and says how it was made. Video is not made on
//   a site: its Settings row and `limits()` say why, and a call is refused `unsupported` with that reason, asking
//   nobody and calling nothing.
// - A visitor who cannot edit (the page made public) is refused with the fixed sentence, as `not_granted`, for
//   pictures and for music; nothing is asked and nothing leaves the browser.
// - `OA_MEDIA=off` without a plugin: no media rows in Settings, and the page has no `media`.
// - A plugin's `media` comes first for its kinds: with the owner's key also there, the picture is the plugin's, the
//   fake is not called, and the plugin was handed the call without any key. Its sound effect is a WAV it made itself;
//   the video it lists is warned about at the start, and a video call never reaches it.
//
// The Cloudflare host runs the same Shell and the same hand-off (`mediaByShell` in its frames) with the same settings,
// CSP and plugin route from the host core: its unit tests cover it (`packages/host-cloudflare/test/page-room.test.ts`),
// as a Worker is not run here.
//
// OA_E2E_SHOTS=<folder> saves screenshots of the steps.
//
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pngOf, wavOf } from './fixtures/host-plugins/media-house.mjs';
import { findChrome, launch, screenshots, useBrowserPool } from './lib/browser.mjs';
useBrowserPool();
import { until } from './lib/http.mjs';
import { clickOn } from './lib/host-page.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 240000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const FIXTURE = path.join(repoRoot, 'e2e', 'fixtures', 'page-media', 'index.html');
const PLUGIN = path.join(repoRoot, 'e2e', 'fixtures', 'host-plugins', 'media-house.mjs');
/** In the page's own frame (a page host: `<idlabel>--<24 base32>`). */
const IN_PAGE = "/^art-[0-9a-z]+--[a-z2-7]{24}\\.content\\.localhost$/.test(location.hostname) && !!window.runs";
const KEY = 'sk-e2e-site-media-key-41c9d2e7';
const EDITORS_ONLY = 'Only people who can edit this artifact can make media for it here.';
/** Why a site makes no video (the protocol's `SITE_MEDIA_VIDEO_REASON`, as the page is told it). */
const NO_VIDEO = /^Video is not made on a site: a clip takes minutes, a browser tab closed meanwhile would lose a clip already paid for/;
/** A sound effect asked for from the page's own script (the fixture has no button for one), recorded as its runs are. */
const SOUND = `(() => {
  const run = { kind: 'sfx', progress: [], ended: false };
  window.runs.push(run);
  (async () => {
    try {
      const media = await window.openArtifacts.use('media');
      const result = await media.sfx({ prompt: 'A soft click', seconds: 1 }, { onProgress: (p) => run.progress.push(p) });
      run.result = JSON.parse(JSON.stringify(result));
      const ref = result.clips[0].ref;
      const audio = new Audio();
      await new Promise((resolve, reject) => {
        audio.onloadedmetadata = resolve;
        audio.onerror = () => reject(Object.assign(new Error('The sound did not load.'), { code: 'not_loaded' }));
        audio.src = ref;
      });
      run.loaded = { dur: Math.round(audio.duration * 100) / 100 };
      run.provenance = JSON.parse(JSON.stringify(await media.provenance(ref)));
    } catch (error) {
      run.error = { code: error && error.code, message: error && error.message, isError: error instanceof Error };
    }
    run.ended = true;
  })();
  return window.runs.length;
})()`;
const shots = screenshots();

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/daemon/frame-host/client/shell.html', 'dist/daemon/frame-host/client/media-shell.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  const assets = path.join(repoRoot, 'dist', 'daemon', 'shell', 'assets');
  if (!fs.existsSync(assets) || !fs.readdirSync(assets).some(f => f.startsWith('media-providers-'))) missing.push('the media providers’ browser build');
  return missing.length ? `not built (npm run build): no ${missing.join(', ')}` : false;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const STILL = "!document.querySelector('[data-starting-style], [data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')";
// Nothing else is expected in a console here: a refusal is an answer to the page, not an error of the browser.
const IGNORE = [/favicon\.ico/];

/**
 * A service a web page may call (CORS): OpenAI-compatible pictures (4×4 PNGs) and ElevenLabs' music and sound effects
 * (silent WAVs of the length asked, in milliseconds or seconds); it keeps what it was sent.
 */
async function startFakeVendor() {
  const requests = [];
  const preflights = [];
  const server = createHttpServer((req, res) => {
    const cors = { 'access-control-allow-origin': req.headers.origin || '*', 'access-control-allow-headers': 'authorization, content-type, xi-api-key', 'access-control-allow-methods': 'GET, POST, OPTIONS', vary: 'origin' };
    if (req.method === 'OPTIONS') {
      preflights.push({ url: req.url, headers: req.headers });
      res.writeHead(204, cors).end();
      return;
    }
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ url: req.url, headers: req.headers, body });
      if (req.method === 'POST' && req.url === '/v1/images/generations') {
        res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ b64_json: pngOf(4, 4).toString('base64') }] }));
        return;
      }
      const route = new URL(req.url, 'http://fake').pathname;
      if (req.method === 'POST' && (route === '/v1/music' || route === '/v1/sound-generation')) {
        const asked = JSON.parse(body || '{}');
        const seconds = route === '/v1/music' ? (asked.music_length_ms ?? 3000) / 1000 : (asked.duration_seconds ?? 1);
        res.writeHead(200, { ...cors, 'content-type': 'audio/wav' }).end(wavOf(seconds));
        return;
      }
      res.writeHead(404, { ...cors, 'content-type': 'application/json' }).end('{"error":{"message":"not here"}}');
    });
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  return { requests, preflights, port, baseUrl: `http://127.0.0.1:${port}/v1`, close: () => new Promise(done => (server.closeAllConnections(), server.close(done))) };
}

/** The host on a free port with its own data folder, the folders imported into it; resolves once it printed its sign-in. */
async function startHost(name, env = {}, imports = []) {
  const data = path.join(tmpDir(`host-media-${name}`), 'data');
  const port = await freePort();
  const app = `http://localhost:${port}`;
  const hostEnv = { ...process.env, OA_DATA_DIR: data, OA_PORT: String(port), OA_BIND: '127.0.0.1', OA_APP_ORIGIN: app, OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`, ...env };
  for (const variable of ['OA_OWNER_KEY', 'OA_SIGNING_KEYS', 'OA_CONTENT_SAME_SITE', 'OA_PAGE_NETWORK', 'OA_SAMPLE', 'OA_SAMPLE_ENDPOINTS', 'OA_MEDIA', 'OA_MEDIA_ENDPOINTS', 'OA_PLUGINS', 'OA_PLUGINS_FILE']) {
    if (!(variable in env)) delete hostEnv[variable];
  }
  const ids = {};
  for (const [key, folder] of imports) {
    const out = spawnSync(process.execPath, [MAIN, 'import', folder], { env: hostEnv, encoding: 'utf8', timeout: 60000 });
    assert.equal(out.status, 0, `import failed: ${out.stderr}`);
    ids[key] = /as (art_[0-9a-z]+)/.exec(out.stdout)?.[1];
    assert.ok(ids[key], out.stdout);
  }
  const host = { name, data, port, app, ids, log: '' };
  host.child = spawn(process.execPath, [MAIN, 'serve'], { env: hostEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  host.child.stdout.on('data', chunk => (host.log += chunk));
  host.child.stderr.on('data', chunk => (host.log += chunk));
  host.kill = () => host.child.exitCode === null && host.child.kill('SIGKILL');
  process.on('exit', host.kill);
  const signIn = () => /(http:\/\/\S+\/auth\/sign-in#key=\S+)/.exec(host.log)?.[1];
  await until(signIn, 30000);
  host.signIn = signIn();
  assert.ok(host.signIn, `the host printed no sign-in address:\n${host.log}`);
  return host;
}

async function stopHost(host) {
  if (!host) return;
  const exited = new Promise(resolve => (host.child.exitCode !== null ? resolve() : host.child.once('exit', resolve)));
  host.child.kill('SIGTERM');
  await Promise.race([exited, sleep(5000)]);
  host.kill();
  process.off('exit', host.kill);
}

/** A page folder declaring `media`, with the page-media fixture. */
function pageFolder(title) {
  const dir = tmpDir(`host-media-page-${title.replace(/\W+/g, '-').toLowerCase()}`);
  fs.writeFileSync(path.join(dir, '.artifact.json'), JSON.stringify({ type: 'page', capabilities: { media: {} } }));
  // The limits read at the start: a refusal is kept (`window.limitsError`) rather than stopping the page.
  const LIMITS = 'window.limits = media ? JSON.parse(JSON.stringify(await media.limits())) : null;';
  const html = fs.readFileSync(FIXTURE, 'utf8');
  assert.ok(html.includes(LIMITS), 'the fixture reads its limits as this test expects');
  fs.writeFileSync(path.join(dir, 'index.html'), html.replace(LIMITS, `try { ${LIMITS} } catch (e) { window.limits = null; window.limitsError = { code: e && e.code, message: e && e.message }; }`));
  return dir;
}

/** Every file under a folder holding `text`. */
function filesHolding(dir, text) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath ?? entry.path, entry.name);
    try {
      if (fs.readFileSync(file).includes(text)) out.push(file);
    } catch {
      /* gone */
    }
  }
  return out;
}

/** The files named `name` under a folder. */
const filesNamed = (dir, name) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile() && e.name === name)
    .map(e => path.join(e.parentPath ?? e.path, e.name));

describe('media on the site', { skip: skip() }, () => {
  const ctx = {};

  const inPage = async (page, expression) => (await page.evaluateAll(`(${IN_PAGE}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const runCount = async page => (await inPage(page, 'window.runs.length')) ?? 0;
  /** The page's run `n` once it ended (null if it did not within `ms`). */
  async function ended(page, n, ms = 30000) {
    const end = Date.now() + ms;
    for (;;) {
      const run = await inPage(page, `JSON.parse(JSON.stringify(window.runs[${n - 1}] ?? null))`);
      if (run?.ended) return run;
      if (Date.now() >= end) return null;
      await sleep(100);
    }
  }
  async function tap(page, selector, what) {
    await page.waitFor(`window === window.top && ${STILL}`, 5000);
    await clickOn(page, selector, what);
  }
  const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
  async function typeInto(page, selector, text) {
    await tap(page, q(selector), selector);
    await page.press('a', { meta: process.platform === 'darwin', ctrl: process.platform !== 'darwin', commands: ['selectAll'] });
    await page.press('Delete');
    await page.type(text);
    assert.equal(await page.evaluate(`${q(selector)}.value`), text, `${selector} holds what was typed`);
  }
  async function viewport(page, scheme = 'light') {
    await page.colorScheme(scheme);
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  }
  /** Where an element of the page is on the tab: its centre, moved by the Shell's frame and the inner shell's. */
  async function pointOf(page, selector) {
    const rects = await page.evaluateAll(`(() => {
      if (${IN_PAGE}) { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r && { page: [r.x + r.width / 2, r.y + r.height / 2] }; }
      const f = document.querySelector('iframe'); if (!f) return undefined;
      const r = f.getBoundingClientRect(); return { frame: [r.x + f.clientLeft, r.y + f.clientTop] };
    })()`);
    const inner = rects.find(r => r?.page)?.page;
    assert.ok(inner, `no ${selector} in the page`);
    const outer = rects.filter(r => r?.frame);
    assert.equal(outer.length, 2, `the page sits in 2 frames: ${JSON.stringify(rects)}`);
    return outer.reduce(([x, y], f) => [x + f.frame[0], y + f.frame[1]], inner);
  }
  /** Clicks the page's button (its picture's, by default) and waits until its run started. */
  async function picture(page, button = '#picture') {
    await page.cdp('Page.bringToFront', {});
    const n = (await runCount(page)) + 1;
    await page.click(...(await pointOf(page, button)));
    await until(async () => (await runCount(page)) >= n, 8000);
    return n;
  }
  const waitDialog = async page => {
    await page.cdp('Page.bringToFront', {});
    assert.ok(await page.waitFor(`window === window.top && document.querySelector('[data-grant-media]') && ${STILL}`, 20000), 'the consent dialog opens');
  };
  const waitNoDialog = async page => assert.ok(await page.waitFor("window === window.top && !document.querySelector('[role=dialog]')", 10000), 'the consent dialog closes');
  const dialogShown = page => page.evaluate("!!document.querySelector('[role=dialog]')").catch(() => false);
  async function signIn(browser, host) {
    const home = await browser.load(host.signIn, { ready: "document.getElementById('key')?.value.length > 0", ignore: IGNORE });
    await clickOn(home, "document.querySelector('form[action=\"/auth/owner-key\"] button[type=submit]')", 'Sign in');
    assert.ok(await home.waitFor(`location.href === ${JSON.stringify(`${host.app}/`)}`, 20000), 'signed in');
    return home;
  }
  async function openPage(browser, host, id) {
    const page = await browser.load(`${host.app}/a/${id}`, { ready: `(${IN_PAGE}) && document.getElementById('status')?.dataset.ready === '1'`, ignore: IGNORE });
    const ready = await page.waitFor(`(${IN_PAGE}) && document.getElementById('status')?.dataset.ready === '1'`, 1000);
    if (!ready) {
      const status = await page.evaluateAll("document.getElementById('status')?.textContent").catch(() => []);
      const failed = await page.evaluateAll('window.limitsError ?? null').catch(() => []);
      assert.fail(`the page is ready: status ${JSON.stringify(status)}, limits() failed with ${JSON.stringify(failed)} | ${page.problems.slice(-10).join(' / ')}`);
    }
    await viewport(page);
    return page;
  }
  const stored = (page, prefix) => page.evaluate(`Object.keys(localStorage).filter(k => k.startsWith(${JSON.stringify(prefix)}))`);
  const gateways = (page) => page.evaluate(`performance.getEntriesByType('resource')
    .map(entry => new URL(entry.name).pathname.match(/\\/assets\\/browser-(media|models)-[^/]+\\.js$/)?.[1])
    .filter(Boolean).sort()`);

  /** Settings → Models on the site: a picture source of OpenAI's provider at the fake's address, with the key pasted. */
  async function addPictureSource(browser, host) {
    const settings = await browser.load(`${host.app}/#settings/models`, { ready: "!!document.querySelector('[data-testid=media-settings] [data-media-kind=image]')", ignore: IGNORE });
    await viewport(settings);
    const there = await settings.waitFor("!!document.querySelector('[data-testid=media-settings] [data-media-kind=image]')", 5000);
    assert.ok(there, `media rows in Settings → Models: ${await settings.evaluate("location.hash + ' | ' + (document.querySelector('[data-testid=settings-view]')?.textContent ?? document.body.textContent).slice(0, 1500)")} | ${settings.problems.slice(-8).join(' / ')}`);
    assert.match(await settings.evaluate("document.querySelector('[data-media-kind=image]').textContent"), /Image|Picture/i);
    assert.equal(await settings.evaluate("!!document.querySelector('[data-media-prefer]')"), false, 'no agent app makes media on a site');
    await tap(settings, q('[data-media-add=image]'), 'Add (pictures)');
    const form = '[data-media-adding=image] [data-media-source-form]';
    assert.ok(await settings.waitFor(q(form), 5000), 'the steps open');
    assert.equal(await settings.evaluate(`!!document.querySelector(${JSON.stringify(`${form} [data-media-origin]`)})`), false, 'no program of one’s own on a site');
    await tap(settings, q(`${form} [data-media-next]`), 'Next');
    assert.ok(await settings.waitFor(q(`${form} input[type=password]`), 5000), 'the key is pasted');
    await typeInto(settings, `${form} input[inputmode=url]`, ctx.fake.baseUrl);
    await typeInto(settings, `${form} input[type=password]`, KEY);
    const words = await settings.evaluate(`${q(form)}.textContent`);
    assert.match(words, new RegExp(`127\\.0\\.0\\.1:${ctx.fake.port}`), `the form says where the key goes: ${words}`);
    assert.ok(await settings.evaluate(`!!document.querySelector(${JSON.stringify(`${form} [data-media-tab-only]`)})`), '"this tab only" is offered');
    await shots(settings, `en-01-${host.name}-add-source.png`);
    await tap(settings, q(`${form} [data-media-save]`), 'Save');
    assert.ok(await settings.waitFor("!document.querySelector('[data-media-source-form]') && !!document.querySelector('[data-testid=media-sources] [data-media-source]')", 10000), 'saved and listed');
    assert.ok(await settings.waitFor("!!document.querySelector('[data-media-kind=image]')?.dataset.source", 5000), 'it answers pictures');
    const listed = await settings.evaluate("document.querySelector('[data-testid=media-sources]').textContent");
    assert.ok(listed.includes(`…${KEY.slice(-4)}`), `the key by its last characters: ${listed}`);
    assert.equal(listed.includes(KEY), false);
    return settings;
  }

  /** Settings → Models on the site: an ElevenLabs source at the fake's address for music and sound effects, from the music row. */
  async function addSoundSource(browser, host) {
    const settings = await browser.load(`${host.app}/#settings/models`, { ready: "!!document.querySelector('[data-testid=media-settings] [data-media-kind=music]')", ignore: IGNORE });
    await viewport(settings);
    assert.ok(await settings.waitFor("!!document.querySelector('[data-testid=media-settings] [data-media-kind=video]')", 5000), 'six rows');
    assert.deepEqual(await settings.evaluate("[...document.querySelectorAll('[data-testid=media-settings] [data-media-kind]')].map(r => r.dataset.mediaKind)"), ['speech', 'transcript', 'image', 'music', 'sfx', 'video']);
    // Video says why it is not made here, where "not set up" would be, with nothing to add, choose or test.
    const video = await settings.evaluate("(() => { const r = document.querySelector('[data-media-kind=video]'); return { why: r.querySelector('[data-media-not-on-site]')?.textContent ?? '', add: !!r.querySelector('[data-media-add]'), test: !!r.querySelector('[data-media-test]'), choose: !!r.querySelector('[data-media-default]') }; })()");
    assert.match(video.why, NO_VIDEO, JSON.stringify(video));
    assert.deepEqual([video.add, video.test, video.choose], [false, false, false]);
    await tap(settings, q('[data-media-add=music]'), 'Add (music)');
    const form = '[data-media-adding=music] [data-media-source-form]';
    assert.ok(await settings.waitFor(q(form), 5000), 'the steps open');
    assert.ok(await settings.waitFor(`!!document.querySelector(${JSON.stringify(`${form} [data-media-kind-check=sfx]`)})`, 5000), 'ElevenLabs is offered for music, and makes sound effects too');
    if (!(await settings.evaluate(`document.querySelector(${JSON.stringify(`${form} [data-media-kind-check=sfx]`)}).checked`))) await tap(settings, q(`${form} [data-media-kind-check=sfx]`), 'Sound effects');
    await tap(settings, q(`${form} [data-media-next]`), 'Next');
    assert.ok(await settings.waitFor(q(`${form} input[type=password]`), 5000), 'the key is pasted');
    await typeInto(settings, `${form} input[inputmode=url]`, `http://127.0.0.1:${ctx.fake.port}`);
    await typeInto(settings, `${form} input[type=password]`, KEY);
    assert.match(await settings.evaluate(`${q(form)}.textContent`), /ElevenLabs/);
    await tap(settings, q(`${form} [data-media-save]`), 'Save');
    assert.ok(await settings.waitFor("!document.querySelector('[data-media-source-form]') && !!document.querySelector('[data-media-kind=music]')?.dataset.source && !!document.querySelector('[data-media-kind=sfx]')?.dataset.source", 10000), 'it answers music and sound effects');
    await shots(settings, `en-04-${host.name}-music-source.png`);
    return settings;
  }

  before(async () => {
    ctx.fake = await startFakeVendor();
    ctx.site = await startHost('on', {}, [['page', pageFolder('Lighthouse')]]);
    assert.match(ctx.site.log, /media: viewer key \(any https endpoint\)/, 'the start says how media is made');
    ctx.owner = await launch({ width: 1280, height: 800 });
    ctx.visitor = await launch({ width: 1280, height: 800 });
  });

  after(async () => {
    await ctx.owner?.close();
    await ctx.visitor?.close();
    await ctx.other?.close();
    for (const host of [ctx.site, ctx.off, ctx.house]) await stopHost(host);
    await ctx.fake?.close();
    removeTmp();
  });

  it('a key added in Settings → Models makes the page’s picture from this browser; the site never sees the key', T, async () => {
    const { owner, site, fake } = ctx;
    await signIn(owner, site);
    const settings = await addPictureSource(owner, site);
    assert.equal((await stored(settings, 'oa.media.v1:')).length, 1, 'kept in this browser, under the account');
    await settings.close();

    const page = (ctx.page = await openPage(owner, site, site.ids.page));
    assert.equal(JSON.stringify(await inPage(page, 'window.limitsError ?? null')), 'null', 'limits() answered at the start');
    const limits = await inPage(page, 'window.limits');
    assert.equal(limits?.image?.available, true, JSON.stringify(limits));
    assert.equal(limits.image.source, 'OpenAI');
    assert.equal(await dialogShown(page), false, 'limits ask nobody');
    const from = fake.requests.length;
    const n = await picture(page);
    await waitDialog(page);
    const text = await page.evaluate("document.querySelector('[role=dialog]').textContent");
    assert.match(text, /Lighthouse wants to make pictures/);
    assert.match(text, /OpenAI/);
    await shots(page, 'en-02-consent.png');
    await page.waitFor(`window === window.top && ${STILL}`, 5000);
    await clickOn(page, "document.querySelector('[data-grant-allow]')", 'Allow this page');
    await waitNoDialog(page);
    const run = await ended(page, n);
    assert.equal(run.error, undefined, JSON.stringify(run.error));
    const ref = run.result.images[0].ref;
    assert.match(ref, /^\/_blob\/[0-9a-f]{32}$/);
    assert.deepEqual(run.loaded, { w: 4, h: 4 }, 'the fake’s picture loads in the page');
    assert.equal(run.provenance?.kind, 'image');
    assert.equal(run.provenance?.by, 'page');
    assert.equal(run.provenance?.source, 'OpenAI');
    assert.equal(run.provenance?.request?.prompt, 'A lighthouse at dusk');
    await shots(page, 'en-03-made.png');

    // The browser called the vendor (from the app origin, with the key); the site called nobody.
    const calls = fake.requests.slice(from);
    assert.equal(calls.length, 1, JSON.stringify(calls.map(c => c.url)));
    assert.equal(calls[0].url, '/v1/images/generations');
    assert.equal(calls[0].headers.origin, site.app, 'sent by the Shell in the browser');
    assert.equal(calls[0].headers.authorization, `Bearer ${KEY}`);
    assert.ok(fake.requests.every(r => r.headers.origin === site.app), 'every call came from the browser');
    // The key: in the app origin's storage; not in the page's frame or the inner shell's, nor on the site.
    const frames = await page.evaluateAll(`(() => {
      let store = '';
      try { store = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }); } catch { /* an opaque origin */ }
      return { top: window === window.top, origin: location.origin, has: (document.documentElement.outerHTML + store).includes(${JSON.stringify(KEY)}) };
    })()`);
    const inner = frames.filter(f => f && !f.top);
    assert.ok(inner.length >= 2, `the inner shell and the page: ${JSON.stringify(frames)}`);
    assert.deepEqual(inner.filter(f => f.has), [], 'no frame below the Shell holds the key');
    assert.equal(frames.find(f => f?.top)?.has, true, 'the Shell keeps it');
    assert.equal(site.log.includes(KEY), false, 'not in the site’s log');
    assert.deepEqual(filesHolding(site.data, KEY), [], 'not in the site’s data');
    // The picture is the artifact's, with how it was made.
    const kept = filesNamed(site.data, 'media-provenance.json');
    assert.equal(kept.length, 1, JSON.stringify(kept));
    const record = JSON.parse(fs.readFileSync(kept[0], 'utf8')).files[ref];
    assert.deepEqual([record?.kind, record?.by, record?.maker, record?.source], ['image', 'page', 'source', 'OpenAI']);

    // Allowed once: the next picture asks nobody.
    const again = await ended(page, await picture(page));
    assert.equal(again.error, undefined, JSON.stringify(again.error));
    assert.equal(await dialogShown(page), false);
  });

  it('music and a sound effect with the viewer’s ElevenLabs key are the artifact’s uploads, measured from their bytes; video is refused with why', T, async () => {
    const { owner, site, fake } = ctx;
    const settings = await addSoundSource(owner, site);
    await settings.close();
    const page = await openPage(owner, site, site.ids.page);
    const limits = await inPage(page, 'window.limits');
    assert.deepEqual([limits?.music?.available, limits?.music?.source, limits?.sfx?.available], [true, 'ElevenLabs', true], JSON.stringify(limits));
    assert.equal(limits.video?.available, false);
    assert.match(String(limits.video?.reason), NO_VIDEO);
    const from = fake.requests.length;

    // Music asks, for music (pictures were allowed, not music); it is the page's upload and plays there.
    const n = await picture(page, '#music');
    await waitDialog(page);
    assert.match(await page.evaluate("document.querySelector('[role=dialog]').textContent"), /Lighthouse wants to make music/);
    assert.equal(await page.evaluate("document.querySelector('[data-grant-media]').dataset.grantMedia"), 'music');
    await page.waitFor(`window === window.top && ${STILL}`, 5000);
    await clickOn(page, "document.querySelector('[data-grant-allow]')", 'Allow this page');
    await waitNoDialog(page);
    const music = await ended(page, n);
    assert.equal(music.error, undefined, JSON.stringify(music.error));
    const clip = music.result.clips[0];
    assert.match(clip.ref, /^\/_blob\/[0-9a-f]{32}$/);
    // Asked for 2 s; ElevenLabs makes 3 at least, and the 3 s is read from the file itself.
    assert.deepEqual([clip.n, clip.dur, clip.mime], [1, 3, 'audio/wav']);
    assert.deepEqual(music.loaded, { dur: 3 }, 'the music plays in the page');
    assert.deepEqual([music.provenance?.kind, music.provenance?.by, music.provenance?.source, music.provenance?.request?.instrumental], ['music', 'page', 'ElevenLabs', true]);
    await shots(page, 'en-05-music-made.png');

    // A sound effect asks again, for sound effects.
    const m = await inPage(page, SOUND);
    await waitDialog(page);
    assert.equal(await page.evaluate("document.querySelector('[data-grant-media]').dataset.grantMedia"), 'sfx');
    await page.waitFor(`window === window.top && ${STILL}`, 5000);
    await clickOn(page, "document.querySelector('[data-grant-allow]')", 'Allow this page');
    await waitNoDialog(page);
    const sound = await ended(page, m);
    assert.equal(sound.error, undefined, JSON.stringify(sound.error));
    assert.deepEqual([sound.result.clips[0].n, sound.result.clips[0].dur], [1, 1]);
    assert.deepEqual(sound.loaded, { dur: 1 });
    assert.deepEqual([sound.provenance?.kind, sound.provenance?.by, sound.provenance?.source], ['sfx', 'page', 'ElevenLabs']);

    // The browser called ElevenLabs' routes, from the app origin with the key in its own header; the site nobody.
    const calls = fake.requests.slice(from);
    assert.deepEqual(calls.map(c => new URL(c.url, 'http://fake').pathname), ['/v1/music', '/v1/sound-generation'], JSON.stringify(calls.map(c => c.url)));
    for (const call of calls) {
      assert.equal(call.headers.origin, site.app);
      assert.equal(call.headers['xi-api-key'], KEY);
    }
    assert.deepEqual([JSON.parse(calls[0].body).music_length_ms, JSON.parse(calls[0].body).force_instrumental], [3000, true]);
    assert.equal(JSON.parse(calls[1].body).duration_seconds, 1);
    // Kept as the artifact's, with how each was made; the key nowhere on the site.
    const kept = JSON.parse(fs.readFileSync(filesNamed(site.data, 'media-provenance.json')[0], 'utf8')).files;
    assert.deepEqual([kept[clip.ref]?.kind, kept[clip.ref]?.maker, kept[sound.result.clips[0].ref]?.kind], ['music', 'source', 'sfx']);
    assert.equal(site.log.includes(KEY), false);
    assert.deepEqual(filesHolding(site.data, KEY), []);

    // Video: refused with why, before anybody is asked or anything is called.
    const v = await picture(page, '#video');
    const video = await ended(page, v);
    assert.equal(video.error?.code, 'unsupported', JSON.stringify(video.error));
    assert.match(String(video.error?.message), NO_VIDEO);
    assert.equal(await dialogShown(page), false, 'no dialog');
    // The error carries what to do instead.
    const fix = await inPage(page, "window.openArtifacts.use('media').then(m => m.video({ prompt: 'Waves' })).then(() => 'made', e => String(e && e.fix))");
    assert.match(String(fix), /make the clip on a computer: an artifact published with Link brings it here when it syncs/);
    assert.equal(fake.requests.length, from + 2, 'nothing called');
    await page.close();
  });

  it('a visitor who cannot edit is refused with the fixed sentence; nothing is asked or sent', T, async () => {
    const made = await ctx.page.evaluate(`fetch('/api/open-artifacts.artifact.share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: ${JSON.stringify(ctx.site.ids.page)}, access: 'public' }) }).then(r => r.status)`);
    assert.equal(made, 200, 'made public');
    const page = await openPage(ctx.visitor, ctx.site, ctx.site.ids.page);
    const before = ctx.fake.requests.length;
    const run = await ended(page, await picture(page));
    assert.deepEqual([run.error?.code, run.error?.message, run.error?.isError], ['not_granted', EDITORS_ONLY, true]);
    assert.equal(await dialogShown(page), false, 'no dialog');
    assert.equal(ctx.fake.requests.length, before, 'nothing left the browser');
    assert.equal(JSON.stringify(await inPage(page, 'window.limitsError ?? null')), 'null', 'limits() answered at the start');
    const limits = await inPage(page, 'window.limits');
    assert.ok(!limits?.image?.available, `nothing is offered: ${JSON.stringify(limits)}`);
    assert.ok(!limits?.music?.available, `nothing is offered: ${JSON.stringify(limits)}`);
    // Nor music, though the owner's browser has a source for it.
    const music = await ended(page, await picture(page, '#music'));
    assert.deepEqual([music.error?.code, music.error?.message], ['not_granted', EDITORS_ONLY]);
    assert.equal(await dialogShown(page), false, 'no dialog');
    assert.equal(ctx.fake.requests.length, before, 'nothing left the browser');
    await shots(page, 'en-06-visitor.png');
    await page.close();
  });

  it('OA_MEDIA=off and no plugin: no media rows in Settings, no media in the page', T, async () => {
    ctx.off = await startHost('off', { OA_MEDIA: 'off' }, [['page', pageFolder('Quiet')]]);
    assert.match(ctx.off.log, /media: off for viewers' keys \(OA_MEDIA=off\)/);
    ctx.other = await launch({ width: 1280, height: 800 });
    await signIn(ctx.other, ctx.off);
    const settings = await ctx.other.load(`${ctx.off.app}/#settings/models`, { ready: "!!document.querySelector('[data-testid=model-settings]')", ignore: IGNORE });
    await sleep(300);
    assert.equal(await settings.evaluate("!!document.querySelector('[data-testid=media-settings]')"), false, 'no media rows');
    await settings.close();
    const page = await openPage(ctx.other, ctx.off, ctx.off.ids.page);
    assert.equal(await inPage(page, 'window.limits'), null, 'use("media") answers nothing');
    assert.equal(await inPage(page, "document.getElementById('status').textContent"), 'No media here');
    assert.deepEqual(await gateways(page), [], 'a page using neither gateway loads neither');
    const csp = await page.evaluate("fetch(location.href).then(r => r.headers.get('content-security-policy'))");
    assert.match(csp, /connect-src [^;]*https:/, 'sample still reaches models (OA_SAMPLE is on)');
    await page.close();
  });

  it('the site’s own source (a plugin) comes first for its kinds: it makes the picture, without any key', T, async () => {
    const out = path.join(tmpDir('host-media-house'), 'calls.jsonl');
    ctx.house = await startHost('house', { OA_SAMPLE: 'off', OA_PLUGINS: JSON.stringify([{ use: PLUGIN, config: { out } }]) }, [['page', pageFolder('Lighthouse')]]);
    assert.match(ctx.house.log, /media: viewer key \(any https endpoint\); image, sfx by House pictures \(the site's own source\)/);
    assert.match(ctx.house.log, /media\.kinds lists video, which a site does not make \(Video is not made on a site: /, 'the plugin’s video is warned about');
    await signIn(ctx.owner, ctx.house);
    // The owner's own key is there too.
    const settings = await addPictureSource(ctx.owner, ctx.house);
    assert.ok(await settings.waitFor("document.querySelector('[data-media-kind=image]')?.dataset.source === 'site'", 5000), 'pictures are the site’s');
    assert.match(await settings.evaluate("document.querySelector('[data-media-kind=image]').textContent"), /House pictures/, 'the row names the site’s source');
    await shots(settings, 'en-07-house-settings.png');
    await settings.close();

    const page = await openPage(ctx.owner, ctx.house, ctx.house.ids.page);
    assert.equal(JSON.stringify(await inPage(page, 'window.limitsError ?? null')), 'null', 'limits() answered at the start');
    assert.deepEqual(await gateways(page), ['media'], 'media loads on demand without the text gateway');
    const limits = await inPage(page, 'window.limits');
    assert.deepEqual([limits?.image?.name, limits?.image?.source, limits?.image?.available], ['site', 'House pictures', true], JSON.stringify(limits));
    const before = ctx.fake.requests.length;
    const n = await picture(page);
    await waitDialog(page);
    assert.match(await page.evaluate("document.querySelector('[role=dialog]').textContent"), /House pictures/);
    await page.waitFor(`window === window.top && ${STILL}`, 5000);
    await clickOn(page, "document.querySelector('[data-grant-allow]')", 'Allow this page');
    await waitNoDialog(page);
    const run = await ended(page, n);
    assert.equal(run.error, undefined, JSON.stringify(run.error));
    assert.deepEqual(run.loaded, { w: 3, h: 2 }, 'the plugin’s picture');
    assert.equal(run.provenance?.source, 'House pictures');
    assert.equal(ctx.fake.requests.length, before, 'the viewer’s source was not called');
    const handed = fs.readFileSync(out, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(handed.length, 1);
    assert.equal(handed[0].request.prompt, 'A lighthouse at dusk');
    assert.equal(handed[0].from.role, 'owner');
    assert.equal(JSON.stringify(handed).includes(KEY), false, 'the plugin is never handed the viewer’s key');
    assert.equal(ctx.house.log.includes(KEY), false);
    assert.deepEqual(filesHolding(ctx.house.data, KEY), []);
    await shots(page, 'en-08-house-made.png');

    // Its sound effect: made by the plugin itself (no service), stored and measured as any other.
    const m = await inPage(page, SOUND);
    await waitDialog(page);
    assert.match(await page.evaluate("document.querySelector('[role=dialog]').textContent"), /House pictures/);
    await page.waitFor(`window === window.top && ${STILL}`, 5000);
    await clickOn(page, "document.querySelector('[data-grant-allow]')", 'Allow this page');
    await waitNoDialog(page);
    const sound = await ended(page, m);
    assert.equal(sound.error, undefined, JSON.stringify(sound.error));
    assert.deepEqual([sound.result.clips[0].dur, sound.result.model, sound.loaded?.dur], [1, 'house-chime', 1]);
    assert.deepEqual([sound.provenance?.kind, sound.provenance?.source], ['sfx', 'House pictures']);
    // Its video: refused with why; the plugin is never handed it.
    assert.match(String((await inPage(page, 'window.limits'))?.video?.reason), NO_VIDEO);
    const video = await ended(page, await picture(page, '#video'));
    assert.equal(video.error?.code, 'unsupported');
    assert.match(String(video.error?.message), NO_VIDEO);
    const kinds = fs.readFileSync(out, 'utf8').trim().split('\n').map(line => JSON.parse(line).request.kind);
    assert.deepEqual(kinds, ['image', 'sfx']);
    assert.equal(ctx.fake.requests.length, before, 'the viewer’s source was not called');
    await page.close();
  });
});
