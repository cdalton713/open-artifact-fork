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
// An address added before anyone proved it keeps its own row: once that person signs in with it, the owner's panel names
// them with the address under it, one row, and a role changed there changes that grant, so their access follows.
//
// Screenshots go to `OA_E2E_SHOTS` when it is set.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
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
const text = (page, selector) => page.evaluate(`${q(selector)}?.textContent ?? null`);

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

  it('added by address, that person signs in, the owner changes their role: one row, the new role, and their access follows', T, async () => {
    // Signed in by the first test (the browser keeps the session).
    let page = await ctx.browser.load(`${ctx.app}/a/${ctx.id}`, { ready: `!!${q(SHARE_BUTTON)}`, ignore: IGNORE });
    const ROW = '[data-share-member="email:pat@example.com"]';
    const FORM = `${q(FIELD)}?.form`;
    const rows = () => page.evaluate(`[...document.querySelectorAll('[data-share-pop] [data-share-member]')].filter(e => /pat/i.test(e.textContent)).length`);
    try {
      // Pat is added as a commenter with the panel's field, its role menu and Add; nobody has that address yet.
      await clickOn(page, q(SHARE_BUTTON), 'Share');
      assert.ok(await page.waitFor(`!!${q(FIELD)}`, 15000), await page.evaluate('document.body.innerText'));
      await page.evaluate(`(() => { const e = ${q(FIELD)}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, 'pat@example.com'); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await clickOn(page, `${FORM}.querySelector('button[aria-haspopup="menu"]')`, 'the role');
      assert.ok(await page.waitFor(`!!${q('[data-share-menu]')}`, 3000), 'the role menu opened');
      await clickOn(page, `[...document.querySelectorAll('[data-share-menu] [role=menuitemradio]')].find(e => e.textContent.startsWith('Commenter'))`, 'Commenter');
      assert.ok(await page.waitFor(`!${q('[data-share-menu]')}`, 3000), 'the menu closed');
      assert.equal((await page.evaluate(`${FORM}.querySelector('button[aria-haspopup="menu"]').textContent`)).trim(), 'Commenter');
      await clickOn(page, `${FORM}.querySelector('button[type=submit]')`, 'Add');
      assert.ok(await page.waitFor(`!!${q(ROW)}`, 15000), await page.evaluate('document.body.innerText'));
      assert.equal(await text(page, `${ROW} [data-share-member-sub]`), 'Invited: has not signed in yet');
      assert.equal((await page.evaluate(`${q(`${ROW} button[aria-haspopup="menu"]`)}.textContent`)).trim(), 'Commenter');

      // Pat signs in proving the address: a verified user with a session, written to the host's database.
      const pat = { id: `usr_e2e${randomBytes(6).toString('hex')}`, token: randomBytes(32).toString('base64url') };
      const now = new Date().toISOString();
      const db = new DatabaseSync(path.join(ctx.tmp, 'data', 'host.db'));
      try {
        // The host writes to it too: wait for its lock rather than fail.
        db.exec('PRAGMA busy_timeout = 10000');
        db.prepare('INSERT INTO users (id, name, email, email_verified, site_role, created_at) VALUES (?, ?, ?, 1, ?, ?)').run(pat.id, 'Pat Reviewer', 'pat@example.com', 'member', now);
        db.prepare('INSERT INTO sessions (id_hash, user_id, created_at, seen_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(createHash('sha256').update(pat.token).digest('hex'), pat.id, now, now, new Date(Date.now() + 86400_000).toISOString());
      } finally {
        db.close();
      }
      const patRole = async () => {
        const answer = await fetch(`${ctx.app}/api/open-artifacts.artifact?id=${ctx.id}`, { headers: { cookie: `oa_session=${pat.token}` } });
        return answer.ok ? (await answer.json()).role : answer.status;
      };
      assert.equal(await patRole(), 'commenter', 'Pat reaches it through the address');

      // The owner comes back to the artifact later and opens the panel: Pat by name with the address, not pending, one row.
      assert.deepEqual(page.problems, []);
      await page.close();
      page = await ctx.browser.load(`${ctx.app}/a/${ctx.id}`, { ready: `!!${q(SHARE_BUTTON)}`, ignore: IGNORE });
      await clickOn(page, q(SHARE_BUTTON), 'Share');
      assert.ok(await page.waitFor(`${q(ROW)}?.textContent.includes('Pat Reviewer')`, 15000), await page.evaluate('document.body.innerText'));
      assert.equal(await text(page, `${ROW} [data-share-member-sub]`), 'pat@example.com');
      assert.equal(await rows(), 1);

      // Set to Viewer through that row: the same grant changes.
      await clickOn(page, q(`${ROW} button[aria-haspopup="menu"]`), "Pat's role");
      assert.ok(await page.waitFor(`!!${q('[data-share-menu]')}`, 3000), 'the role menu opened');
      await clickOn(page, `[...document.querySelectorAll('[data-share-menu] [role=menuitemradio]')].find(e => e.textContent.startsWith('Viewer'))`, 'Viewer');
      assert.ok(await page.waitFor(`${q(`${ROW} button[aria-haspopup="menu"]`)}?.textContent.trim() === 'Viewer'`, 15000), await page.evaluate('document.body.innerText'));
      await sleep(300);
      assert.equal(await rows(), 1, 'one row for Pat');
      assert.ok(await until(async () => (await patRole()) === 'viewer', 10000), 'Pat is a viewer now');
      const view = await page.evaluate(`fetch('/api/open-artifacts.artifact.share?id=${ctx.id}').then(r => r.json())`);
      assert.deepEqual(view.cloud.members.filter(m => /pat/i.test(m.id)).map(m => [m.id, m.role, m.pending ?? false]), [['email:pat@example.com', 'viewer', false]]);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });
});
