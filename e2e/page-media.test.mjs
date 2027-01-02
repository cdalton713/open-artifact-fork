// End-to-end test of a page's `media` capability, in Chrome: a real daemon (in this process, from source, in a
// temporary home) whose media source is the fake command source (packages/daemon/test/fixtures/media-source.mjs, run
// as `node <fixture>`: grey PNGs of the asked size, made locally), set up the way the Settings page does it
// (`media.set`). Nothing reaches a service: the npm registry is a closed port and key variables are removed.
//
// The whole path runs: the page's `openArtifacts.use("media")`, the inner shell's `/api/frame/media` stream,
// frame-host, the daemon's Type API, the consent dialog in the Shell (answered with the real mouse), the source, the
// picture stored as one of the page's uploads and loaded from `/_blob/<id>`, and its provenance. Music and a video clip
// go the same way, each kind asked for on its own: the music plays in the page, the clip is measured and kept.
//
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { api, readDaemon } from '@openartifactsai/harness-kit';
import { findChrome, launch } from './lib/browser.mjs';
import { clickOn } from './lib/host-page.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const PAGE_FILE = path.join(repoRoot, 'e2e', 'fixtures', 'page-media', 'index.html');
const SOURCE = path.join(repoRoot, 'packages', 'daemon', 'test', 'fixtures', 'media-source.mjs');
const KEY = 'sk-e2e-page-media-SECRET-31415926';
/** In the page's own frame. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost') && !!window.runs";

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
}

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
async function until(fn, ms = 15000, what = 'a condition') {
  const end = Date.now() + ms;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

describe('a page makes a picture (media)', { skip: skip() }, () => {
  const ctx = { grantAsks: [], logs: [], restore: {} };
  const call = async (tool, args) => {
    const out = await ctx.daemon.tools.call(tool, args, ctx.caller);
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };
  const inPage = async (page, expression) => (await page.evaluateAll(`(${IN_PAGE}) ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);
  const runCount = async page => (await inPage(page, 'window.runs.length')) ?? 0;
  const ended = (page, n, ms = 30000) =>
    until(async () => {
      const run = await inPage(page, `JSON.parse(JSON.stringify(window.runs[${n - 1}] ?? null))`);
      return run?.ended ? run : null;
    }, ms, `run ${n} to end`);
  const STILL = "!document.querySelector('[data-starting-style], [data-ending-style]') && document.getAnimations().every(a => a.playState !== 'running')";
  async function tap(page, selector, what) {
    await page.waitFor(`window === window.top && ${STILL}`, 5000);
    await clickOn(page, selector, what);
  }
  const waitDialog = async page => {
    await page.cdp('Page.bringToFront', {});
    assert.ok(await page.waitFor(`window === window.top && document.querySelector('[data-grant-media]') && ${STILL}`, 20000), 'the consent dialog opens');
  };
  const waitNoDialog = async page => assert.ok(await page.waitFor("window === window.top && !document.querySelector('[role=dialog]')", 10000), 'the consent dialog closes');

  /** A page artifact made from the fixture, declaring media, the way an agent makes one. */
  async function makeArtifact(title) {
    const made = await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title, capabilities: { media: true }, open: 'never' });
    await call('Artifact', { action: 'publish', url: made.url, files: { 'index.html': fs.readFileSync(PAGE_FILE, 'utf8') } });
    const id = ctx.daemon.store.require(made.url).id;
    return { ...made, id, root: ctx.daemon.store.require(made.url).root, view: `${ctx.daemon.origin}/a/${id}` };
  }
  async function openShell(artifact) {
    const page = await ctx.browser.load(artifact.view, { ready: `(${IN_PAGE}) && document.getElementById('status')?.dataset.ready === '1'`, ignore: [/favicon\.ico/] });
    await page.colorScheme('light');
    return page;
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
    return rects.filter(r => r?.frame).reduce(([x, y], f) => [x + f.frame[0], y + f.frame[1]], inner);
  }
  /** Clicks the page's button (`#picture` unless named) and waits until its run started. */
  async function picture(page, button = '#picture') {
    await page.cdp('Page.bringToFront', {});
    const n = (await runCount(page)) + 1;
    await page.click(...(await pointOf(page, button)));
    await until(async () => (await runCount(page)) >= n, 5000, 'the page to start a run');
    return n;
  }
  const asksOf = id => ctx.grantAsks.filter(a => a.artifactId === id);

  before(async () => {
    const tmp = tmpDir('page-media');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    const set = (name, value) => {
      if (!(name in ctx.restore)) ctx.restore[name] = process.env[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_MODELS', 'OPEN_ARTIFACTS_MEDIA_PROVIDERS']) set(name, undefined);
    // Keys a person may have in their shell: never used here.
    for (const name of Object.keys(process.env)) if (/_API_KEY$|^OPENAI_|^ELEVENLABS_|^GEMINI_|^GOOGLE_/.test(name)) set(name, undefined);
    ctx.home = path.join(tmp, 'home');
    set('OPEN_ARTIFACTS_HOME', ctx.home);
    set('OPEN_ARTIFACTS_USER_TYPES', path.join(tmp, 'types'));
    set('OPEN_ARTIFACTS_TYPE_SERVER_HOME', path.join(tmp, 'servers'));
    // A download of the providers package would fail at once: nothing listens there.
    set('OPEN_ARTIFACTS_REGISTRY', 'http://127.0.0.1:9/');
    set('npm_config_registry', 'http://127.0.0.1:9/');
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null, harnessCli: async () => [] });
    const libraryEvent = ctx.daemon.libraryEvent.bind(ctx.daemon);
    ctx.daemon.libraryEvent = event => {
      if (event.type === 'grant/ask') ctx.grantAsks.push(event);
      return libraryEvent(event);
    };
    const log = ctx.daemon.log.bind(ctx.daemon);
    ctx.daemon.log = line => {
      ctx.logs.push(String(line));
      return log(line);
    };
    // The person sets the source up as the Settings page does: the fixture, with a key no answer may carry.
    ctx.state = await readDaemon(ctx.home);
    await api(ctx.state, 'media.set', { name: 'fixture', source: { command: ['node', SOURCE], kinds: ['speech', 'transcript', 'image', 'music', 'video'], label: 'Fixture pictures', apiKey: KEY } });
    ctx.caller = { harness: 'dsh', session: 'e2e-page-media', workspace };
    ctx.browser = await launch({ width: 1280, height: 800 });
    ctx.a = await makeArtifact('Lighthouse');
    ctx.b = await makeArtifact('Harbour');
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.daemon?.close();
    for (const [name, value] of Object.entries(ctx.restore)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    removeTmp();
  });

  it('limits are read before anything is allowed, and ask nobody', T, async () => {
    const page = (ctx.pageA = await openShell(ctx.a));
    const limits = await inPage(page, 'window.limits');
    assert.equal(limits?.image?.name, 'fixture', JSON.stringify(limits));
    assert.equal(limits.image.source, 'Fixture pictures');
    assert.equal(limits.music?.name, 'fixture');
    assert.deepEqual(limits.video?.video?.aspects, ['16:9', '9:16', '1:1']);
    assert.equal(limits.sfx, null, 'no source makes sound effects');
    assert.equal(asksOf(ctx.a.id).length, 0);
    assert.equal(await page.evaluate("!!document.querySelector('[role=dialog]')"), false);
  });

  it('the first picture asks in the Shell; allowed, it is stored, loads from /_blob/, and says how it was made', T, async () => {
    const page = ctx.pageA;
    assert.equal(await page.evaluate("!!document.querySelector('[data-shell-ai-badge]')"), false);
    const n = await picture(page);
    await waitDialog(page);
    assert.equal(asksOf(ctx.a.id).length, 1);
    const text = await page.evaluate("document.querySelector('[role=dialog]').textContent");
    assert.match(text, /Lighthouse wants to make pictures/);
    assert.match(text, /Fixture pictures/);
    assert.match(text, /blocks all media requests from this page/);
    assert.equal(await page.evaluate("document.querySelector('[data-grant-media]').dataset.grantMedia"), 'image');
    await tap(page, "document.querySelector('[data-grant-allow]')", 'Allow this page');
    await waitNoDialog(page);
    const run = await ended(page, n);
    assert.equal(run.error, undefined, JSON.stringify(run.error));
    const ref = run.result.images[0].ref;
    assert.match(ref, /^\/_blob\/[0-9a-f]{32}$/);
    assert.deepEqual(run.loaded, { w: run.result.images[0].w, h: run.result.images[0].h }, 'the picture loads in the page');
    assert.equal(run.provenance?.kind, 'image');
    assert.equal(run.provenance?.by, 'page');
    assert.equal(run.provenance?.request?.prompt, 'A lighthouse at dusk');
    assert.equal(run.provenance?.name, 'fixture');
    assert.ok(await page.waitFor("window === window.top && document.querySelector('[data-shell-ai-badge]')?.getAttribute('aria-label').includes('Media · 1 today')", 10000), 'the media count appears without a reload');
    // Kept with the artifact, without the key; the key in no log line either.
    const file = path.join(ctx.a.root, '_blobs', 'media-provenance.json');
    assert.ok(fs.existsSync(file));
    assert.equal(fs.readFileSync(file, 'utf8').includes(KEY), false);
    assert.equal(ctx.logs.some(line => line.includes(KEY)), false);
  });

  it('the second picture asks nobody', T, async () => {
    const page = ctx.pageA;
    const n = await picture(page);
    const run = await ended(page, n);
    assert.equal(run.error, undefined, JSON.stringify(run.error));
    assert.equal(asksOf(ctx.a.id).length, 1);
    assert.ok(await page.waitFor("window === window.top && document.querySelector('[data-shell-ai-badge]')?.getAttribute('aria-label').includes('Media · 2 today')", 10000), 'a call without a dialog refreshes the count');
    await tap(page, "document.querySelector('[data-shell-ai-badge]')", 'the AI mark');
    assert.ok(await page.waitFor("window === window.top && document.querySelector('[data-usage-media-kind=image]')?.textContent.includes('2 pictures')", 10000));
    assert.match(await page.evaluate("document.querySelector('[data-usage-empty]').textContent"), /text model/);
    await page.press('Escape');
    await waitNoDialog(page);
  });

  it('"Don’t allow" on another artifact: not_granted, as an Error', T, async () => {
    const page = await openShell(ctx.b);
    const n = await picture(page);
    await waitDialog(page);
    await tap(page, "document.querySelector('[data-grant-deny]')", 'Don’t allow');
    await waitNoDialog(page);
    const run = await ended(page, n);
    assert.deepEqual([run.error?.code, run.error?.isError], ['not_granted', true]);
    assert.equal(fs.existsSync(path.join(ctx.b.root, '_blobs', 'media-provenance.json')), false, 'nothing was made');
  });
  it('music asks again, for music; allowed, it plays in the page and says how it was made', T, async () => {
    const page = ctx.pageA;
    const n = await picture(page, '#music');
    await waitDialog(page);
    assert.equal(asksOf(ctx.a.id).length, 2, 'pictures allowed do not allow music');
    assert.match(await page.evaluate("document.querySelector('[role=dialog]').textContent"), /Lighthouse wants to make music/);
    assert.equal(await page.evaluate("document.querySelector('[data-grant-media]').dataset.grantMedia"), 'music');
    await tap(page, "document.querySelector('[data-grant-allow]')", 'Allow this page');
    await waitNoDialog(page);
    const run = await ended(page, n);
    assert.equal(run.error, undefined, JSON.stringify(run.error));
    const clip = run.result.clips[0];
    assert.match(clip.ref, /^\/_blob\/[0-9a-f]{32}$/);
    assert.equal(clip.dur, 2);
    assert.deepEqual(run.loaded, { dur: 2 }, 'the music plays in the page');
    assert.deepEqual([run.provenance?.kind, run.provenance?.by, run.provenance?.request?.instrumental], ['music', 'page', true]);
  });

  it('a video clip asks for video; allowed, it is measured and kept with the page', T, async () => {
    const page = ctx.pageA;
    const n = await picture(page, '#video');
    await waitDialog(page);
    assert.match(await page.evaluate("document.querySelector('[role=dialog]').textContent"), /Lighthouse wants to make video clips/);
    await tap(page, "document.querySelector('[data-grant-allow]')", 'Allow this page');
    await waitNoDialog(page);
    const run = await ended(page, n);
    assert.equal(run.error, undefined, JSON.stringify(run.error));
    const clip = run.result.videos[0];
    assert.deepEqual([clip.w, clip.h, clip.dur, clip.mime], [36, 64, 2, 'video/mp4'], JSON.stringify(clip));
    assert.match(clip.ref, /^\/_blob\/[0-9a-f]{32}$/);
    const id = clip.ref.slice('/_blob/'.length);
    assert.ok(fs.readdirSync(path.join(ctx.a.root, '_blobs')).some(name => name === id || name.startsWith(`${id}.`)), 'the clip is one of the page\'s uploads');
    assert.deepEqual([run.provenance?.kind, run.provenance?.by, run.provenance?.request?.aspect], ['video', 'page', '9:16']);
    const usage = fs.readFileSync(path.join(ctx.home, 'usage', 'models.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(usage.filter(r => r.kind === 'video').map(r => r.units), [{ seconds: 2, pixels: 36 * 64 }]);
  });
});
