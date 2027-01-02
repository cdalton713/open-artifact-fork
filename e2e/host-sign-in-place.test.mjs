// Signing in to a self-hosted site comes back to the place the address named, in Chrome.
//
// An address can name a place inside an artifact after its `#` (a screen's preview, a sheet's page, a paragraph), and a
// browser never sends that part to the site. Whoever has to sign in first must still land there, whichever way they
// sign in. The site is the real Node host (`packages/host`) on a free port with one imported canvas, whose phone screen
// is the place; its ways in are the owner key and a plugin's button (`fixtures/host-plugins/login-page.mjs`), which
// goes through a login page on another origin, as a company's does.
//
// - A site that lets guests in: the artifact's own address with the owner key (after a wrong one too); the invitation's
//   "Sign in instead" through the login page; "Sign in" in the artifact a guest has open; "Switch account" for someone
//   it is not shared with.
// - A site that does not (`OA_GUESTS=false`), where the invitation itself asks to sign in.
// - The owner key in the printed sign-in address (`#key=…`) is not a place: it never becomes part of `return_to`.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { checkoutCanvas } from './lib/checkout-canvas.mjs';
import { freePort } from './lib/cloudflare.mjs';
import { byText, clickOn } from './lib/host-page.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const PLUGIN = path.join(repoRoot, 'e2e', 'fixtures', 'host-plugins', 'login-page.mjs');
const OWNER_KEY = 'sign-in-place-owner-key-0123456789';
const IGNORE = [/favicon\.ico/, /status of 40[13]/, /HTTP 40[13]/];
const J = JSON.stringify;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const KEY_FIELD = "document.getElementById('key')";
const NAME_FIELD = "document.querySelector('form[method=post] input[name=name]')";
/** The phone screen on its own, away from the canvas (`#play-phone`), and its preview (`#preview-phone`). */
const PLAYING = `document.querySelector('[aria-label="Back to canvas"]')`;
const PREVIEW = `document.querySelector('[data-design-part="Phone.dc.html"]')`;

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/server/editors/design/index.html', 'dist/server/support.js'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `the host's pages are not built (npm run build): no ${missing.join(', ')}` : false;
}

/** A site of its own with the canvas in it, its viewer link on: {app, id, viewer, stop}. */
async function startSite(name, extra = {}) {
  const tmp = tmpDir(name);
  const root = path.join(tmp, 'canvas');
  fs.mkdirSync(root, { recursive: true });
  checkoutCanvas(root);
  const port = await freePort();
  const app = `http://localhost:${port}`;
  const env = { ...process.env, OA_DATA_DIR: path.join(tmp, 'data'), OA_PORT: String(port), OA_BIND: '127.0.0.1', OA_APP_ORIGIN: app, OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${port}`, OA_OWNER_KEY: OWNER_KEY, OA_SIGNING_KEYS: 's'.repeat(48), OA_SIGNUP: 'open' };
  for (const key of ['OA_AUTH', 'OA_CONTENT_SAME_SITE', 'OA_GUESTS', 'OA_PLUGINS', 'OA_PLUGINS_FILE', 'OA_PUBLIC_ACCESS']) delete env[key];
  Object.assign(env, extra);
  const imported = spawnSync(process.execPath, [MAIN, 'import', root], { env, encoding: 'utf8', timeout: 60000 });
  assert.equal(imported.status, 0, `import failed: ${imported.stderr}`);
  const id = /as (art_[0-9a-z]+)/.exec(imported.stdout)?.[1];
  assert.ok(id, imported.stdout);
  let log = '';
  const host = spawn(process.execPath, [MAIN, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  host.stdout.on('data', chunk => (log += chunk));
  host.stderr.on('data', chunk => (log += chunk));
  const kill = () => host.exitCode === null && host.kill('SIGKILL');
  process.on('exit', kill);
  const stop = async () => {
    const exited = new Promise(resolve => (host.exitCode !== null ? resolve() : host.once('exit', resolve)));
    host.kill('SIGTERM');
    await Promise.race([exited, sleep(5000)]);
    kill();
    process.off('exit', kill);
  };
  const up = await until(async () => host.exitCode !== null || (await fetch(`${app}/auth/sign-in`).then(r => r.status === 200, () => false)), 30000);
  assert.ok(up && host.exitCode === null, `the host did not start:\n${log}`);
  // The owner turns the viewer link on.
  const form = (route, fields, headers = {}) => fetch(`${app}${route}`, { method: 'POST', redirect: 'manual', headers: { origin: app, ...headers }, body: fields });
  const signedIn = await form('/auth/owner-key', new URLSearchParams({ key: OWNER_KEY }));
  const cookie = signedIn.headers.getSetCookie().map(line => line.split(';')[0]).join('; ');
  const shared = await form('/api/open-artifacts.artifact.share', J({ id, access: 'link', links: { viewer: true } }), { cookie, 'content-type': 'application/json' });
  const viewer = (await shared.json()).links?.viewer?.url;
  assert.ok(viewer?.startsWith(`${app}/s/`), `no viewer link: ${shared.status}`);
  return { app, id, viewer, stop };
}

const where = page => page.evaluate('location.pathname + location.hash');

/** Fails unless `page` ends at `place` with `shown` on screen: the address, and the artifact opened there. */
async function landsAt(page, place, shown, how) {
  assert.ok(await until(async () => (await where(page).catch(() => '')).startsWith(place.split('#')[0]), 20000), `${how}: did not get to the artifact but to ${await where(page)}`);
  assert.equal(await where(page), place, how);
  assert.ok(await page.waitFor(shown, 30000), `${how}: the place did not open`);
}

async function withOwnerKey(page, key = OWNER_KEY) {
  assert.ok(await page.waitFor(KEY_FIELD, 15000), `no sign-in page but ${await where(page)}`);
  await page.evaluate(`${KEY_FIELD}.value = ${J(key)}; true`);
  await clickOn(page, "document.querySelector('form[action=\"/auth/owner-key\"] button[type=submit]')", 'Sign in');
}

describe('signing in to a site comes back to the place its address named', { skip: skip() }, () => {
  const ctx = {};
  /** A new browser, signed in to nothing, on `url`. */
  const visit = async (url, ready) => {
    const browser = await launch({ width: 1280, height: 900 });
    ctx.browsers.push(browser);
    return browser.load(url, { ready, ignore: IGNORE });
  };

  before(async () => {
    ctx.browsers = [];
    // The company's login page, on another origin: a page with a button, as a real one asks something of the person.
    ctx.login = http.createServer((req, res) => {
      const back = new URL(req.url, 'http://login').searchParams.get('back') ?? '';
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><title>Corp</title><a id="in" href="${back.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">Sign in as Cho</a>`);
    });
    await new Promise(resolve => ctx.login.listen(0, '127.0.0.1', resolve));
    const loginUrl = `http://127.0.0.1:${ctx.login.address().port}/login`;
    ctx.site = await startSite('sign-in-place', { OA_PLUGINS: J([{ use: PLUGIN, config: { loginUrl } }]) });
    ctx.members = await startSite('sign-in-place-members', { OA_GUESTS: 'false' });
  });

  // One browser at a time: each case has its own.
  afterEach(async () => {
    for (const browser of ctx.browsers.splice(0)) await browser.close();
  });

  after(async () => {
    await ctx.site?.stop();
    await ctx.members?.stop();
    await new Promise(resolve => (ctx.login ? ctx.login.close(resolve) : resolve()));
    removeTmp();
  });

  /** Through the plugin's button and the login page. */
  const withCorp = async page => {
    const button = byText('Corp SSO');
    assert.ok(await page.waitFor(button, 15000), `no Corp SSO button at ${await where(page)}`);
    await clickOn(page, button, 'Corp SSO');
    assert.ok(await page.waitFor("document.getElementById('in')", 15000), 'the login page');
    await clickOn(page, "document.getElementById('in')", 'Sign in as Cho');
  };

  it('with the owner key, from the artifact’s own address, after a wrong key too', T, async () => {
    const { app, id } = ctx.site;
    // Open to its links only, so its own address asks to sign in.
    const page = await visit(`${app}/a/${id}#play-phone`, KEY_FIELD);
    await withOwnerKey(page, 'not-the-key');
    assert.ok(await page.waitFor("document.querySelector('[role=alert]')", 15000), 'the wrong key is refused');
    await withOwnerKey(page);
    await landsAt(page, `/a/${id}#play-phone`, PLAYING, 'the owner key');
    assert.deepEqual(page.problems, []);
  });

  // Before the case below, in which Cho opens the invitation and so may open the canvas from then on.
  it('through a login page elsewhere, then with another account, when the first may not open the artifact', T, async () => {
    const { app, id } = ctx.site;
    const page = await visit(`${app}/a/${id}#play-phone`, KEY_FIELD);
    await withCorp(page);
    const switchAccount = byText('Switch account');
    assert.ok(await page.waitFor(switchAccount, 15000), `no Switch account but ${await where(page)}`);
    assert.equal(await where(page), `/a/${id}#play-phone`, 'the page that says it is not shared');
    await clickOn(page, switchAccount, 'Switch account');
    await withOwnerKey(page);
    await landsAt(page, `/a/${id}#play-phone`, PLAYING, 'Switch account');
    assert.deepEqual(page.problems, []);
  });

  it('through a login page elsewhere, from “Sign in instead” on an invitation', T, async () => {
    const { id, viewer } = ctx.site;
    const page = await visit(`${viewer}#preview-phone`, NAME_FIELD);
    await clickOn(page, byText('Have an account? Sign in instead.'), 'Sign in instead');
    await withCorp(page);
    await landsAt(page, `/a/${id}#preview-phone`, PREVIEW, 'Sign in instead');
    assert.deepEqual(page.problems, []);
  });

  it('from “Sign in” in the artifact a guest has open', T, async () => {
    const { id, viewer } = ctx.site;
    const page = await visit(`${viewer}#play-phone`, NAME_FIELD);
    await page.evaluate(`${NAME_FIELD}.value = 'Gus'; ${NAME_FIELD}.form.requestSubmit()`);
    await landsAt(page, `/a/${id}#play-phone`, PLAYING, 'joining as a guest');
    const signIn = byText('Sign in');
    assert.ok(await page.waitFor(signIn, 15000), 'no Sign in button');
    await clickOn(page, signIn, 'Sign in');
    await withOwnerKey(page);
    await landsAt(page, `/a/${id}#play-phone`, PLAYING, 'Sign in from the artifact');
    assert.deepEqual(page.problems, []);
  });

  it('from an invitation of a site without guests', T, async () => {
    const { id, viewer } = ctx.members;
    const page = await visit(`${viewer}#preview-phone`, KEY_FIELD);
    await withOwnerKey(page);
    await landsAt(page, `/a/${id}#preview-phone`, PREVIEW, 'the invitation');
    assert.deepEqual(page.problems, []);
  });

  it('the owner key in the sign-in address is not a place', T, async () => {
    const { app, id } = ctx.site;
    const page = await visit(`${app}/auth/sign-in?return_to=${encodeURIComponent(`/a/${id}`)}#key=${OWNER_KEY}`, `${KEY_FIELD}?.value.length > 0`);
    assert.equal(await page.evaluate("document.querySelector('input[name=return_to]').value"), `/a/${id}`);
    assert.ok(!(await page.evaluate('document.documentElement.outerHTML')).includes(OWNER_KEY), 'the key is in the page');
    assert.equal(await page.evaluate('location.hash'), '', 'the key leaves the address bar');
    assert.deepEqual(page.problems, []);
  });
});
