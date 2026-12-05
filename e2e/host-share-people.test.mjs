// The cloud host's own Share panel on a host that shares with people by email address only (`OA_SHARE_PEOPLE=email`),
// in Chrome: the real Node host (`packages/host`) on a free port with one imported artifact; the owner signs in with the
// printed address and opens it.
//
// The people field says it takes email addresses only (its placeholder and the line under it); an `@domain` is refused
// in the panel before anything is sent to the host (no request to the share route); an email address is added, and the
// host has the person.
//
// A library folder's Share dialog on the host's home page follows the same kinds: its field takes email addresses only,
// a domain is refused before anything is sent, an email is added.
//
// Screenshots go to `OA_E2E_SHOTS` when it is set.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const SAMPLE = path.join(repoRoot, 'test-artifacts', 'docs', 'browser-qa');
const IGNORE = [/favicon\.ico/];
const SHARE_BUTTON = `header button[aria-label="Share"]`;
const FIELD = '[data-share-add-people]';
const shots = screenshots();
const J = JSON.stringify;
const q = selector => `document.querySelector(${J(selector)})`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/server/editors/docs/index.html', 'dist/server/support.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `the host's pages are not built (npm run build): no ${missing.join(', ')}` : false;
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

const centerOf = selector => `(() => { const e = ${selector}; if (!e) return null; const r = e.getBoundingClientRect(); return r.width && r.height ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`;

async function clickOn(page, selector, what = selector) {
  assert.ok(await page.waitFor(`!!${centerOf(selector)}`, 15000), `nothing to click: ${what}`);
  await page.click(...(await page.evaluate(centerOf(selector))));
}

describe('the cloud host’s Share panel where people are shared with by email address only', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    ctx.tmp = tmpDir('host-share-people');
    const data = path.join(ctx.tmp, 'data');
    const port = await freePort();
    ctx.app = `http://localhost:${port}`;
    ctx.env = { ...process.env, OA_DATA_DIR: data, OA_PORT: String(port), OA_BIND: '127.0.0.1', OA_APP_ORIGIN: ctx.app, OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`, OA_SHARE_PEOPLE: 'email' };
    for (const name of ['OA_OWNER_KEY', 'OA_SIGNING_KEYS', 'OA_CONTENT_SAME_SITE', 'OA_GUESTS', 'OA_PUBLIC_ACCESS']) delete ctx.env[name];
    const imported = spawnSync(process.execPath, [MAIN, 'import', SAMPLE], { env: ctx.env, encoding: 'utf8', timeout: 60000 });
    assert.equal(imported.status, 0, `import failed: ${imported.stderr}`);
    ctx.id = /as (art_[0-9a-z]+)/.exec(imported.stdout)?.[1];
    assert.ok(ctx.id, imported.stdout);
    ctx.log = '';
    ctx.host = spawn(process.execPath, [MAIN, 'serve'], { env: ctx.env, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.host.stdout.on('data', chunk => (ctx.log += chunk));
    ctx.host.stderr.on('data', chunk => (ctx.log += chunk));
    ctx.stopHost = () => ctx.host.exitCode === null && ctx.host.kill('SIGKILL');
    process.on('exit', ctx.stopHost);
    const signIn = () => /(http:\/\/\S+\/auth\/sign-in#key=\S+)/.exec(ctx.log)?.[1];
    await until(signIn, 30000);
    ctx.signIn = signIn();
    assert.ok(ctx.signIn, `the host printed no sign-in address:\n${ctx.log}`);
    ctx.browser = await launch({ width: 1280, height: 900 });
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
    removeTmp(ctx.tmp);
  });

  it('the field takes email addresses only: a domain is refused before any request, an email is added', T, async () => {
    const home = await ctx.browser.load(ctx.signIn, { ready: "document.getElementById('key')?.value.length > 0", ignore: IGNORE });
    await clickOn(home, "document.querySelector('form[action=\"/auth/owner-key\"] button[type=submit]')", 'Sign in');
    assert.ok(await home.waitFor(`location.href === ${J(`${ctx.app}/`)}`, 20000), 'did not land on the home page');
    const page = await ctx.browser.load(`${ctx.app}/a/${ctx.id}`, { ready: `!!${q(SHARE_BUTTON)}`, ignore: IGNORE });
    try {
      // The boot says which kinds the host shares with.
      assert.deepEqual(await page.evaluate('window.__OPEN_ARTIFACTS_BOOT__?.cloud?.people ?? null'), ['email']);
      await clickOn(page, q(SHARE_BUTTON), 'Share');
      assert.ok(await page.waitFor(`!!${q(FIELD)}`, 15000), await page.evaluate('document.body.innerText'));
      assert.equal(await page.evaluate(`${q(FIELD)}.dataset.shareAddPeople`), 'email');
      assert.equal(await page.evaluate(`${q(FIELD)}.placeholder`), 'Email address');
      assert.equal(await page.evaluate(`${q('[data-share-add-hint]')}?.textContent`), 'This site shares with people by email address only.');
      // Every request the page sends from now on.
      await page.evaluate(`(() => { window.__sent = []; const f = window.fetch; window.fetch = (input, init) => { window.__sent.push([init?.method ?? 'GET', String(input?.url ?? input)]); return f(input, init); }; })()`);
      const type = async value => {
        await page.evaluate(`(() => { const e = ${q(FIELD)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${J(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await page.evaluate(`${q(FIELD)}.form.requestSubmit()`);
      };
      await type('@example.com');
      assert.ok(await page.waitFor(`!!${q('[data-share-add-error]')}`, 5000));
      assert.match(await page.evaluate(`${q('[data-share-add-error]')}.textContent`), /^This site shares with people by email address only, not with everyone at a domain: @example\.com/);
      await sleep(300);
      assert.deepEqual(await page.evaluate(`window.__sent.filter(([method]) => method !== 'GET')`), [], 'nothing was sent to the host');
      if (shots.dir) {
        fs.mkdirSync(shots.dir, { recursive: true });
        const { data } = await page.cdp('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(shots.dir, 'host-people-email-only.png'), Buffer.from(data, 'base64'));
      }
      await type('bob@example.com');
      assert.ok(await page.waitFor(`!!${q('[data-share-member="email:bob@example.com"]')}`, 15000), await page.evaluate('document.body.innerText'));
      assert.ok((await page.evaluate(`window.__sent.filter(([method]) => method !== 'GET').length`)) > 0, 'the email went to the host');
    } finally {
      await page.close();
      await home.close();
    }
  });

  it("a library folder's Share dialog on the home page follows the same kinds: a domain is refused, an email is added", T, async () => {
    // Signed in by the test above (the browser keeps the session): a folder of the owner's, made through the Library API.
    const home = await ctx.browser.load(`${ctx.app}/`, { ready: "!!document.querySelector('[data-site-library] [data-testid=open-artifacts-page]')", ignore: IGNORE });
    let folder;
    try {
      folder = await home.evaluate(`fetch('/api/open-artifacts.folders.create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Team', parentId: null }) }).then(r => r.json()).then(a => a.folder?.id ?? null)`);
      assert.ok(folder, 'the folder was made');
      const view = await home.evaluate(`fetch('/api/open-artifacts.folder.share?id=${encodeURIComponent(folder)}').then(r => r.json())`);
      assert.deepEqual(view.people, ['email'], "the folder's share view says which kinds the host shares with");
    } finally {
      await home.close();
    }
    const page = await ctx.browser.load(`${ctx.app}/f/${folder}`, { ready: "!!document.querySelector('[data-testid=folder-share]')", ignore: IGNORE });
    const DIALOG = '[data-folder-share-dialog]';
    const field = `${DIALOG} ${FIELD}`;
    try {
      await clickOn(page, q('[data-testid=folder-share]'), 'Share');
      assert.ok(await page.waitFor(`!!${q(field)}`, 15000), await page.evaluate('document.body.innerText'));
      assert.equal(await page.evaluate(`${q(field)}.dataset.shareAddPeople`), 'email');
      assert.equal(await page.evaluate(`${q(field)}.placeholder`), 'Email address');
      assert.equal(await page.evaluate(`${q(`${DIALOG} [data-share-add-hint]`)}?.textContent`), 'This site shares with people by email address only.');
      await page.evaluate(`(() => { window.__sent = []; const f = window.fetch; window.fetch = (input, init) => { window.__sent.push([init?.method ?? 'GET', String(input?.url ?? input)]); return f(input, init); }; })()`);
      const type = async value => {
        await page.evaluate(`(() => { const e = ${q(field)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${J(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await page.evaluate(`${q(field)}.form.requestSubmit()`);
      };
      await type('@example.com');
      assert.ok(await page.waitFor(`!!${q(`${DIALOG} [data-share-add-error]`)}`, 5000));
      assert.match(await page.evaluate(`${q(`${DIALOG} [data-share-add-error]`)}.textContent`), /^This site shares with people by email address only, not with everyone at a domain: @example\.com/);
      await sleep(300);
      assert.deepEqual(await page.evaluate(`window.__sent.filter(([method]) => method !== 'GET')`), [], 'nothing was sent to the host');
      await type('cat@example.com');
      assert.ok(await page.waitFor(`!!${q(`${DIALOG} [data-share-member="email:cat@example.com"]`)}`, 15000), await page.evaluate('document.body.innerText'));
      assert.ok((await page.evaluate(`window.__sent.filter(([method, url]) => method === 'POST' && url.includes('folder.share')).length`)) > 0, 'the email went to the host');
    } finally {
      await page.close();
    }
  });
});
