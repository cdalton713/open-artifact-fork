// Default design systems in the daemon's library: a real daemon (`open-artifacts daemon run`, from source, a temporary
// OPEN_ARTIFACTS_HOME and HOME on a free port), design systems made as an agent app makes them, and the person's mouse
// on the home page in Chrome.
//
//  (a) Two product folders, each with its own design system filed in it. The folder's menu, Design system, offers the
//      systems filed in that folder (and those above it) and None; picking one names it.
//  (b) An agent's `Artifact quickstart` for a deck with each folder as `library_folder` gets that folder's system first
//      in `related`, marked `default: "folder"`; `list {type: "design-system"}` the same; `list {scope: "folders"}`
//      says each folder's `design_system`.
//  (c) A design system's menu, Make my default: with no folder named, quickstart marks it `default: "you"`; Remove as my
//      default takes it back.
//
// `OA_E2E_SHOTS=<folder>` saves screenshots (names start `local-design-`): the folder menu's Design system choices and
// a design system's menu with Make my default.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const T = { timeout: 90000 };
const IGNORE = [/favicon\.ico/];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const idOf = url => url.slice('open-artifacts://artifact/'.length);
const shots = screenshots();
const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
const HOME = `!!document.querySelector('[data-artifact]')`;
const card = id => `[data-artifact="${id}"]`;
const folderCard = id => `[data-folder-card="${id}"]`;
const marked = items => (items ?? []).filter(item => item.default !== undefined).map(item => ({ url: item.url, default: item.default }));

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  if (!fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html'))) return 'the home page is not built (npm run build)';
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

describe('default design systems in the local library', { skip: skip() }, () => {
  const ctx = {};
  const ids = {};
  const caller = () => ({ session: 'maker-1', workspace: ctx.workspace });

  before(async () => {
    const root = tmpDir('library-design-defaults');
    ctx.root = root;
    ctx.home = path.join(root, 'oa-home');
    ctx.workspace = path.join(root, 'work');
    const userHome = path.join(root, 'user-home');
    for (const dir of [ctx.workspace, userHome, ctx.home]) fs.mkdirSync(dir, { recursive: true });
    ctx.env = {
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
    for (const key of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN']) delete ctx.env[key];
    const port = await freePort();
    ctx.daemonOut = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(port)], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.daemon.stderr.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.exited = new Promise(resolve => ctx.daemon.once('exit', resolve));
    ctx.kill = () => ctx.daemon.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.kill);
    assert.ok(await until(() => fs.existsSync(path.join(ctx.home, 'daemon.json')), 30000), `the daemon did not start:\n${ctx.daemonOut}`);
    ctx.state = JSON.parse(fs.readFileSync(path.join(ctx.home, 'daemon.json'), 'utf8'));

    ctx.host = await createHarness({ harness: 'design-defaults-e2e', agentName: 'Maker', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued' });
    await ctx.host.ready();
    await ctx.host.attach({ ...caller(), title: 'Maker chat', status: 'idle' });
    for (const [key, title] of [['systemA', 'Harbor system'], ['systemB', 'Meadow system'], ['mine', 'My own system']]) {
      const made = await ctx.host.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/design-system', title, open: 'never' }, caller());
      assert.equal(made.error, undefined, JSON.stringify(made.error));
      ids[key] = idOf(made.url);
    }
    ctx.folderA = (await api('folders.create', { name: 'Product Harbor', parentId: null })).folder;
    ctx.folderB = (await api('folders.create', { name: 'Product Meadow', parentId: null })).folder;
    await api('folders.move', { kind: 'artifact', id: ids.systemA, to: ctx.folderA.id });
    await api('folders.move', { kind: 'artifact', id: ids.systemB, to: ctx.folderB.id });
    ctx.browser = await launch({ width: 1280, height: 860 });
  });

  after(async () => {
    await ctx.browser?.close();
    await ctx.host?.close?.();
    if (ctx.daemon && ctx.daemon.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    ctx.kill?.();
    if (ctx.kill) process.off('exit', ctx.kill);
    removeTmp(ctx.root);
  });

  async function api(route, body) {
    const response = await fetch(`${ctx.state.url}/api/open-artifacts.${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${ctx.state.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const answer = await response.json();
    assert.ok(response.ok, `${route}: ${response.status} ${JSON.stringify(answer)}`);
    return answer;
  }
  const folderNow = async id => (await api('folders')).folders.find(f => f.id === id);
  const related = async (extra = {}) => {
    const out = await ctx.host.call('Artifact', { action: 'quickstart', type: 'slides', ...extra }, caller());
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out.related;
  };
  const loadHome = () => ctx.browser.load(`${ctx.state.url}/`, { ready: HOME, ignore: IGNORE });
  const middle = async (page, selector) => {
    assert.ok(await page.waitFor(`!!${q(selector)}`, 10000), `nothing matches ${selector}`);
    return page.evaluate(`(() => { const e = ${q(selector)}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  };
  const clickOn = async (page, selector) => page.click(...(await middle(page, selector)));
  const moreOf = async (page, item) => {
    await page.hover(...(await middle(page, item)));
    await clickOn(page, `${item} .oa-actions .oa-act[aria-haspopup=menu]`);
    assert.ok(await page.waitFor(`!!document.querySelector('.oa-menu')`, 5000), `the menu of ${item} opens`);
  };

  it("(a) a folder's menu names one of the design systems filed in it", T, async () => {
    const page = await loadHome();
    try {
      for (const [folder, system] of [[ctx.folderA, ids.systemA], [ctx.folderB, ids.systemB]]) {
        await moreOf(page, folderCard(folder.id));
        await page.hover(...(await middle(page, '.oa-menu [data-testid=folder-design-system]')));
        assert.ok(await page.waitFor(`!!${q(`.oa-menu [data-design-system="${system}"]`)}`, 5000), 'the submenu offers the system filed in the folder');
        const offered = await page.evaluate("[...document.querySelectorAll('.oa-menu [data-design-system]')].map(b => b.dataset.designSystem)");
        assert.deepEqual(offered, ['', system], 'None, then only the system filed in that folder');
        if (folder === ctx.folderA) await shots(page, 'local-design-folder-menu.png');
        await clickOn(page, `.oa-menu [data-design-system="${system}"]`);
        assert.ok(await until(async () => (await folderNow(folder.id))?.designSystem?.id === system, 10000), 'the daemon keeps it');
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('(b) quickstart and list mark each folder\u2019s own system for a new artifact filed there', T, async () => {
    const url = id => `open-artifacts://artifact/${id}`;
    const a = await related({ library_folder: ctx.folderA.id });
    assert.equal(a[0]?.url, url(ids.systemA));
    assert.deepEqual(marked(a), [{ url: url(ids.systemA), default: 'folder' }]);
    assert.deepEqual(marked(await related({ library_folder: ctx.folderB.id })), [{ url: url(ids.systemB), default: 'folder' }]);
    const listed = await ctx.host.call('Artifact', { action: 'list', type: 'design-system', library_folder: ctx.folderB.id }, caller());
    assert.deepEqual(marked(listed.artifacts), [{ url: url(ids.systemB), default: 'folder' }]);
    const folders = (await ctx.host.call('Artifact', { action: 'list', scope: 'folders' }, caller())).folders;
    assert.deepEqual(folders.find(f => f.id === ctx.folderA.id)?.design_system, { url: url(ids.systemA), title: 'Harbor system', from: ctx.folderA.id });
    assert.deepEqual(marked(await related()), [], 'no folder named and no default of the person\u2019s own: nothing marked');
  });

  it('(c) Make my default on a design system: the default with no folder named', T, async () => {
    const page = await loadHome();
    try {
      await moreOf(page, card(ids.mine));
      assert.ok(await page.waitFor(`!!${q('.oa-menu [data-testid=design-default-make]')}`, 5000), 'the menu has Make my default');
      await shots(page, 'local-design-make-default.png');
      await clickOn(page, '.oa-menu [data-testid=design-default-make]');
      assert.ok(await until(async () => (await api('design-systems.default')).you === ids.mine, 10000), 'the daemon keeps it');
      assert.deepEqual(marked(await related()), [{ url: `open-artifacts://artifact/${ids.mine}`, default: 'you' }]);
      assert.deepEqual(marked(await related({ library_folder: ctx.folderA.id })), [{ url: `open-artifacts://artifact/${ids.systemA}`, default: 'folder' }], "a folder's own still wins");
      await moreOf(page, card(ids.mine));
      assert.ok(await page.waitFor(`!!${q('.oa-menu [data-testid=design-default-remove]')}`, 5000), 'now Remove as my default');
      await clickOn(page, '.oa-menu [data-testid=design-default-remove]');
      assert.ok(await until(async () => (await api('design-systems.default')).you === null, 10000));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });
});
