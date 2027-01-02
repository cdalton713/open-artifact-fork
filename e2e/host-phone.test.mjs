// A phone and a site: getting one screen of a design canvas onto a phone, in Chrome.
//
// The site is the real Node host (`packages/host`) on a free port, reached by a made-up private name
// (`http://oa.lan:<port>`, content at `http://<id>.oa-content.lan:<port>`, which Chrome maps to this computer), as a
// phone would reach it: at `localhost` a phone could not open anything, and the panel offers no QR code. It has one
// imported canvas with a 390 × 844 screen that links to a second artboard, its viewer and commenter links on.
//
// The site's own Share panel: with the screen shown on its own and Can view picked, the QR code opens the viewer
// invitation at the screen's preview, as Copy preview link does; with Can comment, the commenter invitation at the
// screen as it plays; under it, "Scan with a phone" with no word of this network. #212.
//
// On the phone's home screen: the invitation at a preview, on its name form and joined, has what a phone needs to open it
// as an app of its own (a manifest whose start is the invitation at the screen shown, read by Chrome under the pages'
// own policy); the canvas opened without a preview, and its name form, have none of it. What an iPhone then draws is not
// tested here: it takes a phone or its simulator. #212.
//
// Screenshots go to `OA_E2E_SHOTS` when it is set.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { checkoutCanvas } from './lib/checkout-canvas.mjs';
import { clickOn } from './lib/host-page.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 180000 };
const MAIN = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const IGNORE = [/favicon\.ico/];
const SHARE_BUTTON = `document.querySelector('header button[aria-label="Share"]')`;
const shots = screenshots();
const J = JSON.stringify;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const built = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/server/editors/design/index.html', 'dist/server/support.js'];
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

describe('one screen of a canvas on a phone, from a site', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    const tmp = tmpDir('host-phone');
    const root = path.join(tmp, 'canvas');
    fs.mkdirSync(root, { recursive: true });
    checkoutCanvas(root);
    const port = await freePort();
    ctx.app = `http://oa.lan:${port}`;
    const env = { ...process.env, OA_DATA_DIR: path.join(tmp, 'data'), OA_PORT: String(port), OA_BIND: '127.0.0.1', OA_APP_ORIGIN: ctx.app, OA_CONTENT_ORIGIN: `http://{id}.oa-content.lan:${port}` };
    for (const name of ['OA_OWNER_KEY', 'OA_SIGNING_KEYS', 'OA_CONTENT_SAME_SITE', 'OA_GUESTS', 'OA_PUBLIC_ACCESS']) delete env[name];
    const imported = spawnSync(process.execPath, [MAIN, 'import', root], { env, encoding: 'utf8', timeout: 60000 });
    assert.equal(imported.status, 0, `import failed: ${imported.stderr}`);
    ctx.id = /as (art_[0-9a-z]+)/.exec(imported.stdout)?.[1];
    assert.ok(ctx.id, imported.stdout);
    let log = '';
    ctx.host = spawn(process.execPath, [MAIN, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.host.stdout.on('data', chunk => (log += chunk));
    ctx.host.stderr.on('data', chunk => (log += chunk));
    ctx.stopHost = () => ctx.host.exitCode === null && ctx.host.kill('SIGKILL');
    process.on('exit', ctx.stopHost);
    const signIn = () => /(http:\/\/\S+\/auth\/sign-in#key=\S+)/.exec(log)?.[1];
    await until(signIn, 30000);
    assert.ok(signIn(), `the host printed no sign-in address:\n${log}`);
    ctx.browser = await launch({ width: 1280, height: 900, args: ['--host-resolver-rules=MAP *.lan 127.0.0.1'] });
    // The owner signs in and turns the links on.
    const home = await ctx.browser.load(signIn(), { ready: "document.getElementById('key')?.value.length > 0", ignore: IGNORE });
    await clickOn(home, "document.querySelector('form[action=\"/auth/owner-key\"] button[type=submit]')", 'Sign in');
    assert.ok(await home.waitFor(`location.href === ${J(`${ctx.app}/`)}`, 20000), 'did not land on the home page');
    const shared = await home.evaluate(`fetch('/api/open-artifacts.artifact.share', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${J(J({ id: ctx.id, access: 'link', links: { viewer: true, commenter: true } }))} }).then(r => r.json())`);
    ctx.links = { viewer: shared.links?.viewer?.url, commenter: shared.links?.commenter?.url };
    assert.ok(ctx.links.viewer?.startsWith(`${ctx.app}/s/`) && ctx.links.commenter?.startsWith(`${ctx.app}/s/`), J(shared));
    await home.close();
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
    removeTmp();
  });

  it('the site’s own Share panel has a QR code: a viewer’s opens the preview of the screen shown, a commenter’s the screen', T, async () => {
    const page = await ctx.browser.load(`${ctx.app}/a/${ctx.id}#play-phone`, { ready: SHARE_BUTTON, ignore: IGNORE });
    try {
      assert.ok(await page.waitFor(`document.querySelector('[data-play-control="back"]')`, 20000), 'the address plays the screen');
      await clickOn(page, SHARE_BUTTON, 'Share');
      const items = `[...document.querySelectorAll('[data-share-menu] [data-share-item]')].map(e => e.dataset.shareItem)`;
      const more = `document.querySelector('[data-share-copy-more]')`;
      const pick = async key => {
        await clickOn(page, `document.querySelector('[data-share-menu] [data-share-item=${key}]')`, key);
        // Asked of the Shell alone: `waitFor` takes any frame's answer, and the editor's frame never has the menu.
        assert.ok(await until(() => page.evaluate(`!document.querySelector('[data-share-menu]')`)), `the menu stays after ${key}`);
      };
      const code = role => `document.querySelector('[data-share-qr=${role}] svg')?.dataset.shareQrCode`;
      assert.ok(await page.waitFor(`document.querySelector('[data-share-role]')?.dataset.shareRole === 'viewer'`, 15000), 'the role picker starts at Can view');
      await clickOn(page, more, 'More');
      assert.ok(await page.waitFor(`${items}.includes('preview') && ${items}.includes('qr')`), `a preview link and a QR code: ${await page.evaluate(items)}`);
      await pick('qr');
      assert.ok(await page.waitFor(`${code('viewer')} === ${J(`${ctx.links.viewer}#preview-phone`)}`), `the QR code opens the preview: ${await page.evaluate(code('viewer'))}`);
      const words = await page.evaluate(`document.querySelector('[data-share-qr=viewer]').textContent`);
      assert.match(words, /Scan with a phone to open it there\./);
      assert.doesNotMatch(words, /network/);
      if (shots.dir) {
        await page.evaluate(`document.querySelector('[data-share-qr=viewer]').scrollIntoView({ block: 'end' })`);
        await sleep(300);
        await shots(page, 'site-panel-qr.png');
      }
      await clickOn(page, `document.querySelector('[data-share-role]')`, 'the role picker');
      await pick('commenter');
      assert.ok(await page.waitFor(`${code('commenter')} === ${J(`${ctx.links.commenter}#play-phone`)}`), `a commenter's opens the screen as it plays: ${await page.evaluate(code('commenter'))}`);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('a preview kept on a phone’s home screen opens as an app of its own, at its invitation; other pages have nothing for it', T, async () => {
    // A guest's browser: the owner's session is not in it.
    const guest = await launch({ width: 390, height: 844, args: ['--host-resolver-rules=MAP *.lan 127.0.0.1'] });
    try {
      /** What the page tells a phone: its manifest as Chrome fetched it (the pages' policy applies), and its tags. */
      const told = async page => {
        const { data, errors } = await page.cdp('Page.getAppManifest');
        const tags = await page.evaluate(`({
          viewport: document.querySelector('meta[name=viewport]').content,
          capable: document.querySelector('meta[name=apple-mobile-web-app-capable]')?.content ?? null,
          bar: document.querySelector('meta[name=apple-mobile-web-app-status-bar-style]')?.content ?? null,
        })`);
        return { manifest: data ? JSON.parse(data) : null, errors, ...tags };
      };
      const startsAt = async (page, start, when) => {
        assert.ok(await until(async () => (await told(page)).manifest?.start_url === start, 15000), `${when}: ${J(await told(page))}`);
        const now = await told(page);
        assert.deepEqual(now.errors, [], when);
        assert.deepEqual([now.manifest.display, now.manifest.scope], ['standalone', `${ctx.app}/`], when);
        assert.match(now.viewport, /viewport-fit=cover/, when);
        assert.deepEqual([now.capable, now.bar], ['yes', 'black-translucent'], when);
      };
      const noPhonePreview = async (page, when, { expectAppManifest = false } = {}) => {
        const now = await told(page);
        assert.deepEqual([now.capable, now.bar], [null, null], when);
        assert.doesNotMatch(now.viewport, /viewport-fit/, when);
        if (expectAppManifest) {
          assert.deepEqual(now.errors, [], when);
          assert.equal(now.manifest?.start_url, '/', when);
          assert.equal(now.manifest?.display, 'standalone', when);
        } else {
          assert.equal(now.manifest, null, when);
        }
        assert.deepEqual(page.problems, [], when);
        await page.close();
      };
      const nameForm = "document.querySelector('input[name=name]')";
      // The name form without a preview, then with one.
      await noPhonePreview(await guest.load(ctx.links.viewer, { ready: nameForm, ignore: IGNORE }), 'the name form of the canvas');
      const page = await guest.load(`${ctx.links.viewer}#preview-phone`, { ready: nameForm, ignore: IGNORE });
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
      await startsAt(page, `${ctx.links.viewer}#preview-phone`, 'the name form of the preview');
      assert.equal((await told(page)).manifest.name, 'Smoke canvas');
      // Joined: the preview says the same, though its own address is the artifact's.
      await page.evaluate(`${nameForm}.value = 'Phone'; ${nameForm}.form.requestSubmit()`);
      const part = file => `document.querySelector('[data-design-part="${file}"]')`;
      assert.ok(await page.waitFor(part('Phone.dc.html'), 30000), 'the preview');
      assert.equal(await page.evaluate('location.pathname + location.hash'), `/a/${ctx.id}#preview-phone`);
      await startsAt(page, `${ctx.links.viewer}#preview-phone`, 'the preview');
      // The canvas itself: gets the site-wide app manifest, never the phone-preview tags or invitation start_url.
      await noPhonePreview(await guest.load(`${ctx.app}/a/${ctx.id}`, { ready: "document.querySelector('[data-board]')", ignore: IGNORE }), 'the canvas', { expectAppManifest: true });
      assert.deepEqual(page.problems, []);
    } finally {
      await guest.close();
    }
  });
});
