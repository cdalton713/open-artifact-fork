// Default design systems on a site: the real Node host (`packages/host`) on a free port, its owner signed in with the
// owner key in Chrome and over remote MCP (OAuth, `/mcp`).
//
//  (a) Two product folders, each with its own design system filed in it (uploaded as the home page's Upload does).
//      The folder's menu, Design system, offers the system filed in that folder; picking it names it.
//  (b) An agent's `Artifact quickstart` for a deck with each folder as `library_folder` gets that folder's system first
//      in `related`, marked `default: "folder"`; `list {type: "design-system"}` the same; `list {scope: "folders"}`
//      says each folder's `design_system`. With no folder named (and no default folder): nothing of a folder's.
//  (c) The Share panel of a design system everyone on the site can open: a site admin makes it the site's default
//      there (on the settings page behind the panel's gear), and quickstart with no folder named marks it
//      `default: "site"`. One only some people can open cannot be.
//
// `OA_E2E_SHOTS=<folder>` saves screenshots (names start `site-design-`): the folder menu's Design system choices, and
// the Share panel's default design system, on and refused.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { freePort, zipFolder } from './lib/cloudflare.mjs';
import { cookieOf } from './lib/host-page.mjs';
import { until } from './lib/http.mjs';
import { openSettings } from './lib/site-share.mjs';
import { CLIENT, connect, mcpClient } from './lib/mcp-host.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const SAMPLE = path.join(repoRoot, 'test-artifacts', 'design-system', 'tidepool');
const IGNORE = [/favicon\.ico/];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const shots = screenshots();
const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
const LIBRARY = '[data-site-library] [data-testid=open-artifacts-page]';
const card = id => `[data-artifact="${id}"]`;
const folderCard = id => `[data-folder-card="${id}"]`;
const url = id => `open-artifacts://artifact/${id}`;
const marked = items => (items ?? []).filter(item => item.default !== undefined).map(item => ({ url: item.url, default: item.default }));

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/home/index.html', 'dist/daemon/shell/index.html'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `the host's pages are not built (npm run build): no ${missing.join(', ')}` : false;
}

describe('default design systems on a site', { skip: skip() }, () => {
  const ctx = {};
  const ids = {};

  /** A Library API route as the owner: its JSON (a POST with `body`, JSON or a zip). */
  const api = async (route, body, type = 'application/json') => {
    const answer = await fetch(`${ctx.app}/api/open-artifacts.${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { cookie: `oa_session=${ctx.session}`, ...(body ? { origin: ctx.app, 'content-type': type } : {}) },
      ...(body ? { body: type === 'application/json' ? JSON.stringify(body) : body } : {}),
    });
    const text = await answer.text();
    return { status: answer.status, body: JSON.parse(text) };
  };
  const ok = async (route, body, type) => {
    const answer = await api(route, body, type);
    assert.ok(answer.status < 300, `${route}: ${answer.status} ${JSON.stringify(answer.body)}`);
    return answer.body;
  };

  before(async () => {
    const dir = tmpDir('site-design-defaults');
    ctx.dir = dir;
    const port = await freePort();
    ctx.app = `http://localhost:${port}`;
    const env = {
      ...process.env,
      OA_DATA_DIR: path.join(dir, 'data'),
      OA_PORT: String(port),
      OA_BIND: '127.0.0.1',
      OA_APP_ORIGIN: ctx.app,
      OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`,
      // The MCP client speaks the revision of the Events extension, which the site offers with it on.
      OA_MCP_EVENTS: 'poll',
      OA_OAUTH_CLIENTS: JSON.stringify([CLIENT]),
    };
    for (const key of ['OA_OWNER_KEY', 'OA_SIGNING_KEYS', 'OA_PLUGINS', 'OA_PLUGINS_FILE']) delete env[key];
    ctx.log = '';
    ctx.host = spawn(process.execPath, [MAIN, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.host.stdout.on('data', chunk => (ctx.log += chunk));
    ctx.host.stderr.on('data', chunk => (ctx.log += chunk));
    ctx.stopHost = () => ctx.host.exitCode === null && ctx.host.kill('SIGKILL');
    process.on('exit', ctx.stopHost);
    const signIn = () => /(http:\/\/\S+\/auth\/sign-in#key=\S+)/.exec(ctx.log)?.[1];
    await until(signIn, 30000);
    assert.ok(signIn(), `the host printed no sign-in address:\n${ctx.log}`);

    // The owner signs in in Chrome; the same session approves an MCP connection.
    ctx.browser = await launch({ width: 1280, height: 860 });
    const page = await ctx.browser.load(signIn(), { ready: "document.getElementById('key')?.value.length > 0", ignore: IGNORE });
    await clickOn(page, 'form[action="/auth/owner-key"] button[type=submit]');
    assert.ok(await page.waitFor(`location.href === ${JSON.stringify(`${ctx.app}/`)}`, 20000), 'not signed in');
    ctx.session = await cookieOf(page, ctx.app, 'oa_session');
    await page.close();
    ctx.mcp = mcpClient(ctx.app, await connect(ctx.app, ctx.session));

    // Three design systems, uploaded as the home page's Upload does, then named; two filed in a product folder each.
    const zip = await zipFolder(SAMPLE);
    for (const [key, title] of [['harbor', 'Harbor system'], ['meadow', 'Meadow system'], ['brand', 'Brand system']]) {
      const made = await ok('artifacts.import', zip, 'application/zip');
      assert.equal(made.type, 'design-system', JSON.stringify(made));
      ids[key] = made.id;
      await ok('artifacts.update', { id: ids[key], title });
    }
    ctx.harbor = (await ok('folders.create', { name: 'Product Harbor', parentId: null })).folder;
    ctx.meadow = (await ok('folders.create', { name: 'Product Meadow', parentId: null })).folder;
    await ok('folders.move', { kind: 'artifact', id: ids.harbor, to: ctx.harbor.id });
    await ok('folders.move', { kind: 'artifact', id: ids.meadow, to: ctx.meadow.id });
  });

  after(async () => {
    await ctx.browser?.close();
    if (ctx.host) {
      const exited = new Promise(resolve => (ctx.host.exitCode !== null ? resolve() : ctx.host.once('exit', resolve)));
      ctx.host.kill('SIGTERM');
      await Promise.race([exited, sleep(5000)]);
      ctx.stopHost();
      process.off('exit', ctx.stopHost);
    }
    removeTmp(ctx.dir);
  });

  const middle = async (page, selector) => {
    assert.ok(await page.waitFor(`!!${q(selector)}`, 10000), `nothing matches ${selector}`);
    return page.evaluate(`(() => { const e = ${q(selector)}; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  };
  async function clickOn(page, selector) {
    return page.click(...(await middle(page, selector)));
  }
  const moreOf = async (page, item) => {
    await page.hover(...(await middle(page, item)));
    await clickOn(page, `${item} .oa-actions .oa-act[aria-haspopup=menu]`);
    assert.ok(await page.waitFor(`!!${q('.oa-menu')}`, 5000), `the menu of ${item} opens`);
  };
  const related = async (extra = {}) => {
    const out = await ctx.mcp.tool('Artifact', { action: 'quickstart', intent: 'slides', ...extra });
    assert.equal(out.recommended?.id, 'slides', JSON.stringify(out.recommended));
    return out.related;
  };

  it("(a) a folder's menu names the design system filed in it", T, async () => {
    const page = await ctx.browser.load(`${ctx.app}/`, { ready: `!!${q(LIBRARY)} && !!${q(folderCard(ctx.harbor.id))}`, ignore: IGNORE });
    try {
      for (const [folder, system] of [[ctx.harbor, ids.harbor], [ctx.meadow, ids.meadow]]) {
        await moreOf(page, folderCard(folder.id));
        await page.hover(...(await middle(page, '.oa-menu [data-testid=folder-design-system]')));
        assert.ok(await page.waitFor(`!!${q(`.oa-menu [data-design-system="${system}"]`)}`, 5000), 'the submenu offers the system filed in the folder');
        const offered = await page.evaluate("[...document.querySelectorAll('.oa-menu [data-design-system]')].map(b => b.dataset.designSystem)");
        assert.deepEqual(offered, ['', system], 'None, then only the system filed in that folder');
        if (folder === ctx.harbor) await shots(page, 'site-design-folder-menu.png');
        await clickOn(page, `.oa-menu [data-design-system="${system}"]`);
        assert.ok(await until(async () => (await ok('folders')).folders.find(f => f.id === folder.id)?.designSystem?.id === system, 10000), 'the site keeps it');
      }
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("(b) quickstart and list over MCP mark each product folder's own system", T, async () => {
    const harbor = await related({ library_folder: ctx.harbor.id });
    assert.equal(harbor[0]?.url, url(ids.harbor));
    assert.deepEqual(marked(harbor), [{ url: url(ids.harbor), default: 'folder' }]);
    assert.deepEqual(marked(await related({ library_folder: ctx.meadow.id })), [{ url: url(ids.meadow), default: 'folder' }]);
    const listed = await ctx.mcp.tool('Artifact', { action: 'list', type: 'design-system', library_folder: ctx.meadow.id });
    assert.deepEqual(marked(listed.artifacts), [{ url: url(ids.meadow), default: 'folder' }]);
    const folders = (await ctx.mcp.tool('Artifact', { action: 'list', scope: 'folders' })).folders;
    assert.deepEqual(folders.find(f => f.id === ctx.harbor.id)?.design_system, { url: url(ids.harbor), title: 'Harbor system', from: ctx.harbor.id });
    assert.deepEqual(marked(await related()), [], 'no folder named, no default of the person\u2019s own or the site\u2019s');
  });

  it("(c) a site admin makes a design system everyone can open the site's default in its Share panel", T, async () => {
    // The switch is on the panel's settings page, behind the gear in its title row. One only its owner can open cannot
    // be the default: the page says how to get one that can.
    let page = await ctx.browser.load(`${ctx.app}/a/${ids.harbor}?panel=share`, { ready: `!!${q('[data-share-settings-open]')}`, ignore: IGNORE });
    try {
      await openSettings(page);
      assert.ok(await page.waitFor(`!!${q('[data-site-default-not-everyone]')}`, 10000), 'the panel says only one everyone can open qualifies');
      assert.equal(await page.evaluate(`${q('[data-share-setting="siteDefault"]')}?.dataset.on`), 'false');
      await shots(page, 'site-design-share-refused.png');
    } finally {
      await page.close();
    }
    await ok('artifact.share', { id: ids.brand, access: 'public' });
    page = await ctx.browser.load(`${ctx.app}/a/${ids.brand}?panel=share`, { ready: `!!${q('[data-share-settings-open]')}`, ignore: IGNORE });
    try {
      await openSettings(page);
      assert.ok(await page.waitFor(`!!${q('[data-site-default] [role=switch]')}`, 10000), 'the settings page has the switch');
      await clickOn(page, '[data-site-default] [role=switch]');
      assert.ok(await until(async () => (await ok('design-systems.default')).site === ids.brand, 10000), 'the site keeps it');
      assert.ok(await page.waitFor(`${q('[data-site-default] [role=switch]')}?.getAttribute('aria-checked') === 'true'`, 10000), 'the switch shows it');
      await shots(page, 'site-design-share-default.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
    assert.deepEqual(marked(await related()), [{ url: url(ids.brand), default: 'site' }]);
    assert.deepEqual(marked(await related({ library_folder: ctx.harbor.id })), [{ url: url(ids.harbor), default: 'folder' }], "a folder's own still wins");
  });
});
