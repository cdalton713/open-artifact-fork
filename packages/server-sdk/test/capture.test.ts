/**
 * The page type's `capture` (capture.ts, frame/capture-action.ts): the collector is from-a-page.md's to the character;
 * what a downloaded file is, its name and its stylesheet's references; the action's arguments and where it is refused
 * (a hosted site's core, an artifact that is not a page). With Chrome on this computer, real captures of a local site:
 * the limits per file, in all and in time, an HTML or JSON answer where a picture was named, an HTTP error, a file of
 * the person's that is kept, and a page that is no page or answers 404.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { deflateSync, crc32 } from 'node:zlib';
import { OpenArtifactsError } from '@openartifactsai/protocol';
import { captureSavedPage, captureWebPage, classify, classifyCapturedScripts, cssReferences, fileNameFor, isPrivateAddress, privateHost, rewriteCss } from '../src/capture.ts';
import { COLLECTOR } from '../src/capture-scripts.ts';
import { captureAction, localPageActions } from '../src/frame/capture-action.ts';
import { FrameCore, frameActions } from '../src/frame/index.ts';
import { localFrameActions } from '../src/frame/snapshot-action.ts';
import type { ArtifactRef } from '../src/serve.ts';
import { findChrome, startSharedChrome, type SharedChrome } from '../src/snapshot.ts';
import { screenOffsetsFor } from '../src/snapshot-look.ts';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const CHROME = findChrome();
const WITH_CHROME = { skip: CHROME ? false : 'no Chrome, Chromium or Edge on this computer', timeout: 90_000 };

function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  // Noise, so the picture does not compress below the limits the cases set.
  const raw = Buffer.alloc((width * 3 + 1) * height).map((_, i) => (i * 2654435761) >>> 24);
  for (let y = 0; y < height; y++) raw[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

describe('capture: the collector, what a file is, its name, its stylesheet', () => {
  it('runs from-a-page.md’s collector, character for character', () => {
    const doc = readFileSync(join(REPO, 'artifact-types', 'page', 'reference', 'from-a-page.md'), 'utf8');
    const block = doc.match(/```js\n([\s\S]*?)\n```/);
    assert.ok(block, 'from-a-page.md has its collector');
    assert.equal(COLLECTOR, block[1]);
  });

  it('tells a file by its first bytes before its Content-Type: an HTML error page is never a picture', () => {
    assert.equal(classify(png(2, 2), 'application/octet-stream'), 'image');
    assert.equal(classify(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), ''), 'image');
    assert.equal(classify(Buffer.from('GIF89a......'), 'image/gif'), 'image');
    assert.equal(classify(Buffer.from('RIFF\0\0\0\0WEBPVP8 '), 'image/webp'), 'image');
    assert.equal(classify(Buffer.from('\0\0\0\x1cftypavif\0\0'), ''), 'image');
    assert.equal(classify(Buffer.from('\0\0\0\x1cftypisom\0\0'), 'video/mp4'), 'media');
    assert.equal(classify(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'text/xml'), 'image');
    assert.equal(classify(Buffer.from('wOF2\0\x01\0\0'), 'application/octet-stream'), 'font');
    assert.equal(classify(Buffer.from('\uFEFF  <!DOCTYPE html><html><body>Not found</body></html>'), 'image/png'), 'html');
    assert.equal(classify(Buffer.from('<html><head><title>Sign in</title>'), ''), 'html');
    assert.equal(classify(Buffer.from('{"error":"not found"}'), 'application/json; charset=utf-8'), 'json');
    assert.equal(classify(Buffer.from('body{color:red}'), 'text/css; charset=utf-8'), 'stylesheet');
    assert.equal(classify(Buffer.from('console.log(1)'), 'application/javascript'), 'script');
    assert.equal(classify(Buffer.from('WEBVTT\n\n00:00.000 --> 00:01.000\nHi'), 'text/plain'), 'track');
    assert.equal(classify(Buffer.from('Not found'), 'text/plain'), 'other');
  });

  it('names a file after its address, in its kind’s extension, with nothing a folder cannot hold', () => {
    assert.equal(fileNameFor('https://x.test/img/photo.jpg?v=3', 'image', 'image/jpeg'), 'photo.jpg');
    assert.equal(fileNameFor('https://x.test/_next/image?url=%2Fimages%2Fhero.png&w=3840&q=75', 'image', 'image/webp'), 'hero.png');
    assert.equal(fileNameFor('https://x.test/media/abc123', 'image', 'image/jpeg'), 'abc123.jpg');
    assert.equal(fileNameFor('https://x.test/media/abc123', 'image', '', png(1, 1)), 'abc123.png');
    assert.equal(fileNameFor('https://x.test/fonts/My%20Font%20(Bold).woff2', 'font', 'font/woff2'), 'My-Font-Bold.woff2');
    assert.equal(fileNameFor('https://x.test/', 'stylesheet', 'text/css'), 'style.css');
    assert.equal(fileNameFor('https://x.test/css?family=Inter', 'stylesheet', 'text/css'), 'css.css');
    assert.equal(fileNameFor('https://x.test/a/.hidden.png', 'image', 'image/png'), 'hidden.png');
    assert.equal(fileNameFor('https://x.test/con.png', 'image', 'image/png'), 'f-con.png');
    assert.equal(fileNameFor('https://x.test/js/app.mjs', 'script', 'text/javascript'), 'app.mjs');
    assert.equal(fileNameFor(`https://x.test/${'a'.repeat(300)}.png`, 'image', 'image/png').length, 84);
  });

  it('finds a stylesheet’s references, each with what it names, and points them elsewhere', () => {
    const css = `@import "base.css";
@import url(theme.css) screen;
@font-face { font-family: Brand; src: url('../fonts/brand.woff2') format('woff2'), url(data:font/woff2;base64,AAAA); }
.hero { background: url("../img/hero.png#x") no-repeat, url(  ../img/dots.svg  ); }
.noise { --n: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='noise'%3E%3C/filter%3E%3Crect filter='url(%23noise)'/%3E%3C/svg%3E"); }
.mask { mask: url(#clip); filter: url(%23grain); }`;
    const refs = cssReferences(css).map((r) => [r.value.trim(), r.expect]);
    assert.deepEqual(refs, [
      ['base.css', 'stylesheet'],
      ['theme.css', 'stylesheet'],
      ['../fonts/brand.woff2', 'font'],
      ['../img/hero.png#x', 'image'],
      ['../img/dots.svg', 'image'],
    ]);
    const out = rewriteCss(css, 'https://x.test/css/site.css', (absolute) => (absolute.includes('dots') ? null : absolute.replace('https://x.test/', '/LOCAL/')));
    assert.match(out, /@import "\/LOCAL\/css\/base\.css";/);
    assert.match(out, /@import url\(\/LOCAL\/css\/theme\.css\) screen;/);
    assert.match(out, /src: url\('\/LOCAL\/fonts\/brand\.woff2'\) format\('woff2'\), url\(data:font\/woff2;base64,AAAA\)/);
    assert.match(out, /url\("\/LOCAL\/img\/hero\.png#x"\)/);
    assert.match(out, /url\( {2}\.\.\/img\/dots\.svg {2}\)/, 'a reference given null keeps its text');
    assert.ok(out.includes("filter='url(%23noise)'"), 'nested url(%23...) inside a data:image/svg+xml URI stays untouched');
    assert.match(out, /url\(#clip\)/);
    assert.match(out, /url\(%23grain\)/);
  });

  it('separates first-party app scripts from third-party and tracking scripts', () => {
    const out = classifyCapturedScripts(
      [
        { path: 'assets/js/app.js', url: 'https://openai.com/_next/static/chunks/app.js', kind: 'script' },
        { path: 'assets/js/widget.js', url: 'https://cdn.openai.com/widgets/stage.js', kind: 'script' },
        { path: 'assets/js/gtag.js', url: 'https://openai.com/gtag/js?id=G-123', kind: 'script' },
        { path: 'assets/js/clarity.js', url: 'https://www.clarity.ms/tag/abc', kind: 'script' },
        { path: 'assets/css/site.css', url: 'https://openai.com/site.css', kind: 'stylesheet' },
      ],
      'https://openai.com/index/how-we-built-intelligent-ui/',
    );
    assert.deepEqual(out, {
      app: ['assets/js/app.js', 'assets/js/widget.js'],
      third_party: ['assets/js/gtag.js', 'assets/js/clarity.js'],
    });
  });
});

describe('capture: files on this computer or its network', () => {
  it('knows loopback, private, link-local and shared addresses, v4 and v6', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:192.168.0.1']) {
      assert.equal(isPrivateAddress(ip), true, ip);
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:1.1.1.1']) assert.equal(isPrivateAddress(ip), false, ip);
    assert.equal(await privateHost('localhost'), true);
    assert.equal(await privateHost('art.frame.localhost'), true);
    assert.equal(await privateHost('[::1]'), true);
    assert.equal(await privateHost('93.184.215.14'), false);
  });
});

describe('capture: the action', () => {
  const artifact = (site: unknown): ArtifactRef => ({ id: 'art_capture01', root: '/nonexistent', title: 'Page', site: site as ArtifactRef['site'] });
  const refused = async (args: Record<string, unknown>, site: unknown, code: string) => {
    await assert.rejects(async () => captureAction.run(artifact(site), args), (error: { code?: string; message?: string }) => {
      assert.equal(error.code, code, error.message);
      return true;
    });
  };

  it('takes an http(s) address and nothing else, refusing a sign-in in it', async () => {
    await refused({}, null, 'invalid_argument');
    await refused({ source: '' }, null, 'invalid_argument');
    await refused({ source: 'not an address' }, null, 'invalid_argument');
    await refused({ source: 'file:///etc/hosts' }, null, 'invalid_argument');
    await refused({ source: 'javascript:alert(1)' }, null, 'invalid_argument');
    await refused({ source: 'https://me:secret@example.com/' }, null, 'invalid_argument');
    await refused({ source: 'https://example.com/', width: 100 }, null, 'invalid_argument');
    await refused({ source: 'https://example.com/', width: 1440.5 }, null, 'invalid_argument');
    await refused({ source: 'https://example.com/', index: 'yes' }, null, 'invalid_argument');
    await refused({ source: 'https://example.com/', at: 3 }, null, 'invalid_argument');
    await refused({ source: 'https://example.com/', collected_file: '/tmp/c.json' }, null, 'invalid_argument');
    await refused({ source: 'https://example.com/', screens_dir: '/tmp/screens' }, null, 'invalid_argument');
    await refused({ source: 'https://example.com/', html_file: '/nonexistent/missing.html' }, null, 'invalid_argument');
  });

  it('is for a page artifact open here', async () => {
    await refused({ source: 'https://example.com/' }, {}, 'not_found');
    const original = Object.create(FrameCore.prototype, { declaration: { value: { key: 'cards', capabilities: {}, monitoring: {} } } });
    await refused({ source: 'https://example.com/' }, original, 'unsupported');
  });

  it('is local only: a hosted site’s core answers unsupported, and lists it nowhere; frame-host lists it for a page type', async () => {
    assert.equal(frameActions.capture!.hidden, true);
    assert.throws(() => frameActions.capture!.run(artifact(null), { source: 'https://example.com/' }), (error: { code?: string; message: string }) => {
      assert.equal(error.code, 'unsupported');
      assert.match(error.message, /a site never fetches a page for an agent/);
      return true;
    });
    // An original (not page) type keeps the core's refusal; a page type gets the real one.
    assert.equal(localFrameActions.capture, frameActions.capture);
    assert.equal(localPageActions.capture, captureAction);
    assert.equal(captureAction.hidden, undefined);
    assert.equal(captureAction.effect, 'write');
    assert.deepEqual(Object.keys((captureAction.schema as { properties: object }).properties).sort(), ['collected_file', 'html_file', 'index', 'screens_dir', 'source', 'width']);
    for (const name of Object.keys(localFrameActions)) if (!['capture', 'article', 'export'].includes(name)) assert.equal(localPageActions[name], localFrameActions[name], name);
  });
});

describe('capture: a local site in headless Chrome', () => {
  let server: Server;
  let sharedChrome: SharedChrome | null = null;
  let origin = '';
  const seen: { path: string; browser: boolean; cookie?: string; authorization?: string }[] = [];
  const big = png(80, 80);
  const files: Record<string, [string, Buffer | string, number?]> = {
    '/': ['text/html', `<!doctype html><title>Limits</title>
<img src="/a.png"><img src="/b.png"><img src="/big.png"><img src="/missing.png"><img src="/error.png"><img src="/json.png">
<img src="/slow.png"><link rel="stylesheet" href="/sheet.css">`],
    '/a.png': ['image/png', png(4, 4)],
    '/b.png': ['image/png', png(5, 5)],
    '/big.png': ['image/png', big],
    '/error.png': ['image/png', '<!doctype html><title>Error</title><h1>Something went wrong</h1>'],
    '/json.png': ['application/json', '{"error":"gone"}'],
    '/slow.png': ['image/png', png(3, 3), 4000],
    // A stylesheet the server sends as an HTML page.
    '/sheet.css': ['text/html', '<!doctype html><p>Sign in to continue</p>'],
    '/picture.png': ['image/png', png(6, 6)],
    '/gone': ['text/html', '<!doctype html><p>Not here</p>', -404],
  };

  before(async () => {
    server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://x').pathname;
      // Chrome's own requests say what they are for (Sec-Fetch-Dest); the capture's downloads, from Node, do not.
      seen.push({ path, browser: !!req.headers['sec-fetch-dest'], ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}), ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}) });
      const entry = files[path];
      if (!entry) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      const [type, body, wait = 0] = entry;
      const send = (): void => void res.writeHead(wait < 0 ? -wait : 200, { 'content-type': type, 'set-cookie': 'session=abc; Path=/' }).end(body);
      if (wait > 0) setTimeout(send, wait);
      else send();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    if (CHROME) sharedChrome = await startSharedChrome(CHROME);
  });

  after(async () => {
    await sharedChrome?.close();
    server.closeAllConnections();
    server.close();
  });

  it('spaces screen offsets evenly from top to bottom when a page exceeds maxScreens', () => {
    assert.deepEqual(screenOffsetsFor(2400, 900, 12), [0, 900, 1800]);
    assert.deepEqual(screenOffsetsFor(900, 900, 12), [0]);
    assert.deepEqual(screenOffsetsFor(14088, 900, 12), [0, 1199, 2398, 3597, 4796, 5995, 7193, 8392, 9591, 10790, 11989, 13188]);
    assert.deepEqual(screenOffsetsFor(900, 300, 2), [0, 600]);
    assert.deepEqual(screenOffsetsFor(900, 300, 1), [0]);
  });

  it('keeps each file within its limits, never an HTML or JSON answer, and says why for each one left out', WITH_CHROME, async () => {
    const mine = png(9, 9);
    const out = await captureWebPage(CHROME!, {
      source: `${origin}/`,
      width: 800,
      height: 600,
      existing: (path) => (path === 'assets/img/a.png' ? mine : 'free'),
      limits: { fileBytes: big.length - 1, totalBytes: files['/a.png']![1].length + files['/b.png']![1].length + 1, fetchMs: 1500 },
    });
    const left = Object.fromEntries(out.leftOut.map((l) => [new URL(l.url).pathname, l.reason]));
    assert.equal(left['/big.png'], 'too_large');
    assert.equal(left['/missing.png'], 'http_error');
    assert.equal(left['/error.png'], 'not_a_file');
    assert.equal(left['/json.png'], 'not_a_file');
    assert.equal(left['/slow.png'], 'timeout');
    assert.equal(left['/sheet.css'], 'not_a_file');
    const written = Object.fromEntries(out.files.map((f) => [new URL(f.url).pathname, f.path]));
    // A file of the person's at the name is kept: the copy takes another name.
    assert.match(written['/a.png']!, /^assets\/img\/a-[0-9a-f]{8}\.png$/);
    assert.equal(written['/b.png'], 'assets/img/b.png');
    assert.match(out.html, new RegExp(`<img src="${written['/a.png']}">`));
    assert.match(out.html, new RegExp(`<img src="${origin}/big.png">`), 'a file left out keeps its address');
    assert.ok(out.shots.length >= 1);
    // The site set a cookie in Chrome: none of it, and no sign-in, went with the downloads.
    assert.ok(seen.some((s) => s.browser && s.cookie), 'Chrome kept the site’s cookie');
    const downloads = seen.filter((s) => !s.browser);
    assert.ok(downloads.length >= 5, JSON.stringify(downloads));
    for (const request of downloads) assert.deepEqual([request.cookie, request.authorization], [undefined, undefined], request.path);
  });

  it('keeps no more than its total', WITH_CHROME, async () => {
    const out = await captureWebPage(CHROME!, { source: `${origin}/`, width: 800, height: 600, existing: () => 'free', limits: { totalBytes: files['/a.png']![1].length + 10, fetchMs: 1500 } });
    assert.ok(out.leftOut.some((l) => l.reason === 'total_limit'), JSON.stringify(out.leftOut));
    assert.equal(out.files.length, 1);
  });

  it('refuses a page that answers 404 or is no web page', WITH_CHROME, async () => {
    await assert.rejects(captureWebPage(CHROME!, { source: `${origin}/gone`, width: 800, height: 600, existing: () => 'free' }), (error: OpenArtifactsError) => {
      assert.equal(error.code, 'failed');
      assert.match(error.message, /answered HTTP 404/);
      return true;
    });
    await assert.rejects(captureWebPage(CHROME!, { source: `${origin}/picture.png`, width: 800, height: 600, existing: () => 'free' }), (error: OpenArtifactsError) => {
      assert.equal(error.code, 'invalid_argument');
      assert.match(error.message, /is not a web page \(image\/png\)/);
      return true;
    });
  });

  it('mirrors saved HTML (browser handoff) without navigating headless Chrome, keeping remote and sibling files', WITH_CHROME, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oa-saved-capture-'));
    try {
      mkdirSync(join(dir, 'page_files'), { recursive: true });
      writeFileSync(join(dir, 'page_files', 'local.css'), '@keyframes pulse { from { opacity: 0; } to { opacity: 1; } }\n.box { background: url(local.png); }\n');
      writeFileSync(join(dir, 'page_files', 'local.png'), png(6, 6));
      const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Saved</title>
<link rel="stylesheet" href="page_files/local.css">
</head><body>
<style data-theme="shared">:root { --accent: #123456; }</style>
<img src="${origin}/a.png" alt="remote">
<script src="${origin}/app.js"></script>
</body></html>`;
      seen.length = 0;
      const out = await captureSavedPage(CHROME!, {
        source: `${origin}/article/`,
        html,
        htmlDir: dir,
        collected: {
          title: 'Saved from browser',
          lang: 'en',
          inPage: [`${origin}/b.png`],
          motion: { keyframes: ['pulse'], hoverRules: 2, hoverSelectors: ['.card:hover'], activeAnimations: 1, rootVars: 4, figures: [{ tag: 'figure', y: 400, h: 300, svgs: 2, canvases: 1, buttons: 3, label: 'Demo' }] },
        },
        existing: () => 'free',
        limits: { fetchMs: 2000 },
      });
      // Chrome never hit the server: only Node downloads did.
      assert.equal(seen.some((s) => s.browser), false, JSON.stringify(seen));
      const paths = out.files.map((f) => f.path);
      assert.ok(paths.includes('assets/css/local.css'), JSON.stringify(paths));
      assert.ok(paths.includes('assets/img/local.png'), JSON.stringify(paths));
      assert.ok(paths.includes('assets/img/a.png'), JSON.stringify(paths));
      assert.ok(paths.includes('assets/img/b.png'), JSON.stringify(paths));
      assert.match(out.html, /href="assets\/css\/local\.css"/);
      assert.match(out.html, /src="assets\/img\/a\.png"/);
      assert.equal(out.collected.motion?.hoverRules, 2);
      assert.deepEqual(out.collected.motion?.keyframes, ['pulse']);
      const cssFile = out.files.find((f) => f.path === 'assets/css/local.css')!;
      assert.match(cssFile.bytes.toString('utf8'), /url\(\.\.\/img\/local\.png\)/);
      assert.ok(out.notes.some((n) => n.includes('<body> contains 1 inline <style>')), JSON.stringify(out.notes));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
