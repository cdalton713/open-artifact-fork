// End-to-end test of Copy HTML in a doc, in Chrome. It is offered only where the doc has a public address, so the case
// needs one: a small https front in this test answers for made-up public names (`*.test`, which Chrome is told to find
// on this computer), before a real Node host and before the content origin of a snapshot shared to the fake
// share service (`lib/fake-share-server.mjs`). Nothing leaves this computer.
//
// One doc everywhere: a photo, a crop of it, an SVG upload, a chart and a link, then code blocks that the page shows as a
// diagram, a formula and a table, one whose diagram has a mistake, and a formula in a line of text.
//
//  (a) On this computer nothing offers it: no row on the Export page, no button over the page.
//  (b) On the site, its owner picks it on the Export page: the clipboard gets HTML and plain text, the link kept, and
//      each of the seven pictures is an https address that answers, without a cookie, with a raster picture. Copying
//      again adds no upload. When the browser refuses the clipboard, the page says it is ready and one press copies it.
//  (c) A viewer by link gets the photo; the three that need drawing are left out, the diagram and the formulas are there
//      as their source, and the page says so. With "Viewers can
//      download and export" off, nothing offers it.
//  (d) On a snapshot shared from a real daemon, the button over the page copies all seven pictures, six of them the
//      ones the snapshot carries (`/_pictures/<key>.png`). With copies not allowed there is no button.
//
// Skipped (with the reason) with E2E_BROWSER=0, without Chrome, or before `npm run build`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots, useBrowserPool } from './lib/browser.mjs';
useBrowserPool();
import { cli } from './lib/cli.mjs';
import { DOC_LINK, freePort, makePictureDoc, startDocsDaemon, startNode } from './lib/docs-rig.mjs';
import { startFakeShareServer } from './lib/fake-share-server.mjs';
import { clickOn } from './lib/host-page.mjs';
import { until } from './lib/http.mjs';
import { selfSignedCert } from './lib/self-signed-cert.mjs';
import { leaveSettings, roleLink, setAccess, setSetting, SHARE_BUTTON } from './lib/site-share.mjs';
import { browserOff, fixtures, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';
import { findExport, listExports, pickExport } from './lib/export-panel.mjs';

const T = { timeout: 180000 };
const FLOW = 'flowchart LR\n  A[Draft] --> B[Review]';
const FORMULA = 'E = mc^2';
const IN_LINE = 'a_1 + a_2 + a_3 = 0';
const WRONG = 'flowchart LR\n  A[Draft --> B';
const CODE = [['mermaid', FLOW], ['latex', FORMULA], ['mermaid', WRONG], ['csv', 'Region,Orders\nNorth,120']].map(([language, text]) => ({ type: 'codeBlock', attrs: { language }, content: [{ type: 'text', text }] }));
CODE.push({ type: 'paragraph', content: [{ type: 'text', text: 'So ' }, { type: 'text', text: IN_LINE, marks: [{ type: 'code', attrs: { language: 'latex' } }] }] });
const HOST = path.join(repoRoot, 'packages', 'host', 'src', 'node', 'main.ts');
const EDITOR = path.join(typePath('docs'), 'scripts', 'editors', 'docs');
const SITE = 'site.example.test';
const SHARE = 'share.example.test';
/** The snapshot's content origin; the site's are `<artifact>.artifacts.test`, a domain of their own as a site needs. */
const SNAPSHOT = 'snapshot.artifacts.test';
// A site's page allows this computer's own addresses too; Chrome says so of the IPv6 one, which it does not take.
const IGNORE = [/favicon\.ico/, /'connect-src' contains an invalid source: 'http:\/\/\[::1\]/];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const shots = screenshots();

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const missing = ['dist/daemon/shell/index.html', 'dist/daemon/home/index.html', 'dist/server/support.js', 'dist/server/editors/docs/index.html'].filter(f => !fs.existsSync(path.join(repoRoot, f)));
  return missing.length ? `not built (npm run build): no ${missing.join(', ')}` : skipFor('docs');
}

/**
 * The https front: `route(host, req)` answers `{ port, path?, headers? }` to pass a request on to a server on this
 * computer (WebSockets too), or `{ dir, file }` for a file of a folder.
 */
async function startFront(route) {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.wasm': 'application/wasm' };
  const target = req => route(String(req.headers.host).replace(/:\d+$/, ''), req);
  const server = https.createServer(selfSignedCert(['*.example.test', '*.artifacts.test']), (req, res) => {
    const to = target(req);
    if (to?.dir) {
      const file = path.join(to.dir, ...to.file.split('/').map(decodeURIComponent));
      if (!file.startsWith(to.dir) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end('not found');
      res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      return fs.createReadStream(file).pipe(res);
    }
    if (!to?.port) return res.writeHead(404).end('not found');
    const upstream = http.request({ host: '127.0.0.1', port: to.port, method: req.method, path: to.path ?? req.url, headers: { ...req.headers, ...to.headers } }, answer => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  const sockets = new Set();
  server.on('secureConnection', socket => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket, head) => {
    const to = target(req);
    if (!to?.port) return socket.destroy();
    const upstream = net.connect(to.port, '127.0.0.1', () => {
      const headers = Object.entries({ ...req.headers, ...to.headers }).map(([k, v]) => `${k}: ${v}`);
      upstream.write(`${[`${req.method} ${to.path ?? req.url} HTTP/1.1`, ...headers].join('\r\n')}\r\n\r\n`);
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('close', () => upstream.destroy());
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    stop: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise(resolve => server.close(resolve));
    },
  };
}

/** What a stranger gets at `address`: no cookie, no page it comes from. */
function fetchAsStranger(address) {
  const url = new URL(address);
  return new Promise((resolve, reject) => {
    const req = https.get({ host: '127.0.0.1', port: url.port, path: url.pathname + url.search, headers: { host: url.host }, rejectUnauthorized: false, agent: false }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
  });
}

const RASTER = [['image/png', '89504e47'], ['image/jpeg', 'ffd8ff'], ['image/gif', '474946'], ['image/webp', '52494646']];

/** Checks that `address` is an absolute https one that gives a stranger a raster picture other sites may show. */
async function checkPicture(address) {
  assert.match(address, /^https:\/\//, `not an absolute https address: ${address.slice(0, 120)}`);
  const { status, headers, bytes } = await fetchAsStranger(address);
  assert.equal(status, 200, `${address} answers ${status}`);
  const type = String(headers['content-type']).split(';')[0];
  const start = RASTER.find(([mime]) => mime === type)?.[1];
  assert.ok(start, `${address} is ${type}`);
  assert.ok(bytes.toString('hex', 0, 8).startsWith(start), `${address} does not start like ${type}`);
  assert.doesNotMatch(String(headers['cross-origin-resource-policy'] ?? ''), /^same-/, `${address} may not be shown by another site`);
}

/** How large a picture is, and how much of it is dark: a drawing that lost its words has far less. */
async function inkOf(page, address) {
  const { bytes } = await fetchAsStranger(address);
  return page.evaluate(`(async () => {
    const picture = await createImageBitmap(new Blob([Uint8Array.from(atob('${bytes.toString('base64')}'), c => c.charCodeAt(0))]));
    const context = new OffscreenCanvas(picture.width, picture.height).getContext('2d');
    context.drawImage(picture, 0, 0);
    const { data } = context.getImageData(0, 0, picture.width, picture.height);
    let dark = 0;
    for (let at = 0; at < data.length; at += 4) if (data[at] + data[at + 1] + data[at + 2] < 300) dark++;
    return { width: picture.width, height: picture.height, dark };
  })()`);
}

/** Where a press lands: the middle of the element `selector` finds in whichever frame has it, in the tab's coordinates. */
async function clickInPage(page, selector, what = selector) {
  const center = `(() => { const e = ${selector}; if (!e || !e.getClientRects().length || window === window.top) return null; const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`;
  let at = null;
  await until(async () => {
    const now = (await page.evaluateAll(center)).find(Boolean) ?? null;
    const still = now && at && Math.abs(now[0] - at[0]) < 0.5 && Math.abs(now[1] - at[1]) < 0.5;
    at = now;
    return still;
  }, 15000, 150);
  assert.ok(at, `nothing to click in the page: ${what}`);
  const frame = await page.evaluate("(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return [r.left, r.top]; })()");
  await page.click(frame[0] + at[0], frame[1] + at[1]);
}

const everyFrame = async (page, expression) => (await page.evaluateAll(expression)).filter(v => v !== undefined && v !== null);
const said = async page => (await everyFrame(page, "[...document.querySelectorAll('[data-toast]')].map(e => e.innerText).join(' | ')")).filter(Boolean).join(' | ');
const DISMISS = "document.querySelector('[data-toast] button[aria-label=Dismiss]')";
/** Closes what the page said, so that what it says next is told apart. */
async function dismiss(page) {
  await clickInPage(page, DISMISS, 'Dismiss');
  // A click on a toast that was still sliding in misses it: once more, then.
  if (!(await until(async () => !(await said(page)), 2000))) await clickInPage(page, DISMISS, 'Dismiss');
  assert.ok(await until(async () => !(await said(page)), 5000), `still said: ${await said(page)}`);
}
const DRAWN = "document.querySelector('.doc-text')?.innerText.includes('Read the guide') && [...document.querySelectorAll('.doc-text img')].filter(e => e.naturalWidth).length >= 3";
const COPY_BUTTON = "document.querySelector('[data-copy-html]')";
/** Opens the Share panel's Export page; answers the formats it and the page behind it list. */
async function openExport(page) {
  await clickOn(page, SHARE_BUTTON, 'Share');
  return listExports(page);
}

async function pickCopyHtml(page) {
  assert.ok((await openExport(page)).includes('Copy HTML'), 'the Export page does not offer Copy HTML');
  await findExport(page, 'Copy HTML');
  await shots(page, 'export-page.png');
  await pickExport(page, 'Copy HTML');
}

/** Lets the pages at `origins` write the clipboard and the test read it (headless Chrome has one of its own). */
async function allowClipboard(page, origins) {
  for (const origin of origins) await page.cdp('Browser.grantPermissions', { origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
}

/** What is on the clipboard once the page says it copied: the HTML, the text, and the pictures' addresses. */
async function copied(page) {
  assert.ok(await until(async () => /HTML copied/.test(await said(page)), 30000), `the page did not say it copied: ${await said(page)}`);
  const read = await page.evaluate(`(async () => {
    window.focus();
    const [item] = await navigator.clipboard.read({ unsanitized: ['text/html'] });
    const text = async type => (item.types.includes(type) ? (await item.getType(type)).text() : null);
    const html = await text('text/html');
    const doc = new DOMParser().parseFromString(html ?? '', 'text/html');
    return { html, plain: await text('text/plain'), pictures: [...doc.querySelectorAll('img')].map(e => e.getAttribute('src')), links: [...doc.querySelectorAll('a')].map(e => e.getAttribute('href')), svg: doc.querySelectorAll('svg').length, sources: [...doc.querySelectorAll('pre')].map(e => (e.querySelectorAll('br').forEach(br => br.replaceWith('\\n')), e.textContent.replaceAll('\\u00a0', ' '))), cells: [...doc.querySelectorAll('td')].map(e => e.textContent), alts: [...doc.querySelectorAll('img')].map(e => e.alt) };
  })()`);
  assert.equal(read.svg, 0, 'an SVG is in the HTML');
  assert.ok(read.links.includes(DOC_LINK), `the link is not in the HTML: ${read.links.join(', ')}`);
  assert.match(read.html, /Sales by month/);
  assert.deepEqual(read.cells, ['North', '120'], 'the CSV block is not a table');
  assert.match(read.plain, /Read the guide/);
  assert.match(read.plain, /Pictures/);
  return { ...read, toast: await said(page) };
}

describe('Copy HTML of a doc', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    const root = tmpDir('docs-copy-html');
    ctx.root = root;
    ctx.doc = path.join(root, 'work', 'pictures');
    await makePictureDoc(ctx.doc, CODE);

    // The front, before what stands behind it (each needs its address).
    ctx.front = await startFront((host, req) => {
      const { pathname } = new URL(req.url, 'https://x');
      if (host === SHARE) {
        if (pathname.startsWith('/live/')) return { port: Number(ctx.live.port), path: ctx.live.pathname + req.url.slice('/live/'.length), headers: { host: ctx.live.host, origin: ctx.live.origin, referer: ctx.live.href } };
        return { dir: ctx.viewer, file: pathname === '/' ? '/index.html' : pathname };
      }
      if (host === SNAPSHOT) return pathname.startsWith('/_oa/e2e/editors/docs/') ? { dir: EDITOR, file: pathname.slice('/_oa/e2e/editors/docs'.length) } : ctx.content && { port: Number(new URL(ctx.content).port) };
      return { port: ctx.hostPort };
    });
    const at = name => `https://${name}:${ctx.front.port}`;
    ctx.site = at(SITE);
    ctx.share = at(SHARE);
    ctx.snapshot = at(SNAPSHOT);
    ctx.launch = () => launch({ args: ['--ignore-certificate-errors', '--host-resolver-rules=MAP *.test 127.0.0.1'] });
    ctx.browser = await ctx.launch();
  }, { timeout: 120000 });

  after(async () => {
    await ctx.browser?.close();
    await ctx.guest?.close();
    await ctx.host?.end();
    await ctx.daemon?.stop();
    await ctx.type?.run(['stop']).catch(() => {});
    await ctx.fake?.close();
    await ctx.front?.stop();
    removeTmp();
  });

  it('is not offered for a doc on this computer', T, async () => {
    const state = path.join(ctx.root, 'type-state');
    ctx.type = cli(typePath('docs'), { OPEN_ARTIFACTS_TYPE_SERVER_HOME: state, HOME: path.join(ctx.root, 'user-home'), OPEN_ARTIFACTS_USER: 'E2E' });
    fs.mkdirSync(path.join(ctx.root, 'user-home'), { recursive: true });
    // A copy: the snapshot's page reads it too, whatever happens to the shared one.
    const local = path.join(ctx.root, 'local', 'pictures');
    fs.cpSync(ctx.doc, local, { recursive: true });
    const { url } = await ctx.type.json(['open', local, '--json']);
    ctx.live = new URL(url);
    const page = await ctx.browser.load(url, { ready: DRAWN, ignore: IGNORE });
    const rows = await openExport(page);
    assert.ok(rows.some(label => label.startsWith('PDF')), rows.join(', '));
    assert.ok(!rows.includes('Copy HTML'), `offered on this computer: ${rows.join(', ')}`);
    assert.deepEqual(await everyFrame(page, `${COPY_BUTTON} || /Copy HTML/.test(document.body?.innerText ?? '') ? location.href : null`), []);
    await shots(page, 'local.png');
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  it('on a site, copies the tab with every picture at an address of its own', T, async () => {
    ctx.hostPort = await freePort();
    const env = {
      ...process.env,
      OA_DATA_DIR: path.join(ctx.root, 'site'),
      OA_PORT: String(ctx.hostPort),
      OA_BIND: '127.0.0.1',
      OA_APP_ORIGIN: ctx.site,
      OA_CONTENT_ORIGIN: `https://{id}.artifacts.test:${ctx.front.port}`,
      OA_TRUST_PROXY: '1',
      OA_SIGNING_KEYS: randomBytes(32).toString('hex'),
    };
    delete env.OA_OWNER_KEY;
    const imported = spawnSync(process.execPath, [HOST, 'import', ctx.doc], { env, encoding: 'utf8', timeout: 60000 });
    assert.equal(imported.status, 0, imported.stderr);
    ctx.id = /as (art_[0-9a-z]+)/.exec(imported.stdout)?.[1];
    ctx.host = startNode([HOST, 'serve'], env);
    const signIn = () => /(https:\/\/\S+\/auth\/sign-in#key=\S+)/.exec(ctx.host.log)?.[1];
    assert.ok(await until(signIn, 30000), `the host printed no sign-in address:\n${ctx.host.log}`);
    const entry = await ctx.browser.load(signIn(), { ready: "document.getElementById('key')?.value.length > 0", ignore: IGNORE });
    await clickOn(entry, "document.querySelector('form[action=\"/auth/owner-key\"] button[type=submit]')", 'Sign in');
    assert.ok(await entry.waitFor(`location.href === ${JSON.stringify(`${ctx.site}/`)}`, 20000), 'the owner did not get signed in');
    await entry.close();

    const page = await ctx.browser.load(`${ctx.site}/a/${ctx.id}`, { ready: DRAWN, timeout: 60000, ignore: IGNORE });
    const origin = (await everyFrame(page, "window === window.top ? null : location.origin"))[0];
    assert.match(origin, /^https:\/\/[^/]+\.artifacts\.test:\d+$/);
    await allowClipboard(page, [ctx.site, origin]);
    await pickCopyHtml(page);
    const first = await copied(page);
    await shots(page, 'site-copied.png');
    assert.equal(first.pictures.length, 7, first.pictures.join('\n'));
    assert.equal(new Set(first.pictures).size, 7);
    assert.deepEqual([first.alts.slice(4), first.sources], [['Mermaid diagram', FORMULA, IN_LINE], [WRONG]]);
    for (const address of first.pictures) {
      assert.ok(address.startsWith(`${origin}/_blob/`), address);
      await checkPicture(address);
    }
    assert.doesNotMatch(first.toast, /left out|source/);
    ctx.drawnByPage = await Promise.all(first.pictures.slice(4).map(address => inkOf(page, address)));

    // Again: the same pictures at the same addresses, no new uploads.
    await page.press('Escape');
    const uploads = () => fs.readdirSync(path.join(ctx.root, 'site'), { recursive: true }).filter(name => /_blobs[\\/][0-9a-f]{32}\./.test(name)).length;
    const before = uploads();
    assert.equal(before, 8, 'the photo, the SVG and the six drawn');
    await dismiss(page);
    await pickCopyHtml(page);
    assert.deepEqual((await copied(page)).pictures, first.pictures);
    assert.equal(uploads(), before);

    // A browser that refuses the clipboard once the pictures are made: said, and one press on Copy writes it.
    await page.press('Escape');
    await dismiss(page);
    await page.evaluateAll(`(() => {
      if (!navigator.clipboard) return;
      const write = navigator.clipboard.write.bind(navigator.clipboard);
      navigator.clipboard.write = async items => { navigator.clipboard.write = write; throw new DOMException('Not now.', 'NotAllowedError'); };
      return write([new ClipboardItem({ 'text/plain': new Blob(['nothing yet'], { type: 'text/plain' }) })]).catch(() => null).then(() => null);
    })()`);
    await pickCopyHtml(page);
    assert.ok(await until(async () => /The HTML is ready/.test(await said(page)), 30000), `the page did not say it is ready: ${await said(page)}`);
    assert.equal(await page.evaluate('navigator.clipboard.readText()'), 'nothing yet');
    await shots(page, 'site-ready.png');
    await clickInPage(page, "[...document.querySelectorAll('[data-toast] button')].find(e => e.textContent.trim() === 'Copy')", 'Copy');
    assert.deepEqual((await copied(page)).pictures, first.pictures);
    assert.deepEqual(page.problems, []);

    // For the next case: anyone with the link may view.
    await page.press('Escape');
    await clickOn(page, SHARE_BUTTON, 'Share');
    await setAccess(page, 'link');
    ctx.viewerLink = await roleLink(page, 'viewer');
    ctx.owner = page;
  });

  it('on a site, a viewer gets the pictures that have an address and is told of the rest', T, async () => {
    ctx.guest = await ctx.launch();
    const page = await ctx.guest.load(ctx.viewerLink, { ready: "document.querySelector('input[name=name]')", ignore: IGNORE });
    await clickOn(page, "document.querySelector('input[name=name]')", 'the name field');
    await page.type('Vera the viewer');
    await clickOn(page, "document.querySelector('form button[type=submit]')", 'Open it');
    assert.ok(await page.waitFor(DRAWN, 60000), 'the viewer’s page did not draw');
    const origin = (await everyFrame(page, "window === window.top ? null : location.origin"))[0];
    await allowClipboard(page, [ctx.site, origin]);
    await pickCopyHtml(page);
    const { pictures, toast, sources } = await copied(page);
    assert.equal(pictures.length, 1, pictures.join('\n'));
    await checkPicture(pictures[0]);
    assert.deepEqual(sources, [FLOW, FORMULA, WRONG]);
    assert.match(toast, /3 images or charts were left out\. Ask someone who can edit this document to copy it\. 3 diagrams or formulas were copied as their source\./);
    await shots(page, 'viewer-copied.png');

    await setSetting(ctx.owner, 'viewersCanExport', false);
    await leaveSettings(ctx.owner);
    await page.press('Escape');
    await sleep(500);
    await clickOn(page, SHARE_BUTTON, 'Share').catch(() => undefined);
    assert.ok(await page.waitFor("!document.querySelector('[data-share-step=export]')", 15000), 'still offered to a viewer who may not export');
    await page.close();
    await ctx.owner.close();
  });

  describe('on a shared snapshot', () => {
    before(async () => {
      ctx.fake = await startFakeShareServer({ autoApprove: true });
      // The share service is the fake: never the official one.
      ctx.daemon = await startDocsDaemon({ root: path.join(ctx.root, 'daemon'), work: path.dirname(ctx.doc), settings: { share: { endpoint: ctx.fake.origin } } });
      ctx.artifact = await ctx.daemon.adopt(ctx.doc);
      await ctx.daemon.command(['account', 'login']);
      await ctx.daemon.command(['share', ctx.artifact, '--yes']);
      ctx.shared = [...ctx.fake.shares.values()].find(share => share.status === 'live');
      ctx.content = (await (await fetch(`${ctx.fake.meta.share_origin}/a/${ctx.shared.id}/copy.json`)).json()).content;

      ctx.viewer = path.join(ctx.root, 'viewer');
      const { build } = await import('vite');
      const { default: tailwindcss } = await import('@tailwindcss/vite');
      await build({
        configFile: false,
        root: path.join(fixtures, 'docs-snapshot'),
        base: './',
        logLevel: 'error',
        plugins: [tailwindcss()],
        build: { outDir: ctx.viewer, emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 4000, rollupOptions: { onwarn(warning, warn) { if (warning.code !== 'MODULE_LEVEL_DIRECTIVE') warn(warning); } } },
      });
    }, { timeout: 180000 });

    const open = () => ctx.browser.load(`${ctx.share}/?page=${encodeURIComponent(`${ctx.snapshot}/_oa/e2e/editors/docs/index.html`)}`, { ready: DRAWN, timeout: 60000, ignore: IGNORE });

    it('copies the tab with the pictures the snapshot carries', T, async () => {
      const page = await open();
      await allowClipboard(page, [ctx.share, ctx.snapshot]);
      await shots(page, 'snapshot.png');
      assert.ok(await page.evaluate("!!document.querySelector('header [data-shell-snapshot-readonly]')"), 'the Shell is not in its snapshot view');
      await clickInPage(page, COPY_BUTTON, 'Copy HTML over the page');
      const { pictures, toast, sources } = await copied(page);
      await shots(page, 'snapshot-copied.png');
      assert.equal(pictures.length, 7, pictures.join('\n'));
      assert.deepEqual(sources, [WRONG]);
      // The page draws a diagram and a formula as the export's Chrome does, words and all.
      for (const [at, address] of pictures.slice(4).entries()) {
        const [ours, theirs] = [ctx.drawnByPage[at], await inkOf(page, address)];
        const said = JSON.stringify([ours, theirs]);
        assert.ok(Math.abs(ours.width - theirs.width) <= 3 && Math.abs(ours.height - theirs.height) <= 3, said);
        assert.ok(theirs.dark > 500 && Math.abs(ours.dark / theirs.dark - 1) < 0.15, said);
      }
      assert.ok(pictures[0].startsWith(`${ctx.snapshot}/_blob/`), pictures[0]);
      for (const address of pictures.slice(1)) assert.match(address, new RegExp(`^${ctx.snapshot}/_pictures/[0-9a-f]{32}\\.png$`));
      for (const address of pictures) await checkPicture(address);
      assert.doesNotMatch(toast, /left out|source/);
      assert.deepEqual(page.problems, []);
      await page.close();
    });

    it('offers nothing where the owner does not allow copies', T, async () => {
      await ctx.daemon.command(['share', ctx.artifact, '--no-copy']);
      const manifest = await (await fetch(`${ctx.content}/_share/manifest.json`)).json();
      assert.equal(manifest.allow_copy, false);
      const page = await open();
      await sleep(1000);
      assert.deepEqual(await everyFrame(page, `${COPY_BUTTON} ? location.href : null`), []);
      assert.deepEqual(page.problems, []);
      await page.close();
    });
  });
});
