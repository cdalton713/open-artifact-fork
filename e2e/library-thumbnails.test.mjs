// The thumbnails of the library: what a host goes by to take one, on the real page of every type, and what the daemon keeps.
//  (a) An artifact with nothing in it yet: its page never says the artifact is drawn (`shownScript`), or, for a page
//      artifact, whose content is on another origin, its picture is one that shows next to nothing (`almostEmptyPicture`).
//      A picture of it sent without looking, as an app sends one of its embedded view, is not kept.
//  (b) One with content (`test-artifacts/`, and a page written here): its page says so, its picture shows something, and the
//      daemon keeps it as the thumbnail.
//  (c) The thumbnail stays when the artifact changes and another picture comes in.
//  (d) Another cover chosen in a design is asked for (`thumbnailWanted`) and takes the place of the old one.
// A daemon of its own (temporary home, free port). `OA_E2E_SHOTS=<folder>` keeps the pictures.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { almostEmptyPicture, areaScript, captureRecipe, shownScript } from '../packages/library-page/src/library/capture.ts';
import { findChrome, launch } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const SHOTS = process.env.OA_E2E_SHOTS || null;
/** An artifact of each type with something in it. */
const SAMPLES = {
  docs: 'test-artifacts/docs/review',
  sheets: 'test-artifacts/sheets/sales',
  whiteboard: 'test-artifacts/whiteboard/elements',
  data: 'test-artifacts/data/crossings',
  'design-system': 'test-artifacts/design-system/tidepool',
  slides: 'test-artifacts/slides/ferry',
  design: 'test-artifacts/design/locks',
  motion: 'test-artifacts/motion/night-trains',
  page: null,
};
const PAGE = `<!doctype html><title>Ferry times</title><style>body{margin:0;font:20px/1.5 system-ui}header{background:#0b3443;color:#d9f88e;padding:48px}td{border:1px solid #9ab;padding:12px 24px}</style>
<header><h1>Ferry times</h1><p>Every boat from the north pier, summer timetable.</p></header>
<table>${['Harbour', 'Lighthouse', 'Old town', 'East beach'].map((stop, i) => `<tr><td>${stop}</td><td>${7 + i}:15</td><td>${11 + i}:40</td><td>${16 + i}:05</td></tr>`).join('')}</table>`;
const TYPES = Object.keys(SAMPLES);
/** How long a blank artifact's page is watched. Those with content say they are drawn within a second or two. */
const BLANK_MS = 5000;
const sleep = ms => new Promise(done => setTimeout(done, ms));

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const missing = TYPES.filter(type => !fs.existsSync(path.join(repoRoot, 'artifact-types', type, 'SKILL.md')));
  if (missing.length) return `no artifact type ${missing.join(', ')}`;
  if (!fs.existsSync(path.join(repoRoot, 'artifact-types', 'docs', 'scripts', 'editors', 'docs', 'index.html'))) return 'the types are not built (npm run build)';
  return false;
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

describe('the thumbnails of the library', { skip: skip() }, () => {
  const ctx = {};
  const caller = { session: 'maker-1' };
  /** One of the daemon's library routes. */
  const api = async (route, { query = {}, body, raw } = {}) => {
    const response = await fetch(`${ctx.state.url}/api/open-artifacts.${route}?${new URLSearchParams(query)}`, {
      method: body !== undefined || raw ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${ctx.state.token}`, 'Content-Type': raw ? 'image/jpeg' : 'application/json' },
      ...(raw ? { body: raw } : body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    assert.ok(response.ok, `${route}: ${response.status} ${text}`);
    return JSON.parse(text);
  };
  const viewOf = id => api('artifact', { query: { id } });
  const keep = (id, v, raw) => api('artifacts.thumbnail', { query: { id, v, drawn: '1' }, raw });
  /** The artifact's page, as a host loads it for a picture. */
  const load = async id => {
    const { page_url } = await api('artifacts.preview', { body: { id } });
    return ctx.browser.load(page_url, { ready: `document.readyState === 'complete' && document.body.childElementCount > 0`, settle: 0 });
  };
  /** A JPEG of the part of the page that is the artifact, 720 wide, as a host saves one. */
  const pictureOf = async (page, type, name) => {
    const { find } = captureRecipe(type);
    const rect = (await page.evaluate(areaScript(find))) ?? (await page.evaluate('({ x: 0, y: 0, width: innerWidth, height: innerHeight })'));
    const { data } = await page.cdp('Page.captureScreenshot', { format: 'jpeg', quality: 82, clip: { ...rect, scale: Math.min(1, 720 / rect.width) } });
    const jpeg = Buffer.from(data, 'base64');
    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      fs.writeFileSync(path.join(SHOTS, `${name}.jpg`), jpeg);
    }
    return jpeg;
  };

  before(async () => {
    const root = tmpDir('library-thumbnails');
    ctx.home = path.join(root, 'oa-home');
    ctx.workspace = path.join(root, 'work');
    const userHome = path.join(root, 'user-home');
    for (const dir of [ctx.workspace, userHome, ctx.home]) fs.mkdirSync(dir, { recursive: true });
    const env = {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: path.join(root, 'types'),
      OPEN_ARTIFACTS_INSTALLED_TYPES: path.join(root, 'installed-types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'servers'),
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
    };
    for (const key of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN']) delete env[key];
    const port = await freePort();
    assert.notEqual(port, 4800);
    let out = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(port)], { env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', chunk => (out += chunk));
    ctx.daemon.stderr.on('data', chunk => (out += chunk));
    ctx.exited = new Promise(resolve => ctx.daemon.once('exit', resolve));
    ctx.kill = () => ctx.daemon.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.kill);
    assert.ok(await until(() => fs.existsSync(path.join(ctx.home, 'daemon.json')), 30000), `the daemon did not start:\n${out}`);
    ctx.state = JSON.parse(fs.readFileSync(path.join(ctx.home, 'daemon.json'), 'utf8'));
    caller.workspace = ctx.workspace;
    ctx.host = await createHarness({ harness: 'library-thumbnails-e2e', agentName: 'Maker', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued' });
    await ctx.host.ready();
    await ctx.host.attach({ ...caller, title: 'Maker chat', status: 'idle' });

    ctx.blank = {};
    ctx.made = {};
    for (const type of TYPES) {
      ctx.blank[type] = (await api('artifacts.create', { body: { type, title: `Blank ${type}`, blank: true, folder: path.join(ctx.workspace, `blank-${type}`) } })).id;
      const folder = path.join(ctx.workspace, type);
      if (SAMPLES[type]) fs.cpSync(path.join(repoRoot, SAMPLES[type]), folder, { recursive: true });
      else {
        fs.mkdirSync(folder);
        fs.writeFileSync(path.join(folder, 'index.html'), PAGE);
      }
      const adopted = await ctx.host.call('Artifact', { action: 'adopt', folder, type_url: `open-artifacts://type/${type}`, title: `Some ${type}` }, caller);
      assert.equal(adopted.error, undefined, JSON.stringify(adopted.error));
      ctx.made[type] = { id: adopted.url.split('/').pop(), folder };
    }
    ctx.browser = await launch({ width: 1280, height: 800 });
  });

  after(async () => {
    await ctx.browser?.close();
    ctx.host?.close();
    if (ctx.daemon?.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    ctx.kill?.();
    if (ctx.kill) process.off('exit', ctx.kill);
    removeTmp();
  });

  it('(a) an artifact with nothing in it is not taken for a drawn one', T, async () => {
    const pages = await Promise.all(TYPES.map(async type => [type, await load(ctx.blank[type])]));
    try {
      const drawn = new Set();
      for (const end = Date.now() + BLANK_MS; Date.now() < end; await sleep(200)) {
        for (const [type, page] of pages) if (await page.evaluate(shownScript(captureRecipe(type)))) drawn.add(type);
      }
      assert.deepEqual([...drawn], ['page']);
      const page = pages.find(([type]) => type === 'page')[1];
      assert.equal(almostEmptyPicture(await pictureOf(page, 'page', 'blank-page')), true, 'the picture of an empty page');
      for (const [type, page] of pages) {
        await ctx.host.saveThumbnail(`open-artifacts://artifact/${ctx.blank[type]}`, await pictureOf(page, 'any', `blank-${type}`));
        assert.equal((await viewOf(ctx.blank[type])).thumbnail, null, type);
      }
    } finally {
      await Promise.all(pages.map(([, page]) => page.close()));
    }
  });

  for (const type of TYPES) {
    it(`(b) ${type}: one with content is drawn, and its picture is kept as the thumbnail`, T, async () => {
      const { id } = ctx.made[type];
      const page = await load(id);
      try {
        assert.ok(await page.waitFor(shownScript(captureRecipe(type)), 20000), 'the page never said the artifact is drawn');
        await sleep(1500);
        const jpeg = await pictureOf(page, type, type);
        assert.equal(almostEmptyPicture(jpeg), false, `${jpeg.length} bytes`);
        ctx.made[type].jpeg = jpeg;
        const before = await viewOf(id);
        assert.equal(before.thumbnail, null);
        assert.deepEqual(await keep(id, before.contentAt, jpeg), { thumbnail: before.contentAt });
        const { thumbnail } = await viewOf(id);
        assert.deepEqual(Buffer.from(await (await fetch(ctx.state.url + thumbnail)).arrayBuffer()), jpeg);
      } finally {
        await page.close();
      }
    });
  }

  it('(c) the thumbnail stays when the artifact changes', T, async () => {
    const { id, folder, jpeg } = ctx.made.page;
    const before = await viewOf(id);
    fs.writeFileSync(path.join(folder, 'index.html'), '<!doctype html><title>Changed</title><h1>Changed</h1>');
    assert.ok(await until(async () => (await viewOf(id)).contentAt !== before.contentAt, 15000), 'the change was not seen');
    const changed = await viewOf(id);
    assert.equal(changed.thumbnail, before.thumbnail);
    assert.equal(changed.thumbnailWanted, undefined);
    await keep(id, changed.contentAt, ctx.made.docs.jpeg);
    await ctx.host.saveThumbnail(`open-artifacts://artifact/${id}`, ctx.made.docs.jpeg);
    const after = await viewOf(id);
    assert.equal(after.thumbnail, before.thumbnail);
    assert.deepEqual(Buffer.from(await (await fetch(ctx.state.url + after.thumbnail)).arrayBuffer()), jpeg);
  });

  it('(d) another cover chosen in a design is asked for, and replaces the old one', T, async () => {
    const { id, folder } = ctx.made.design;
    const before = await viewOf(id);
    assert.equal(before.thumbnailWanted, undefined);
    const index = path.join(folder, 'project', 'canvas.json');
    const canvas = JSON.parse(fs.readFileSync(index, 'utf8'));
    canvas.cover = Object.keys(canvas.boards).at(-1);
    fs.writeFileSync(index, JSON.stringify(canvas));
    assert.ok(await until(async () => (await viewOf(id)).thumbnailWanted === true, 15000), 'the new cover was not asked for');
    const { contentAt } = await viewOf(id);
    assert.deepEqual(await keep(id, contentAt, ctx.made.slides.jpeg), { thumbnail: contentAt });
    const after = await viewOf(id);
    assert.equal(after.thumbnailWanted, undefined);
    assert.notEqual(after.thumbnail, before.thumbnail);
  });
});
