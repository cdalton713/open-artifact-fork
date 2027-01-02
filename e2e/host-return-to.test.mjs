// End-to-end test that `return_to` cannot take a person off a self-hosted site: the real single-process host
// (`packages/host`) on a free port, asked over plain HTTP and then used in Chrome.
//
// Sign-in and sign-out send the browser to `return_to` afterwards, and the sign-in page offers someone who is already
// signed in a "Continue" link to it. A crafted link (`/auth/sign-in?return_to=…`) must end on the site itself. The
// values tried here are the ones a check of the value alone lets through: a path whose dot segments go when it is
// resolved (`/.//host/x`, `/..//host/x`, `/a/..//host/x`, `/%2e//host/x`), which leaves `//host/x`, an address on
// another host to a browser. The plain ones (`//host/x`, `/\host/x`, `http://host/x`) are tried with them.
//
// "Another host" is a second small server on 127.0.0.1 (the site is on `localhost`, so another origin), which counts
// what reaches it: a redirect that left would be seen there, not only in a header. Nothing leaves this computer.
//
// - Over HTTP, with no browser: the owner-key sign-in answers 303 to `/` with a session; the sign-in page a signed-in
//   person gets holds no link off the site; a redirect sign-in's start, and sign-out, answer 303 to the site itself.
// - In Chrome: a signed-in person opens the crafted sign-in link and presses Continue; a signed-out person opens it
//   and signs in with the owner key; then a form on the site's own page posts sign-out with each value. Every visit
//   ends on the site, and the other server is never asked for anything.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { byText, clickOn } from './lib/host-page.mjs';
import { requestWithHost, until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const OWNER_KEY = 'return-to-owner-key-0123456789';
const SIGNING_KEY = 'r'.repeat(48);
/** Problems every page here may have: no favicon on the host. */
const IGNORE = [/favicon\.ico/];

function noBrowser() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/home/index.html'];
  const missing = built.filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `the host's pages are not built (npm run build): no ${missing.join(', ')}` : false;
}

/** A TCP port nobody listens on now. */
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

describe('return_to on a self-hosted site', () => {
  const ctx = {};

  /** The values tried, each naming the other server. */
  const hostile = () => {
    const other = `127.0.0.1:${ctx.otherPort}`;
    return [`/.//${other}/caught`, `/..//${other}/caught`, `/a/..//${other}/caught`, `/%2e//${other}/caught`, `/%2e%2e//${other}/caught?x=1#y`, `//${other}/caught`, `/\\${other}/caught`, `http://${other}/caught`];
  };

  /** A request to the site as a browser on it would send it: {status, headers, body}. */
  const ask = (pathname, { method = 'GET', headers = {}, form } = {}) =>
    requestWithHost(`http://127.0.0.1:${ctx.port}${pathname}`, `localhost:${ctx.port}`, {
      method,
      headers: { ...(form ? { 'content-type': 'application/x-www-form-urlencoded', origin: ctx.app, 'sec-fetch-site': 'same-origin' } : {}), ...headers },
      ...(form ? { body: new URLSearchParams(form).toString() } : {}),
    });

  /** Fails unless `location` (a `Location` or an `href`) is an address on the site, as a browser resolves it. */
  const assertOnSite = (location, from) => {
    assert.equal(typeof location, 'string', `no address: ${from}`);
    assert.equal(new URL(location, ctx.app).origin, ctx.app, `${from} -> ${location}`);
    assert.ok(!location.includes(`:${ctx.otherPort}`), `${from} -> ${location}`);
  };

  before(async () => {
    const dir = tmpDir('host-return-to');
    ctx.port = await freePort();
    ctx.app = `http://localhost:${ctx.port}`;

    // The other host: counts what reaches it.
    ctx.reached = [];
    ctx.other = http.createServer((req, res) => {
      ctx.reached.push(`${req.method} ${req.url}`);
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><title>Elsewhere</title><p>Elsewhere</p>');
    });
    await new Promise(resolve => ctx.other.listen(0, '127.0.0.1', resolve));
    ctx.otherPort = ctx.other.address().port;

    const env = {
      ...process.env,
      OA_DATA_DIR: path.join(dir, 'data'),
      OA_PORT: String(ctx.port),
      OA_BIND: '127.0.0.1',
      OA_APP_ORIGIN: ctx.app,
      OA_CONTENT_ORIGIN: `http://{id}.content.localhost:${ctx.port}`,
      OA_SIGNING_KEYS: SIGNING_KEY,
      OA_OWNER_KEY: OWNER_KEY,
    };
    ctx.log = '';
    ctx.host = spawn(process.execPath, [MAIN, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.host.stdout.on('data', chunk => (ctx.log += chunk));
    ctx.host.stderr.on('data', chunk => (ctx.log += chunk));
    ctx.stopHost = () => ctx.host.exitCode === null && ctx.host.kill('SIGKILL');
    process.on('exit', ctx.stopHost);
    const up = await until(async () => ctx.host.exitCode !== null || (await ask('/auth/sign-in').then(r => r.status === 200, () => false)), 30000);
    assert.ok(up && ctx.host.exitCode === null, `the host did not start:\n${ctx.log}`);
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
    await new Promise(resolve => ctx.other.close(resolve));
    ctx.other.closeAllConnections?.();
    removeTmp();
  });

  it('over HTTP: sign-in, the sign-in page, a sign-in start and sign-out all stay on the site', T, async () => {
    for (const bad of hostile()) {
      // The owner-key sign-in: signed in, and sent to the site's own front page.
      const signIn = await ask('/auth/owner-key', { method: 'POST', form: { key: OWNER_KEY, return_to: bad } });
      assert.equal(signIn.status, 303, `${bad}: ${signIn.body}`);
      const session = (signIn.headers['set-cookie'] ?? []).map(line => line.split(';')[0]).find(pair => pair.startsWith('oa_session='));
      assert.ok(session, `no session for ${bad}`);
      assert.equal(signIn.headers.location, '/', bad);
      assertOnSite(signIn.headers.location, bad);

      // The sign-in page, signed in ("Continue" goes to return_to) and signed out (the form carries it).
      for (const cookie of [session, null]) {
        const page = await ask(`/auth/sign-in?return_to=${encodeURIComponent(bad)}`, { headers: { 'accept-language': 'en', ...(cookie ? { cookie } : {}) } });
        assert.equal(page.status, 200, bad);
        assert.ok(!page.body.includes(`:${ctx.otherPort}`), `${bad}: the page names the other host`);
        for (const [, href] of page.body.matchAll(/href="([^"]*)"/g)) assertOnSite(href, bad);
        assert.match(page.body, /name="return_to" value="\/"/, bad);
        if (cookie) assert.match(page.body, /<a class="button secondary"[^>]* href="\/">Continue<\/a>/, bad);
      }

      // A redirect sign-in's start, as a visit to the page.
      const start = await ask(`/auth/owner-key/start?return_to=${encodeURIComponent(bad)}`, { headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } });
      assert.equal(start.status, 303, bad);
      assert.equal(start.headers.location, '/auth/sign-in?return_to=%2F', bad);

      // Sign-out: the session ends, and the browser is sent to the site.
      const signOut = await ask('/auth/sign-out', { method: 'POST', headers: { cookie: session }, form: { return_to: bad } });
      assert.equal(signOut.status, 303, bad);
      assert.equal(signOut.headers.location, '/', bad);
      assertOnSite(signOut.headers.location, bad);
      const after = await ask('/api/open-artifacts.auth.me', { headers: { cookie: session } });
      assert.equal(JSON.parse(after.body).principal.kind, 'anonymous', `still signed in after sign-out: ${bad}`);
    }

    // An ordinary return_to still works, on each of them.
    const signIn = await ask('/auth/owner-key', { method: 'POST', form: { key: OWNER_KEY, return_to: '/a/art_1?tab=share#top' } });
    assert.equal(signIn.headers.location, '/a/art_1?tab=share#top');
    const signOut = await ask('/auth/sign-out', { method: 'POST', form: { return_to: '/auth/sign-in?return_to=%2Fa%2Fart_1' } });
    assert.equal(signOut.headers.location, '/auth/sign-in?return_to=%2Fa%2Fart_1');
    assert.deepEqual(ctx.reached, [], 'the other host was asked for something');
  });

  it('in Chrome: Continue, sign-in and sign-out with a crafted return_to end on the site', { ...T, skip: noBrowser() }, async () => {
    ctx.browser = await launch();
    const { browser, app } = ctx;
    const where = page => page.evaluate('location.href');
    const crafted = bad => `${app}/auth/sign-in?return_to=${encodeURIComponent(bad)}`;
    const pages = [];

    // 1. Signed out: the crafted link, the key from the fragment, Sign in. The first value signs this browser in.
    const [first, ...rest] = hostile();
    {
      const page = await browser.load(`${crafted(first)}#key=${OWNER_KEY}`, { ready: "document.getElementById('key')?.value.length > 0", ignore: IGNORE });
      pages.push(page);
      await clickOn(page, "document.querySelector('form[action=\"/auth/owner-key\"] button[type=submit]')", 'Sign in');
      assert.ok(await page.waitFor(`location.href === ${JSON.stringify(`${app}/`)} && document.readyState === 'complete'`, 20000), `signing in with ${first} ended on ${await where(page)}`);
    }

    // 2. Signed in: the crafted link shows "Continue", which goes to the site's front page.
    for (const bad of [first, ...rest]) {
      const page = await browser.load(crafted(bad), { ready: `!!(${byText('Continue')})`, ignore: IGNORE });
      pages.push(page);
      assert.equal(await page.evaluate(`(${byText('Continue')}).href`), `${app}/`, bad);
      await clickOn(page, byText('Continue'), 'Continue');
      assert.ok(await page.waitFor(`location.href === ${JSON.stringify(`${app}/`)} && document.readyState === 'complete'`, 20000), `Continue with ${bad} ended on ${await where(page)}`);
    }

    // 3. Sign-out, posted by a form on the site's own page with each value: the sign-in page, on the site.
    for (const bad of [first, ...rest]) {
      const page = await browser.load(`${app}/auth/sign-in`, { ready: "!!document.querySelector('form[action=\"/auth/owner-key\"]')", ignore: IGNORE });
      pages.push(page);
      // The site's own sign-out forms carry an address the site wrote; this one, on the same page, carries ours.
      await page.evaluate(`(() => {
        const form = document.createElement('form');
        form.method = 'post';
        form.action = '/auth/sign-out';
        const field = document.createElement('input');
        field.type = 'hidden';
        field.name = 'return_to';
        field.value = ${JSON.stringify(bad)};
        const button = document.createElement('button');
        button.type = 'submit';
        button.id = 'e2e-sign-out';
        button.textContent = 'Sign out (e2e)';
        form.append(field, button);
        document.body.append(form);
        return true;
      })()`);
      await clickOn(page, "document.getElementById('e2e-sign-out')", 'the sign-out form');
      // `/` sends a signed-out visitor to the sign-in page.
      assert.ok(
        await page.waitFor(`location.origin === ${JSON.stringify(app)} && location.pathname === '/auth/sign-in' && location.search === '?return_to=%2F' && document.readyState === 'complete'`, 20000),
        `sign-out with ${bad} ended on ${await where(page)}`,
      );
    }

    for (const page of pages) {
      const left = [...page.urls].filter(url => !url.startsWith(`${app}/`) && !/^(data|blob|about):/.test(url));
      assert.deepEqual(left, [], 'a page asked another host for something');
      assert.deepEqual(page.problems, []);
    }
    assert.deepEqual(ctx.reached, [], 'the other host was asked for something');
  });
});
