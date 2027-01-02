// The page type's `capture` action, end to end: a real daemon (in this process, from source, in a temporary home)
// creates a page, and the agent's `Artifact {action: "call", name: "capture"}` mirrors a local site into its folder in
// headless Chrome. The site has a picture, a `srcset`, a picture only a style attribute names, a lazy picture far down,
// a stylesheet with `@import`, `@font-face` (a real font) and `url()` (one in a rule nothing matches), a script that
// writes into the page, an inline SVG, an iframe, and a "picture" that is an HTML error page. Every reference of the
// copy points at a file in the folder, the copy draws from its own folder with nothing loaded from the site, the error
// page is left out, and a second capture writes over nothing the person changed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const skip = browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false;

/** A PNG of one colour, `width` × `height`. */
function png(width, height, [r, g, b]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3).map((_, i) => [r, g, b][i % 3])]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** The inline SVG, which must come over character for character. */
const SVG = '<svg id="mark" viewBox="0 0 40 40" width="40" height="40"><defs><linearGradient id="g1"><stop offset="0" stop-color="#e33"></stop><stop offset="1" stop-color="#33e"></stop></linearGradient></defs><path d="M4 36 L20 4 L36 36 Z" fill="url(#g1)"></path><text x="20" y="30" text-anchor="middle" font-size="9">Hi</text></svg>';

const SITE = {
  '/': ['text/html', `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Watch notes</title>
<link rel="stylesheet" href="/css/site.css">
<link rel="icon" href="/img/icon.png">
<link rel="preconnect" href="https://fonts.example.invalid">
</head><body>
<h1 class="brand">Watch notes</h1>
${SVG}
<img id="photo" src="/img/photo.png" alt="A photo" width="120" height="80">
<img id="responsive" src="/img/small.png" srcset="/img/small.png 1x, /img/large.png 2x" alt="Responsive" width="60" height="40">
<div id="banner" style="background-image: url('/img/inline-bg.png'); width: 100px; height: 50px"></div>
<img id="broken" src="/img/broken.png" alt="An error page" width="20" height="20">
<p><a id="away" href="/other.html">Another page of the site</a></p>
<iframe id="embed" src="/embed.html" width="200" height="60"></iframe>
<div id="written"></div>
<div style="height: 4000px"></div>
<img id="lazy" loading="lazy" src="/img/lazy.png" alt="Far down" width="80" height="60">
<script src="/js/app.js"></script>
</body></html>`],
  '/css/site.css': ['text/css', `@import url("extra.css");
@font-face { font-family: "Brand Mono"; src: url("../fonts/brand.woff2") format("woff2"); }
.brand { font-family: "Brand Mono", monospace; background: url(../img/bg.png) repeat-x; }
.never-on-this-page { background: url("../img/unused.png"); }
`],
  '/css/extra.css': ['text/css', 'body { margin: 12px; color: rgb(10, 20, 30); }\n'],
  '/js/app.js': ['text/javascript', "document.getElementById('written').textContent = 'Written by the page';\n"],
  '/embed.html': ['text/html', '<!doctype html><p>An embedded page</p>'],
  '/other.html': ['text/html', '<!doctype html><p>Another page</p>'],
  // A "picture" the server answers with its error page, as a 200.
  '/img/broken.png': ['image/png', '<!doctype html><html><body><h1>Not found</h1></body></html>'],
  '/img/photo.png': ['image/png', png(120, 80, [200, 40, 40])],
  '/img/small.png': ['image/png', png(60, 40, [40, 200, 40])],
  '/img/large.png': ['image/png', png(120, 80, [40, 40, 200])],
  '/img/inline-bg.png': ['image/png', png(10, 10, [220, 220, 0])],
  '/img/bg.png': ['image/png', png(4, 4, [0, 200, 200])],
  '/img/unused.png': ['image/png', png(4, 4, [9, 9, 9])],
  '/img/lazy.png': ['image/png', png(80, 60, [120, 0, 120])],
  '/img/icon.png': ['image/png', png(16, 16, [255, 128, 0])],
  '/fonts/brand.woff2': ['font/woff2', fs.readFileSync(path.join(repoRoot, 'packages', 'motion-core', 'fonts', 'DepartureMono-400.woff2'))],
};

/** A static server of `files` (path → [type, body]) or of a folder; it counts the requests it answers. */
function serve(files) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    seen.push(url.pathname);
    let entry = null;
    if (typeof files === 'string') {
      const file = path.join(files, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
      if (file.startsWith(files) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        const ext = path.extname(file);
        const type = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }[ext] ?? 'application/octet-stream';
        entry = [type, fs.readFileSync(file)];
      }
    } else {
      entry = files[url.pathname] ?? null;
    }
    if (!entry) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': entry[0] }).end(entry[1]);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, seen, origin: `http://127.0.0.1:${server.address().port}` })));
}

/** A TCP port nobody listens on now. */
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

/** Every reference a page loads from: `src`, `srcset`, `href` of links, `poster`, `data`, CSS `url(…)`. */
function references(html) {
  const out = [];
  for (const m of html.matchAll(/<(img|source|video|audio|track|script|link|iframe|object|embed|image|use)\b[^>]*>/gi)) {
    const tag = m[0];
    for (const a of tag.matchAll(/\s(src|href|poster|data|xlink:href)="([^"]*)"/gi)) out.push({ tag: m[1].toLowerCase(), value: a[2] });
    for (const a of tag.matchAll(/\ssrcset="([^"]*)"/gi)) for (const part of a[1].split(',')) out.push({ tag: m[1].toLowerCase(), value: part.trim().split(/\s+/)[0] });
  }
  for (const m of html.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) if (!m[1].startsWith('#') && !m[1].startsWith('data:')) out.push({ tag: 'css', value: m[1] });
  return out;
}

describe('the page type’s capture', { skip }, () => {
  const ctx = {};
  const call = async (args, raw = false) => {
    const out = await ctx.daemon.tools.call('Artifact', { action: 'call', url: ctx.url, name: 'capture', args }, ctx.caller);
    if (!raw) assert.equal(out.error, undefined, JSON.stringify(out.error));
    return out;
  };

  before(async () => {
    const tmp = tmpDir('page-capture');
    const workspace = path.join(tmp, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    for (const name of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION']) delete process.env[name];
    Object.assign(process.env, {
      OPEN_ARTIFACTS_HOME: path.join(tmp, 'home'),
      OPEN_ARTIFACTS_USER_TYPES: path.join(tmp, 'types'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmp, 'servers'),
    });
    ctx.site = await serve(SITE);
    const { startDaemon } = await import('../packages/daemon/src/daemon.ts');
    ctx.daemon = await startDaemon({ port: await freePort(), idleMs: 0, quiet: true, browse: null });
    ctx.caller = { harness: 'dsh', session: 'e2e-page-capture', workspace };
    const made = await ctx.daemon.tools.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/page', title: 'Untitled page', open: 'never' }, ctx.caller);
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    ctx.url = made.url;
    ctx.root = made.root;
  });

  after(async () => {
    await ctx.browser?.close();
    ctx.site?.server.close();
    ctx.copy?.server.close();
    await ctx.daemon?.close();
    removeTmp();
  });

  it('refuses what is not an http(s) address, and writes nothing', T, async () => {
    for (const source of ['file:///etc/hosts', 'ftp://example.com/x', 'not an address', 'http://user:secret@127.0.0.1/']) {
      const out = await call({ source }, true);
      assert.equal(out.error?.code, 'invalid_argument', `${source}: ${JSON.stringify(out)}`);
    }
    assert.equal((await call({ source: ctx.site.origin, width: 10 }, true)).error?.code, 'invalid_argument');
    assert.equal(fs.existsSync(path.join(ctx.root, 'assets')), false, 'nothing was written');
  });

  it('mirrors the page: its files under assets/, the rendered page pointed at them, screenshots; index.html when asked', T, async () => {
    const out = await call({ source: `${ctx.site.origin}/`, index: true });
    const written = Object.fromEntries(out.written.map(f => [new URL(f.url).pathname, f]));
    for (const p of ['/css/site.css', '/css/extra.css', '/fonts/brand.woff2', '/img/photo.png', '/img/large.png', '/img/inline-bg.png', '/img/bg.png', '/img/lazy.png', '/img/icon.png', '/js/app.js']) {
      assert.ok(written[p], `${p} was not written: ${JSON.stringify(out.written.map(f => f.url))}`);
      assert.ok(fs.existsSync(path.join(ctx.root, written[p].path)), written[p].path);
    }
    assert.equal(written['/css/site.css'].path, 'assets/css/site.css');
    assert.equal(written['/fonts/brand.woff2'].path, 'assets/fonts/brand.woff2');
    assert.equal(written['/img/photo.png'].path, 'assets/img/photo.png');
    assert.equal(written['/js/app.js'].path, 'assets/js/app.js');
    const left = Object.fromEntries(out.left_out.map(l => [new URL(l.url).pathname, l.reason]));
    assert.equal(left['/img/broken.png'], 'not_a_file', 'an HTML error page is never kept as a picture');
    assert.equal(left['/img/unused.png'], 'css_only');
    assert.equal(left['/embed.html'], 'embedded_page');
    assert.equal(written['/img/broken.png'], undefined);
    assert.equal(fs.readdirSync(path.join(ctx.root, 'assets', 'img')).some(n => n.startsWith('broken')), false);

    // The stylesheets point at the copies, relative to their own place; the rule nothing matches keeps its address.
    const css = fs.readFileSync(path.join(ctx.root, 'assets', 'css', 'site.css'), 'utf8');
    assert.match(css, /@import url\("extra\.css"\)/);
    assert.match(css, /url\("\.\.\/fonts\/brand\.woff2"\) format\("woff2"\)/);
    assert.match(css, /url\(\.\.\/img\/bg\.png\)/);
    assert.ok(css.includes(`url("${ctx.site.origin}/img/unused.png")`), css);

    // The page: every reference is a file in the folder (or the iframe, a page that stays at its address).
    const html = fs.readFileSync(out.source, 'utf8');
    assert.equal(fs.readFileSync(path.join(ctx.root, 'index.html'), 'utf8'), html);
    assert.ok(out.source.startsWith(path.join(ctx.root, '_agent', 'capture') + path.sep), out.source);
    const refs = references(html);
    assert.ok(refs.length >= 10, JSON.stringify(refs));
    for (const ref of refs) {
      if (ref.tag === 'iframe') {
        assert.equal(ref.value, `${ctx.site.origin}/embed.html`);
        continue;
      }
      if (ref.tag === 'img' && ref.value.endsWith('/img/broken.png')) continue; // left out, and said so
      assert.doesNotMatch(ref.value, /^[a-z]+:/i, `${ref.tag} still loads ${ref.value}`);
      assert.ok(fs.existsSync(path.join(ctx.root, ref.value.split('#')[0])), `${ref.tag} → ${ref.value} is not in the folder`);
    }
    assert.match(html, /srcset="assets\/img\/small\.png 1x, assets\/img\/large\.png 2x"/);
    assert.ok(html.includes(SVG), 'the inline SVG came over character for character');
    assert.match(html, /<div id="written">Written by the page<\/div>/, 'the page as its script rendered it');
    assert.match(html, /<script src="assets\/js\/app\.js" data-captured-type="" type="text\/plain">/);
    assert.ok(html.includes(`href="${ctx.site.origin}/other.html"`), 'a link to another page keeps the site’s address');
    assert.doesNotMatch(html, /rel="preconnect"/);
    assert.match(html, /<meta charset="utf-8">/);
    assert.equal(out.title, 'Watch notes');
    const listed = await ctx.daemon.tools.call('Artifact', { action: 'read', url: ctx.url }, ctx.caller);
    const capture = listed.actions?.find(a => a.name === 'capture');
    assert.ok(capture, `capture is not among the page's actions: ${listed.actions?.map(a => a.name)}`);
    assert.equal(capture.effect, 'write');

    // Screenshots of the original, screen by screen, and the collector's lists.
    assert.ok(out.screenshots.length >= 4, `${out.screenshots.length} screens`);
    for (const shot of out.screenshots) assert.deepEqual([...fs.readFileSync(shot).subarray(1, 4)], [0x50, 0x4e, 0x47]);
    assert.ok(Array.isArray(out.scripts?.app) && out.scripts.app.includes('assets/js/app.js'), JSON.stringify(out.scripts));
    assert.ok(out.motion && typeof out.motion.hoverRules === 'number');
    const manifest = JSON.parse(fs.readFileSync(out.manifest, 'utf8'));
    assert.ok(manifest.collected.inPage.length >= 10);
    assert.equal(manifest.screens.length, out.screenshots.length);
    assert.equal(manifest.screens[0].y, 0);
    assert.ok(manifest.screens[1].y > 0);
    ctx.first = out;
  });

  it('snapshot compare_capture pairs original capture screens with the built page', T, async () => {
    const snap = await ctx.daemon.tools.call('Artifact', { action: 'call', url: ctx.url, name: 'snapshot', args: { compare_capture: true } }, ctx.caller);
    assert.equal(snap.error, undefined, JSON.stringify(snap.error));
    assert.equal(snap.pairs.length, ctx.first.screenshots.length);
    assert.equal(snap.images.length, ctx.first.screenshots.length);
    for (let i = 0; i < snap.pairs.length; i++) {
      assert.equal(snap.pairs[i].original, ctx.first.screenshots[i]);
      assert.equal(snap.pairs[i].current, snap.images[i]);
      assert.ok(fs.existsSync(snap.pairs[i].current));
    }
    // Carry-over guardrail: the captured site.css IS loaded, and the left_out iframe/broken img are not flagged as new host leaks.
    assert.ok(!snap.problems.some(p => p.includes('captured stylesheets')), JSON.stringify(snap.problems));
  });

  it('the copy draws from its own folder, fonts and lazy picture included, with nothing loaded from the site', T, async () => {
    ctx.copy = await serve(ctx.root);
    const before = ctx.site.seen.length;
    ctx.browser = await launch({ width: 1200, height: 800 });
    const page = await ctx.browser.load(`${ctx.copy.origin}/index.html`, { ready: "document.readyState === 'complete'", ignore: [/embed\.html/, /broken\.png/, /favicon/] });
    try {
      const state = await page.evaluate(`(async () => {
        document.getElementById('lazy').scrollIntoView();
        await new Promise((r) => setTimeout(r, 800));
        await document.fonts.ready;
        const images = [...document.querySelectorAll('img')].filter((i) => i.id !== 'broken');
        return {
          images: images.map((i) => [i.id, i.complete && i.naturalWidth > 0, i.currentSrc.replace(location.origin, '')]),
          font: [...document.fonts].find((f) => f.family.includes('Brand Mono'))?.status,
          family: getComputedStyle(document.querySelector('.brand')).fontFamily,
          color: getComputedStyle(document.body).color,
          banner: getComputedStyle(document.getElementById('banner')).backgroundImage.replace(location.origin, ''),
        };
      })()`);
      for (const [id, ok, src] of state.images) assert.ok(ok, `${id} did not load (${src})`);
      assert.equal(state.font, 'loaded', 'the font loaded from the folder');
      assert.equal(state.color, 'rgb(10, 20, 30)', 'the @import’ed stylesheet applies');
      assert.match(state.banner, /\/assets\/img\/inline-bg\.png/);
    } finally {
      await page.close();
    }
    // The iframe still loads the site's embedded page (it stays at its address), and the error page left out keeps its
    // address; nothing else came from the site.
    const fromSite = ctx.site.seen.slice(before).filter(p => p !== '/embed.html' && p !== '/img/broken.png');
    assert.deepEqual(fromSite, []);
  });

  it('a second capture keeps index.html and what the person changed, and writes the same files again', T, async () => {
    const index = path.join(ctx.root, 'index.html');
    fs.writeFileSync(index, '<!doctype html><title>Mine</title><p>my page</p>');
    const photo = path.join(ctx.root, 'assets', 'img', 'photo.png');
    const mine = png(2, 2, [1, 2, 3]);
    fs.writeFileSync(photo, mine);
    const out = await call({ source: `${ctx.site.origin}/` });
    assert.equal(out.index, undefined);
    assert.equal(fs.readFileSync(index, 'utf8'), '<!doctype html><title>Mine</title><p>my page</p>', 'index.html is not written unless asked');
    assert.ok(fs.readFileSync(photo).equals(mine), 'the person’s file is kept');
    const written = Object.fromEntries(out.written.map(f => [new URL(f.url).pathname, f.path]));
    assert.match(written['/img/photo.png'], /^assets\/img\/photo-[0-9a-f]{8}\.png$/);
    assert.equal(written['/css/site.css'], 'assets/css/site.css', 'its own earlier copy, unchanged, is written again');
    assert.equal(written['/img/large.png'], 'assets/img/large.png');
    assert.ok(fs.readFileSync(out.source, 'utf8').includes(`src="${written['/img/photo.png']}"`));
  });

  it('captures saved HTML via html_file + screens_dir handoff and supports snapshot compare_capture', T, async () => {
    const savedDir = path.join(ctx.caller.workspace, 'saved-handoff');
    const filesDir = path.join(savedDir, 'page_files');
    const screensDir = path.join(savedDir, 'orig-screens');
    fs.mkdirSync(filesDir, { recursive: true });
    fs.mkdirSync(screensDir, { recursive: true });
    fs.writeFileSync(path.join(filesDir, 'local.png'), png(12, 12, [10, 120, 220]));
    fs.writeFileSync(path.join(screensDir, '01.png'), png(800, 600, [240, 240, 240]));
    fs.writeFileSync(path.join(screensDir, '02.png'), png(800, 600, [220, 220, 220]));
    fs.writeFileSync(path.join(screensDir, 'screens.json'), JSON.stringify({ width: 800, height: 600, offsets: [0, 600] }));
    const htmlFile = path.join(savedDir, 'saved.html');
    fs.writeFileSync(
      htmlFile,
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Saved handoff</title><link rel="stylesheet" href="${ctx.site.origin}/css/extra.css"></head><body><style>:root{--accent:blue}</style><img src="./page_files/local.png" alt="Local"><img src="${ctx.site.origin}/img/photo.png" alt="Remote"><div style="height:1200px"></div></body></html>`,
    );
    const before = ctx.site.seen.length;
    const out = await call({ source: `${ctx.site.origin}/blocked-to-headless`, html_file: htmlFile, screens_dir: screensDir, index: true });
    assert.equal(out.title, 'Saved handoff');
    assert.ok(out.written.some(f => f.path.startsWith('assets/img/local')), JSON.stringify(out.written));
    assert.ok(out.written.some(f => f.path.startsWith('assets/css/extra')), JSON.stringify(out.written));
    assert.equal(out.screenshots.length, 2);
    assert.ok(out.notes.some(n => n.includes('<body> contains 1 inline <style>')), JSON.stringify(out.notes));
    // Headless Chrome never fetched /blocked-to-headless; only Node fetched the referenced assets.
    assert.ok(!ctx.site.seen.slice(before).includes('/blocked-to-headless'), JSON.stringify(ctx.site.seen.slice(before)));
    // And snapshot compare_capture immediately pairs those handoff screenshots with the built page!
    const snap = await ctx.daemon.tools.call('Artifact', { action: 'call', url: ctx.url, name: 'snapshot', args: { compare_capture: true } }, ctx.caller);
    assert.equal(snap.error, undefined, JSON.stringify(snap.error));
    assert.equal(snap.width, 800);
    assert.equal(snap.height, 600);
    assert.equal(snap.pairs.length, 2);
    assert.equal(snap.pairs[0].y, 0);
    assert.equal(snap.pairs[1].y, 600);
    assert.equal(snap.pairs[0].original, out.screenshots[0]);
    assert.equal(snap.pairs[1].original, out.screenshots[1]);
  });
});
