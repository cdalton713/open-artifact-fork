// Making a local copy of an artifact shared to the web, from its copy link, on a real daemon (`open-artifacts daemon
// run`, from source, a temporary OPEN_ARTIFACTS_HOME and HOME on a free port) with the built Slides type, against the
// fake share service (`lib/fake-share-server.mjs`): nothing reaches the real one.
//
// The deck is shared the way a person shares it (`open-artifacts account login`, `open-artifacts share <id> --yes`),
// so the copy is made from what the daemon itself uploaded: a slide, a picture whose name has a space, and an upload
// in `_blobs/` (listed at `_blob/<id>`, with its folder path as `source`).
//
//  (a) `open-artifacts import <copy link>`: a new artifact with the deck's files, byte for byte, a marker of its own
//      (a new id), nothing of the share's; every file was read from the content origin with `sec-fetch-dest: empty`
//      and no token or cookie; its page answers.
//  (b) `open-artifacts import <share page link> --folder <dir>`: the copy is made in that folder; a second time, the
//      folder exists and nothing is written.
//  (c) `Artifact {action: "import"}` over `/mcp`, in a session of an app that shows pages (`createHarness` with
//      `open`): the copy is owned by the session and opens in the app (`host.open`) at its view_url.
//  (d) The copy opens in Chrome: the slide shows in the Shell (skipped without a browser).
//  (e) Copies turned off (`share <id> --no-copy`): `copy_not_allowed`, with what to do, and nothing written. Sharing
//      stopped (`share <id> --stop`): `not_found` from the command line, exit 1.
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { findChrome, launch } from './lib/browser.mjs';
import { startFakeShareServer } from './lib/fake-share-server.mjs';
import { png, until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const T = { timeout: 90000 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const BLOB = 'c0ffee00c0ffee00c0ffee00c0ffee00';
const slide = text => `<section class="slide"><h1>${text}</h1><p>Body</p></section>\n`;
const idOf = url => url.slice('open-artifacts://artifact/'.length);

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

/** Every file of a folder, by its path inside it (forward slashes), for the ones a copy carries. */
function filesOf(root) {
  const found = new Map();
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else found.set(path.relative(root, full).split(path.sep).join('/'), fs.readFileSync(full));
    }
  };
  walk(root);
  return found;
}

describe('making a local copy of an artifact shared to the web', { skip: skipFor('slides') }, () => {
  const ctx = { opened: [] };

  before(async () => {
    ctx.fake = await startFakeShareServer({ autoApprove: true });
    const root = tmpDir('share-copy');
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
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: user,
      OPEN_ARTIFACTS_BUILTIN_TYPES: builtin,
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
    };
    for (const key of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN']) delete ctx.env[key];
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
    // An app that shows pages itself (`host.open`).
    ctx.host = await createHarness({ harness: 'copy-e2e', agentName: 'Copier', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued', open: request => void ctx.opened.push(request) });
    await ctx.host.ready();
    ctx.caller = { session: 'copy-1', workspace: ctx.workspace };
    await ctx.host.attach({ ...ctx.caller, title: 'Copy chat', status: 'idle' });
    ctx.call = async args => {
      const result = await ctx.host.call('Artifact', args, ctx.caller);
      assert.equal(result.error, undefined, `${args.action}: ${JSON.stringify(result.error)}`);
      return result;
    };

    // The deck to share: a slide, a picture with a space in its name, and an upload.
    const made = await ctx.call({ action: 'publish', type_url: 'open-artifacts://type/slides', title: 'Quarterly deck', open: 'never' });
    // Opening it starts the type's server, which writes the deck's first files.
    await ctx.call({ action: 'open', url: made.url });
    const deckFile = path.join(made.root, 'project', 'deck.json');
    assert.ok(await until(() => fs.existsSync(deckFile), 15000), 'the server scaffolds the deck');
    const json = JSON.parse(fs.readFileSync(deckFile, 'utf8'));
    await ctx.call({ action: 'publish', url: made.url, files: { 'project/slides/s1.html': slide('Quarter in review'), 'project/deck.json': JSON.stringify({ ...json, order: ['s1'] }, null, 2) } });
    fs.mkdirSync(path.join(made.root, 'project', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(made.root, 'project', 'assets', 'team photo.png'), png([10, 120, 200]));
    fs.mkdirSync(path.join(made.root, '_blobs'), { recursive: true });
    fs.writeFileSync(path.join(made.root, '_blobs', `${BLOB}.png`), png([200, 20, 20]));
    ctx.deck = { ...made, id: idOf(made.url) };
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

  /** The command line, as the person runs it in a terminal of their own. */
  const cli = args =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, ...args], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => (stdout += chunk));
      child.stderr.on('data', chunk => (stderr += chunk));
      const timer = setTimeout(() => child.kill(), 60000);
      child.on('error', reject);
      child.on('close', code => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });

  /** `Artifact` over `/mcp`, as an agent app's MCP client sends it for the attached session. */
  const mcp = async args => {
    const response = await fetch(`${ctx.state.url}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${ctx.state.token}`,
        'X-Open-Artifacts-Harness': 'copy-e2e',
        'X-Open-Artifacts-Session': ctx.caller.session,
        'X-Open-Artifacts-Workspace': encodeURIComponent(ctx.workspace),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'Artifact', arguments: args } }),
    });
    const reply = await response.json();
    assert.equal(reply.error, undefined, JSON.stringify(reply.error));
    return { isError: reply.result.isError === true, result: reply.result.structuredContent ?? JSON.parse(reply.result.content[0].text) };
  };

  /** The deck's files a copy carries: all but the machine's own (`.artifact.json`, history, agent files). */
  const sharedFiles = () => {
    const share = ctx.fake.shares.get(ctx.shareId);
    return new Map(share.live.files.map(f => [f.source ?? f.path, fs.readFileSync(path.join(ctx.deck.root, ...(f.source ?? f.path).split('/')))]));
  };

  /** Checks a copy's folder against the deck: the same files, byte for byte, and a marker of its own. */
  const assertCopy = (root, id) => {
    const want = sharedFiles();
    const got = filesOf(root);
    for (const [rel, bytes] of want) assert.ok(got.get(rel)?.equals(bytes), `${rel} is in the copy, byte for byte`);
    const marker = JSON.parse(got.get('.artifact.json').toString('utf8'));
    assert.equal(marker.type, 'slides');
    assert.equal(marker.id, id);
    assert.notEqual(marker.id, ctx.deck.id);
    const extra = [...got.keys()].filter(rel => !want.has(rel) && rel !== '.artifact.json' && !rel.startsWith('_agent/') && !rel.startsWith('history/') && rel !== '.gitignore');
    assert.deepEqual(extra, [], 'nothing else is in the copy');
  };

  it('shares the deck the way a person does', T, async () => {
    const login = await cli(['account', 'login']);
    assert.equal(login.code, 0, login.stderr);
    const shared = await cli(['share', ctx.deck.id, '--yes']);
    assert.equal(shared.code, 0, shared.stderr);
    const [share] = ctx.fake.shares.values();
    assert.equal(share.status, 'live');
    ctx.shareId = share.id;
    ctx.pageLink = `${ctx.fake.meta.share_origin}/a/${share.id}`;
    ctx.copyLink = `${ctx.pageLink}/copy`;
    const listed = share.live.files.map(f => `${f.path}${f.source ? ` <- ${f.source}` : ''}`);
    assert.ok(listed.includes(`_blob/${BLOB} <- _blobs/${BLOB}.png`), listed.join('\n'));
    assert.ok(listed.includes('project/assets/team photo.png'), listed.join('\n'));
    // The older `share.endpoint` is a site of its own, the default one; the share is on it, as `site` and the list say.
    const sites = await cli(['site', 'list', '--json']);
    assert.equal(sites.code, 0, sites.stderr);
    const view = JSON.parse(sites.stdout);
    assert.deepEqual(view.sites.slice(0, 2).map(s => s.id), ['local', 'official']);
    const site = view.sites.find(s => s.url === ctx.fake.origin);
    assert.ok(site, sites.stdout);
    assert.equal(view.defaultSite, site.id);
    assert.deepEqual(site.signedIn, ['snapshot']);
    assert.equal(site.shared, 1);
    const status = await cli(['share', ctx.deck.id, '--status', '--site', site.id]);
    assert.equal(status.code, 0, status.stderr);
    assert.match(status.stdout, new RegExp(`${site.id}\tsnapshot\tshared\t${ctx.pageLink.replace(/[.]/g, '\\.')}`));
    const listedHere = await fetch(`${ctx.state.url}/api/open-artifacts.artifacts?sharing=shared`, { headers: { Authorization: `Bearer ${ctx.state.token}` } }).then(r => r.json());
    const deck = listedHere.artifacts.find(a => a.id === ctx.deck.id);
    assert.deepEqual(deck?.shares?.map(s => [s.site, s.sync, s.url]), [[site.id, 'snapshot', ctx.pageLink]]);
    // The copy link answers for whoever opens it without Open Artifacts, too.
    const text = await fetch(ctx.copyLink);
    assert.equal(text.status, 200);
    assert.match(await text.text(), /Artifact \{action: "import", source: /);
  });

  it('(a) open-artifacts import <copy link> makes a new artifact with the deck’s files', T, async () => {
    assert.ok(ctx.copyLink, 'the deck is shared');
    const before = ctx.fake.contentRequests.length;
    const run = await cli(['import', ctx.copyLink]);
    assert.equal(run.code, 0, run.stderr);
    const made = JSON.parse(run.stdout);
    assert.equal(made.type, 'slides');
    assert.equal(made.title, 'Quarterly deck');
    assert.equal(made.copied_from, ctx.pageLink);
    assert.equal(made.files, sharedFiles().size);
    assertCopy(made.root, made.id);
    const seen = ctx.fake.contentRequests.slice(before);
    assert.ok(seen.some(r => r.path === '/_share/manifest.json'), 'the manifest was read');
    assert.ok(seen.some(r => r.path === '/project/assets/team%20photo.png'), seen.map(r => r.path).join('\n'));
    assert.ok(seen.some(r => r.path === `/_blob/${BLOB}`), seen.map(r => r.path).join('\n'));
    assert.deepEqual(seen.filter(r => r.path !== '/_share/manifest.json' && r.dest !== 'empty'), [], 'every file asked with sec-fetch-dest: empty');
    assert.deepEqual(seen.filter(r => r.auth || r.cookie), [], 'no token, no cookie');
    // Nothing went to the service's API with the person's token for a copy.
    assert.equal(ctx.fake.requests.filter(r => r.path.endsWith('/copy.json')).every(r => !r.auth), true);
    const page = await fetch(`${ctx.state.url}/a/${made.id}`);
    assert.equal(page.status, 200);
    const log = fs.readFileSync(path.join(ctx.home, 'logs', 'daemon.log'), 'utf8');
    assert.ok(log.includes(`audit: imported ${ctx.copyLink} (a copy of ${ctx.pageLink}) as ${made.id}`), 'the daemon log says what was copied');
  });

  it('(b) the share page link with --folder makes the copy there; an existing folder is refused', T, async () => {
    assert.ok(ctx.pageLink, 'the deck is shared');
    const folder = path.join(ctx.root, 'copies', 'from-page');
    const run = await cli(['import', `${ctx.pageLink}/`, '--folder', folder]);
    assert.equal(run.code, 0, run.stderr);
    const made = JSON.parse(run.stdout);
    assert.equal(fs.realpathSync(made.root), fs.realpathSync(folder));
    assertCopy(folder, made.id);
    const again = await cli(['import', ctx.copyLink, '--folder', folder]);
    assert.equal(again.code, 1);
    assert.match(again.stderr, /exists/);
  });

  it('(c) Artifact import over /mcp: the copy is the session’s and opens in the app', T, async () => {
    assert.ok(ctx.copyLink, 'the deck is shared');
    const opened = ctx.opened.length;
    const { isError, result } = await mcp({ action: 'import', source: ctx.copyLink });
    assert.equal(isError, false, JSON.stringify(result));
    assert.equal(result.type, 'slides');
    assert.equal(result.open, 'now');
    assert.equal(result.copied_from, ctx.pageLink);
    assert.match(result.note, /^A copy of .+, made on this computer/);
    const id = idOf(result.url);
    assertCopy(result.root, id);
    assert.ok(await until(() => ctx.opened.length > opened, 10000), 'the app was asked to show it');
    const shown = ctx.opened.at(-1);
    assert.equal(shown.url, result.url);
    assert.equal(shown.viewUrl, result.view_url);
    const listed = await ctx.call({ action: 'list' });
    const mine = (listed.artifacts ?? []).find(a => a.url === result.url);
    assert.ok(mine, `the session lists the copy: ${JSON.stringify(listed)}`);
    ctx.copy = result;
  });

  it('(d) the copy opens in the Shell: its slide shows', { ...T, skip: browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false }, async () => {
    assert.ok(ctx.copy, 'a copy was made');
    ctx.browser = await launch({ width: 1200, height: 800 });
    const page = await ctx.browser.load(ctx.copy.view_url, { ready: "document.querySelector('iframe')", ignore: [/favicon/] });
    const heading = `document.querySelector('[data-open-artifacts-mode="edit"] h1')?.textContent ?? undefined`;
    let text;
    const shown = await until(async () => (text = (await page.evaluateAll(heading).catch(() => [])).find(v => v)), 20000);
    assert.ok(shown, `the slide did not show: ${await page.evaluate('document.body.innerText')} | ${JSON.stringify(await page.evaluateAll('location.href').catch(() => []))}`);
    assert.equal(text, 'Quarter in review');
  });

  it('(e) copies turned off: copy_not_allowed; sharing stopped: not_found', T, async () => {
    assert.ok(ctx.copyLink, 'the deck is shared');
    assert.equal((await cli(['share', ctx.deck.id, '--no-copy'])).code, 0);
    const count = ctx.fake.contentRequests.length;
    const placed = fs.readdirSync(ctx.workspace).length;
    const { isError, result } = await mcp({ action: 'import', source: ctx.copyLink });
    assert.equal(isError, true);
    const error = result.error ?? result;
    assert.equal(error.code, 'copy_not_allowed', JSON.stringify(result));
    assert.ok(error.fix, 'it says what to do');
    assert.equal(ctx.fake.contentRequests.length, count, 'no file was read');
    assert.equal(fs.readdirSync(ctx.workspace).length, placed, 'nothing was written');

    assert.equal((await cli(['share', ctx.deck.id, '--stop'])).code, 0);
    const stopped = await cli(['import', ctx.copyLink]);
    assert.equal(stopped.code, 1);
    assert.match(stopped.stderr, new RegExp(`Nothing is shared at ${ctx.pageLink.replaceAll('.', '\\.')}`));
  });
});
