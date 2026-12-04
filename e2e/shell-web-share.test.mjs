// Sharing an artifact to the web from the Shell's Share panel ("Anyone with the link"), on a real daemon
// (`open-artifact daemon run`, from source, a temporary OPEN_ARTIFACT_HOME and HOME on a free port) with the built
// Slides type, in Chrome, against the fake share service (`lib/fake-share-server.mjs`): nothing reaches the real one.
//
//  (a) An agent's session cannot share: `webshare.start` with the agent header is refused (not_granted).
//  (b) Sign in from the panel: the code shows, the test approves it at the fake service, the panel is signed in.
//  (c) The confirmation shows the daemon's facts (file count, terms and privacy links, the allow-copy box); Share
//      uploads (the panel saying bytes sent of the whole meanwhile), the link shows, and the fake holds the files the facts counted, no more.
//  (d) An edit: the panel says the share is behind; Update now sends the changed file alone.
//  (e) The automatic-update switch: a later edit reaches the fake by itself. The allow-copy switch changes the share.
//  (f) Deleting it asks with a paragraph of its own saying the link stays live (cancelled here).
//  (f2) Stop, confirmed: the link answers 404.
//  (g) An artifact with a file over the service's limit: the confirmation says why it cannot be shared, no Share button.
//  (h) `config set share.enabled false`: the offer goes, a shared artifact keeps its link and Stop, and Stop works.
//
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@open-artifact/harness-kit';
import { findChrome, launch } from './lib/browser.mjs';
import { startFakeShareServer } from './lib/fake-share-server.mjs';
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifact.ts');
const sleep = ms => new Promise(r => setTimeout(r, ms));
/** The service's limit on one file, and a file over it (the refused artifact's). */
const FILE_LIMIT = 200_000;

function skip() {
  if (browserOff || !findChrome()) return 'no browser (E2E_BROWSER=0 or no Chrome)';
  const missing = skipFor('slides');
  if (missing) return missing;
  return fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'shell', 'index.html')) ? false : 'the Shell is not built (npm run build)';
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

const framed = async (page, expression) => (await page.evaluateAll(expression).catch(() => [])).find(v => v !== undefined && v !== null);
const slide = text => `<section class="slide"><h1>${text}</h1><p>Body</p></section>\n`;
const idOf = url => url.slice('open-artifact://artifact/'.length);

describe('sharing an artifact to the web from the Share panel', { skip: skip() }, () => {
  const ctx = {};

  before(async () => {
    ctx.fake = await startFakeShareServer({ user: { id: 'u_pat', name: 'Pat Example' }, limits: { file_bytes: FILE_LIMIT } });
    const root = tmpDir('shell-web-share');
    ctx.root = root;
    ctx.home = path.join(root, 'oa-home');
    ctx.workspace = path.join(root, 'work');
    const userHome = path.join(root, 'user-home');
    const builtin = path.join(root, 'builtin');
    const user = path.join(root, 'user');
    for (const dir of [builtin, ctx.workspace, user, userHome, ctx.home]) fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(typePath('slides'), path.join(builtin, 'slides'), { recursive: true });
    // The share service is the fake: never the official one.
    fs.writeFileSync(path.join(ctx.home, 'settings.json'), JSON.stringify({ share: { endpoint: ctx.fake.origin } }, null, 2));
    ctx.env = {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      OPEN_ARTIFACT_HOME: ctx.home,
      OPEN_ARTIFACT_USER_TYPES: user,
      OPEN_ARTIFACT_BUILTIN_TYPES: builtin,
      OPEN_ARTIFACT_BROWSER: 'none',
      OPEN_ARTIFACT_IDLE_MS: '0',
      // An automatic update a moment after the folder goes quiet, not 30 seconds.
      OPEN_ARTIFACT_SHARE_AUTO_MS: '400',
    };
    for (const key of ['OPEN_ARTIFACT_EXTRA_TYPES', 'OPEN_ARTIFACT_SHELL_DIR', 'OPEN_ARTIFACT_HOME_DIR', 'OPEN_ARTIFACT_REMOTE', 'OPEN_ARTIFACT_REMOTE_TOKEN', 'OPEN_ARTIFACT_HARNESS', 'OPEN_ARTIFACT_SESSION', 'OPEN_ARTIFACT_DAEMON_BIN']) delete ctx.env[key];
    const port = await freePort();
    assert.notEqual(port, 4800);
    ctx.daemonOut = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(port)], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.daemon.stderr.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.exited = new Promise(resolve => ctx.daemon.once('exit', resolve));
    ctx.kill = () => ctx.daemon.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.kill);
    assert.ok(await until(() => fs.existsSync(path.join(ctx.home, 'daemon.json')), 30000), `the daemon did not start:\n${ctx.daemonOut}`);
    ctx.state = JSON.parse(fs.readFileSync(path.join(ctx.home, 'daemon.json'), 'utf8'));
    ctx.host = await createHarness({ harness: 'webshare-e2e', agentName: 'Sharer', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued' });
    await ctx.host.ready();
    ctx.caller = { session: 'webshare-1', workspace: ctx.workspace };
    await ctx.host.attach({ ...ctx.caller, title: 'Share chat', status: 'idle' });
    ctx.call = async args => {
      const result = await ctx.host.call('Artifact', args, ctx.caller);
      assert.equal(result.error, undefined, `${args.action}: ${JSON.stringify(result.error)}`);
      return result;
    };
    const deck = async title => {
      const made = await ctx.call({ action: 'publish', type_url: 'open-artifact://type/slides', title, open: 'never' });
      const viewUrl = (await ctx.call({ action: 'open', url: made.url })).view_url;
      const deckFile = path.join(made.root, 'project', 'deck.json');
      assert.ok(await until(() => fs.existsSync(deckFile), 15000), 'the server scaffolds the deck');
      const json = JSON.parse(fs.readFileSync(deckFile, 'utf8'));
      await ctx.call({ action: 'publish', url: made.url, files: { 'project/slides/s1.html': slide('Quarter in review'), 'project/deck.json': JSON.stringify({ ...json, order: ['s1'] }, null, 2) } });
      return { ...made, id: idOf(made.url), viewUrl };
    };
    ctx.deck = await deck('Web deck');
    ctx.big = await deck('Big deck');
    fs.mkdirSync(path.join(ctx.big.root, 'project', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(ctx.big.root, 'project', 'assets', 'big.bin'), Buffer.alloc(FILE_LIMIT + 50_000, 7));
    ctx.browser = await launch({ width: 1280, height: 900 });
  });

  after(async () => {
    await ctx.browser?.close();
    ctx.host?.close();
    if (ctx.daemon && ctx.daemon.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    ctx.kill?.();
    if (ctx.kill) process.off('exit', ctx.kill);
    await ctx.fake?.close();
    removeTmp(ctx.root);
  });

  /** A `webshare.*` call to the daemon as the command line makes it (its token), with extra headers. */
  const daemonCall = async (route, { body, headers = {} } = {}) => {
    const response = await fetch(`${ctx.state.url}/api/open-artifact.${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${ctx.state.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  /** Opens the artifact's Shell and its Share panel; resolves once the web section is in `stage`. */
  const openPanel = async (viewUrl, stage) => {
    const page = await ctx.browser.load(viewUrl, { ready: "document.querySelector('iframe')", ignore: [/favicon/, /\/device\?code=/] });
    assert.ok(await until(() => framed(page, `document.querySelector('[data-open-artifact-mode="edit"] h1') ? true : undefined`), 20000), 'the slide did not show');
    await page.evaluate(`document.querySelector('header button[aria-label="Share"]').click()`);
    if (stage) assert.ok(await page.waitFor(`document.querySelector('section[data-webshare="${stage}"]')`, 15000), `stage ${stage}: ${await page.evaluate('document.body.innerText')}`);
    return page;
  };
  const text = (page, selector) => page.evaluate(`document.querySelector('${selector}')?.textContent ?? null`);
  const click = (page, selector) => page.evaluate(`document.querySelector('${selector}').click()`);
  /** Confirms the Share panel's own confirm box (its second button). */
  const confirmAsk = async page => {
    assert.ok(await page.waitFor(`document.querySelector('[role="alertdialog"]')`, 4000), 'the panel asks first');
    await page.evaluate(`document.querySelectorAll('[role="alertdialog"] button')[1].click()`);
  };
  const shareOf = id => [...ctx.fake.shares.values()].find(s => s.id === id);

  it('refuses webshare.start from an agent’s session', async () => {
    const out = await daemonCall('webshare.start', { body: { id: ctx.deck.id }, headers: { 'x-open-artifact-agent': 'webshare-1' } });
    assert.equal(out.status, 403);
    assert.equal(out.body.code, 'not_granted');
    assert.equal(ctx.fake.shares.size, 0);
  });

  it('signs in from the panel, shares after a confirmation built from the facts, and the fake holds those files', async () => {
    const page = await openPanel(ctx.deck.viewUrl, 'signed_out');
    ctx.page = page;
    await click(page, '[data-webshare-signin]');
    assert.ok(await page.waitFor(`document.querySelector('[data-webshare-code]')`, 10000), await page.evaluate('document.body.innerText'));
    const [device] = ctx.fake.devices();
    assert.ok(device, 'a device code waits at the service');
    assert.ok((await text(page, '[data-webshare-code]')).includes(device.user_code), 'the panel shows the code');
    assert.equal(ctx.fake.approve(), true);
    assert.ok(await page.waitFor(`document.querySelector('section[data-webshare="ready"] [data-webshare-account]')`, 15000), await page.evaluate('document.body.innerText'));
    assert.match(await text(page, '[data-webshare-account]'), /Pat Example/);
    const tokens = JSON.stringify([...ctx.fake.tokens.keys()]);
    assert.ok(!(await page.evaluate('document.body.innerHTML')).includes(tokens.slice(2, 12)), 'no token in the page');

    const facts = (await daemonCall(`webshare.facts?id=${ctx.deck.id}`)).body;
    assert.equal(facts.can_share, true, JSON.stringify(facts.refusal));
    await click(page, '[data-webshare-start]');
    assert.ok(await page.waitFor(`document.querySelector('[data-webshare-confirm]')`, 15000), await page.evaluate('document.body.innerText'));
    assert.match(await text(page, '[data-webshare-facts]'), new RegExp(`^${facts.files} files?, `));
    const links = await page.evaluate(`[...document.querySelectorAll('[data-webshare-confirm] a')].map(a => a.href)`);
    assert.deepEqual(links, [ctx.fake.meta.terms_url, ctx.fake.meta.privacy_url]);
    assert.equal(await page.evaluate(`document.querySelector('[data-webshare-allow-copy]').checked`), true);
    await click(page, '[data-webshare-allow-copy]');
    // While it uploads, the panel says how much of the whole has gone, in bytes (not files).
    const release = ctx.fake.holdUploads({ after: 1 });
    await click(page, '[data-webshare-share]');
    const sending = `document.querySelector('[data-webshare-progress="uploading"] [role=status]')?.textContent ?? ''`;
    assert.ok(await page.waitFor(`/^Sending [\\d.]+ (B|KB|MB) of [\\d.]+ (B|KB|MB)…$/.test(${sending})`, 15000), `uploading: ${await page.evaluate(sending)} | ${await page.evaluate('document.body.innerText')}`);
    release();

    assert.ok(await page.waitFor(`document.querySelector('section[data-webshare="shared"] [data-webshare-url]')`, 30000), await page.evaluate('document.body.innerText'));
    const status = (await daemonCall(`webshare.status?id=${ctx.deck.id}`)).body;
    ctx.shareId = status.share.id;
    assert.equal(await text(page, '[data-webshare-url]'), `${ctx.fake.meta.share_origin}/a/${ctx.shareId}`);
    const held = shareOf(ctx.shareId);
    assert.equal(held.status, 'live');
    assert.equal(held.allow_copy, false, 'the box was unticked');
    assert.equal(held.live.files.length, facts.files);
    assert.equal(held.live.files.reduce((n, f) => n + f.size, 0), facts.bytes);
    assert.ok(held.live.files.some(f => (f.source ?? f.path).endsWith('slides/s1.html')), 'the slide went');
    for (const f of held.live.files) assert.doesNotMatch(f.source ?? f.path, /^(_agent|history)\/|^\.artifact/, f.path);
    assert.equal((await fetch(status.share.url)).status, 200);
    // The Share button says it is shared.
    assert.ok(await page.waitFor(`document.querySelector('header [data-share-webshare]')`, 8000));
  });

  it('says an edited artifact is behind, and Update now sends the changed file alone', async () => {
    const page = ctx.page;
    const before = ctx.fake.uploads.length;
    await ctx.call({ action: 'publish', url: ctx.deck.url, files: { 'project/slides/s1.html': slide('Quarter in review, revised') } });
    assert.ok(await page.waitFor(`document.querySelector('[data-webshare-behind] [data-webshare-update]')`, 15000), await page.evaluate('document.body.innerText'));
    await click(page, '[data-webshare-update]');
    assert.ok(await page.waitFor(`!document.querySelector('[data-webshare-behind]') && document.querySelector('[data-webshare-shared]')`, 20000), await page.evaluate('document.body.innerText'));
    assert.ok(await until(() => ctx.fake.uploads.length > before, 5000));
    const sent = ctx.fake.uploads.slice(before).map(u => u.path);
    assert.equal(sent.length, 1, `only the slide: ${sent.join(', ')}`);
    assert.match(sent[0], /s1\.html$/);
  });

  it('sends both kinds of upload at their web address, with their folder path and media type', async () => {
    // A bare upload with its record (as a whiteboard keeps one) and one named by its extension (as most types do).
    const page = ctx.page;
    const bare = '0123456789abcdef0123456789abcdef';
    const named = 'fedcba9876543210fedcba9876543210';
    const blobs = path.join(ctx.deck.root, '_blobs');
    fs.mkdirSync(blobs, { recursive: true });
    fs.writeFileSync(path.join(blobs, bare), Buffer.from('bare png bytes'));
    fs.writeFileSync(path.join(blobs, `${bare}.json`), JSON.stringify({ contentType: 'image/png', sizeBytes: 14 }));
    fs.writeFileSync(path.join(blobs, `${named}.mp4`), Buffer.from('mp4 bytes'));
    assert.ok(await page.waitFor(`document.querySelector('[data-webshare-behind] [data-webshare-update]')`, 15000), await page.evaluate('document.body.innerText'));
    await click(page, '[data-webshare-update]');
    assert.ok(await page.waitFor(`!document.querySelector('[data-webshare-behind]') && document.querySelector('[data-webshare-shared]')`, 20000), await page.evaluate('document.body.innerText'));
    const held = shareOf(ctx.shareId).live.files.filter(f => f.path.startsWith('_blob')).map(({ path, source, content_type }) => ({ path, source, content_type }));
    assert.deepEqual(held, [
      { path: `_blob/${bare}`, source: `_blobs/${bare}`, content_type: 'image/png' },
      { path: `_blobs/${bare}.json`, source: undefined, content_type: undefined },
      { path: `_blob/${named}`, source: `_blobs/${named}.mp4`, content_type: 'video/mp4' },
    ]);
  });

  it('updates by itself once automatic updates are on; the allow-copy switch changes the share', async () => {
    const page = ctx.page;
    await click(page, '[data-webshare-setting="auto"] [role="switch"]');
    assert.ok(await page.waitFor(`document.querySelector('[data-webshare-setting="auto"][data-on="true"]')`, 8000));
    const before = ctx.fake.uploads.length;
    await ctx.call({ action: 'publish', url: ctx.deck.url, files: { 'project/slides/s1.html': slide('Quarter in review, third') } });
    assert.ok(await until(() => ctx.fake.uploads.slice(before).some(u => u.path.endsWith('s1.html')), 20000), `no automatic update:\n${ctx.daemonOut.slice(-2000)}`);
    assert.ok(await until(async () => (await daemonCall(`webshare.status?id=${ctx.deck.id}`)).body.behind === false, 10000), 'the share caught up');

    assert.equal(shareOf(ctx.shareId).allow_copy, false);
    await click(page, '[data-webshare-setting="allow-copy"] [role="switch"]');
    assert.ok(await page.waitFor(`document.querySelector('[data-webshare-setting="allow-copy"][data-on="true"]')`, 8000));
    assert.ok(await until(() => shareOf(ctx.shareId).allow_copy === true, 5000));
  });

  it('says, when deleting a shared artifact, that its link stays live, in a paragraph of its own', async () => {
    const page = ctx.page;
    const url = await text(page, '[data-webshare-url]');
    // The panel closes, then the title menu's Delete, with the real mouse.
    await page.evaluate(`document.querySelector('header button[aria-label="Share"]').click()`);
    assert.ok(await page.waitFor(`!document.querySelector('section[data-webshare]')`, 4000));
    const centre = sel => page.evaluate(`(() => { const r = (${sel}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const [x, y] = await centre(`document.querySelector('header [aria-label="Artifact options"]')`);
    await page.click(x, y);
    const item = `[...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.trim() === 'Delete')`;
    assert.ok(await page.waitFor(item, 5000), 'the title menu');
    const [dx, dy] = await centre(item);
    await page.click(dx, dy);
    assert.ok(await page.waitFor(`document.querySelector('[data-delete-webshared]')`, 5000), await page.evaluate('document.body.innerText'));
    assert.ok((await text(page, '[data-delete-webshared]')).includes(url));
    assert.equal(await page.evaluate(`getComputedStyle(document.querySelector('[data-delete-webshared]')).display`), 'block');
    const cancel = `[...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find(b => b.textContent.trim() === 'Cancel')`;
    await page.evaluate(cancel + '.click()');
    assert.ok(await page.waitFor(`!document.querySelector('[data-delete-webshared]')`, 5000));
    // The panel again, for the next case.
    await page.evaluate(`document.querySelector('header button[aria-label="Share"]').click()`);
    assert.ok(await page.waitFor(`document.querySelector('section[data-webshare="shared"]')`, 8000));
  });

  it('stops sharing after a confirmation, and the link answers 404', async () => {
    const page = ctx.page;
    const url = await text(page, '[data-webshare-url]');
    await click(page, '[data-webshare-stop]');
    await confirmAsk(page);
    assert.ok(await page.waitFor(`document.querySelector('section[data-webshare="ready"]')`, 15000), await page.evaluate('document.body.innerText'));
    assert.equal((await fetch(url)).status, 404);
    assert.ok(await page.waitFor(`!document.querySelector('header [data-share-webshare]')`, 8000));
    assert.deepEqual(page.problems, []);
    await page.close();
    ctx.page = null;
  });

  it('says why an artifact with a file over the limit cannot be shared', async () => {
    const page = await openPanel(ctx.big.viewUrl, 'ready');
    await click(page, '[data-webshare-start]');
    assert.ok(await page.waitFor(`document.querySelector('[data-webshare-refusal="too_large"]')`, 15000), await page.evaluate('document.body.innerText'));
    assert.match(await text(page, '[data-webshare-refusal]'), /too large/i);
    assert.equal(await page.evaluate(`document.querySelector('[data-webshare-share]')`), null);
    assert.equal([...ctx.fake.shares.values()].filter(s => s.status === 'live').length, 0);
    assert.deepEqual(page.problems, []);
    await page.close();
  });

  it('with share.enabled false, hides the offer but keeps the link and Stop, and Stop works', async () => {
    // Shared again, then sharing is turned off on this computer.
    let page = await openPanel(ctx.deck.viewUrl, 'ready');
    await click(page, '[data-webshare-start]');
    assert.ok(await page.waitFor(`document.querySelector('[data-webshare-share]')`, 15000));
    await click(page, '[data-webshare-share]');
    assert.ok(await page.waitFor(`document.querySelector('[data-webshare-url]')`, 30000), await page.evaluate('document.body.innerText'));
    const url = await text(page, '[data-webshare-url]');
    await page.close();
    const set = spawnSync(process.execPath, [CLI, 'config', 'set', 'share.enabled', 'false'], { env: ctx.env, cwd: ctx.workspace, encoding: 'utf8' });
    assert.equal(set.status, 0, set.stderr + set.stdout);
    assert.ok(await until(async () => (await daemonCall('webshare.account')).body.enabled === false, 10000), 'the daemon took the setting');

    // An artifact that is not shared: no offer at all.
    page = await openPanel(ctx.big.viewUrl);
    await sleep(1500);
    assert.equal(await page.evaluate(`document.querySelector('section[data-webshare]')`), null);
    await page.close();

    // The shared one: its link, the sentence that sharing is off, no switches, and Stop.
    page = await openPanel(ctx.deck.viewUrl, 'shared');
    assert.equal(await text(page, '[data-webshare-url]'), url);
    assert.equal(await page.evaluate(`document.querySelector('[data-webshare-setting]')`), null);
    assert.equal(await page.evaluate(`document.querySelector('[data-webshare-start]')`), null);
    await click(page, '[data-webshare-stop]');
    await confirmAsk(page);
    assert.ok(await page.waitFor(`!document.querySelector('section[data-webshare]')`, 15000), await page.evaluate('document.body.innerText'));
    assert.equal((await fetch(url)).status, 404);
    assert.deepEqual(page.problems, []);
    await page.close();
  });
});
