// Sharing an artifact of a type with a page of its own to a share service that does not show that type, and copying it
// back, on a real daemon (`open-artifacts daemon run`, from source, a temporary OPEN_ARTIFACTS_HOME and HOME on a free
// port) with the synthetic type e2e/fixtures/site-type/team-poll (frame-host runs its index.html: a poll with db rules,
// comments and the user, and a stylesheet in artifact-type/), against the fake share service
// (`lib/fake-share-server.mjs`), which shows the built-in types and pages but not team-poll: nothing reaches the real one.
//
//  (a) In Chrome, the Shell's Share panel: the site's confirmation says the poll goes as a page with its type's page,
//      as the type is now (skipped without a browser).
//  (b) `open-artifacts share <id>` with no terminal to ask at says the same; `share <id> --yes`: a page at the service,
//      whose files are the type's index.html and artifact-type/style.css (winning over the artifact's own index.html),
//      the poll's votes in db/, and _artifact.json naming team-poll, its uid and the capabilities its page declares.
//  (c) `open-artifacts import <copy link>` with team-poll here: a team-poll artifact again, with its votes and none of
//      the type's files; its page answers.
//  (d) team-poll gone from this computer: the share cannot be updated (type_missing); the copy is a page that keeps the
//      type's page and the votes, its marker saying where it came from, and its notes say which type it was and that
//      this computer does not have it.
//  (e) That page runs in Chrome: the type's stylesheet loads from the page's own artifact-type/, and it lists the votes
//      from its db (skipped without a browser).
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
import { until } from './lib/http.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const FIXTURE = path.join(repoRoot, 'e2e', 'fixtures', 'site-type', 'team-poll');
const UID = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'artifact-type.json'), 'utf8')).uid;
const T = { timeout: 90000 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const idOf = url => url.slice('open-artifacts://artifact/'.length);
/** In the page's own frame. */
const IN_PAGE = "location.hostname.endsWith('.frame.localhost')";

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

/** Every file of a folder, by its path inside it (forward slashes). */
function filesOf(root) {
  const found = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else found.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return found.sort();
}

/** The files of a copy that came from the share (not the machine's own: the marker, history, agent files). */
const sharedOf = root => filesOf(root).filter(rel => rel !== '.artifact.json' && rel !== '.gitignore' && !rel.startsWith('history/') && !rel.startsWith('_agent/'));

describe('an artifact of a type with a page of its own, shared as a page and copied back', () => {
  const ctx = {};

  before(async () => {
    ctx.fake = await startFakeShareServer({ autoApprove: true });
    assert.ok(ctx.fake.meta.types.includes('page') && !ctx.fake.meta.types.includes('team-poll'), 'the fake shows pages, not team-poll');
    const root = tmpDir('share-flatten');
    ctx.root = root;
    ctx.home = path.join(root, 'oa-home');
    ctx.workspace = path.join(root, 'work');
    const userHome = path.join(root, 'user-home');
    ctx.userTypes = path.join(root, 'user');
    for (const dir of [ctx.workspace, ctx.userTypes, userHome, ctx.home]) fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(FIXTURE, path.join(ctx.userTypes, 'team-poll'), { recursive: true });
    // The share service is the fake: never the official one.
    fs.writeFileSync(path.join(ctx.home, 'settings.json'), JSON.stringify({ share: { endpoint: ctx.fake.origin } }, null, 2));
    ctx.env = {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: ctx.userTypes,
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
    ctx.host = await createHarness({ harness: 'flatten-e2e', agentName: 'Poller', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued' });
    await ctx.host.ready();
    ctx.caller = { session: 'flatten-1', workspace: ctx.workspace };
    await ctx.host.attach({ ...ctx.caller, title: 'Poll chat', status: 'idle' });
    ctx.call = async (tool, args) => {
      const result = await ctx.host.call(tool, args, ctx.caller);
      assert.equal(result.error, undefined, `${tool} ${args.action}: ${JSON.stringify(result.error)}`);
      return result;
    };

    // The poll to share: two votes in its db, and an index.html of its own that the type's page wins over.
    const made = await ctx.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/team-poll', title: 'Lunch poll', open: 'never' });
    await ctx.call('ArtifactData', { action: 'set', url: made.url, path: 'votes/ada', data: { choice: 'soup' } });
    await ctx.call('ArtifactData', { action: 'set', url: made.url, path: 'votes/bo', data: { choice: 'noodles' } });
    await ctx.call('ArtifactData', { action: 'set', url: made.url, path: 'config/main', data: { question: 'Lunch?' } });
    fs.writeFileSync(path.join(made.root, 'index.html'), '<p>the poll folder’s own page, which the type’s page wins over</p>\n');
    ctx.poll = { ...made, id: idOf(made.url) };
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

  const stored = (share, file) => Buffer.from(share.live.stored.get(file)).toString('utf8');
  const noBrowser = browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false;
  const inPageOf = page => async expression => (await page.evaluateAll(`${IN_PAGE} ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);

  it('(a) the Share panel’s confirmation says it goes as a page with its type’s page', { ...T, skip: noBrowser }, async () => {
    const login = await cli(['account', 'login']);
    assert.equal(login.code, 0, login.stderr);
    const sites = await cli(['site', 'list', '--json']);
    assert.equal(sites.code, 0, sites.stderr);
    const site = JSON.parse(sites.stdout).sites.find(s => s.url === ctx.fake.origin)?.id;
    assert.ok(site, sites.stdout);
    ctx.browser = await launch({ width: 1280, height: 1000 });
    const page = await ctx.browser.load(`${ctx.state.url}/a/${ctx.poll.id}`, { ready: `${IN_PAGE} && document.getElementById('status')?.textContent === 'ready'`, ignore: [/favicon/] });
    await page.evaluate(`document.querySelector('header button[aria-label="Share"]').click()`);
    const card = `[data-share-card="${site}"]`;
    assert.ok(await page.waitFor(`!!document.querySelector('[data-share-card-toggle="${site}"]')`, 15000), await page.evaluate('document.body.innerText'));
    if ((await page.evaluate(`document.querySelector('${card}').dataset.open`)) !== 'true') await page.evaluate(`document.querySelector('[data-share-card-toggle="${site}"]').click()`);
    const note = `document.querySelector('${card} [data-share-confirm="snapshot"] [data-share-flattened="team-poll"]')`;
    assert.ok(await page.waitFor(`!!${note}`, 15000), await page.evaluate(`document.querySelector('${card}')?.innerText ?? document.body.innerText`));
    assert.equal(await page.evaluate(`${note}.textContent`), 'The share service doesn’t show Team poll artifacts, so it goes as a page with its type’s page, as the type is now. It won’t follow the type’s updates.');
    assert.equal(await page.evaluate(`!!document.querySelector('${card} [data-share-confirm-ok]')`), true, 'it can be shared from here');
    assert.equal(await page.evaluate(`!!document.querySelector('${card} [data-share-confirm-check="template"]')`), false, 'not made with a template: no switch for one');
    await page.close();
  });

  it('(b) shares the poll as a page with its type’s page, its votes and _artifact.json', T, async () => {
    const login = await cli(['account', 'login']);
    assert.equal(login.code, 0, login.stderr);
    const asked = await cli(['share', ctx.poll.id]);
    assert.equal(asked.code, 1, 'no terminal to ask at');
    assert.match(asked.stderr, /The share service does not show team-poll artifacts, so it goes as a page with its type's page \(2 files, [^)]+\), as the type is now: the share does not follow the type's updates\./);
    assert.equal(ctx.fake.shares.size, 0, 'nothing shared before the person says yes');

    const shared = await cli(['share', ctx.poll.id, '--yes']);
    assert.equal(shared.code, 0, shared.stderr);
    const [share] = ctx.fake.shares.values();
    assert.equal(share.status, 'live');
    assert.equal(share.type, 'page', 'a page at the service');
    assert.equal(share.live.type_release, null);
    const paths = share.live.files.map(f => f.path);
    for (const want of ['_artifact.json', 'index.html', 'artifact-type/style.css', 'db/votes/ada.json', 'db/votes/bo.json', 'db/config/main.json']) assert.ok(paths.includes(want), `${want} in ${paths.join(', ')}`);
    assert.equal(stored(share, 'index.html'), fs.readFileSync(path.join(FIXTURE, 'index.html'), 'utf8'), 'the type’s page, not the folder’s own');
    assert.equal(stored(share, 'artifact-type/style.css'), fs.readFileSync(path.join(FIXTURE, 'artifact-type', 'style.css'), 'utf8'));
    assert.deepEqual(JSON.parse(stored(share, 'db/votes/ada.json')), { choice: 'soup' }, 'its data goes as always');
    const origin = JSON.parse(stored(share, '_artifact.json'));
    assert.equal(origin.type, 'page');
    assert.deepEqual(origin.capabilities, { db: { rules: [{ path: 'votes', write: 'view' }] }, comments: {}, user: {} });
    assert.deepEqual(origin.flattenedFrom, { type: 'team-poll', uid: UID, source: 'local', release: '1.0.0' });
    assert.equal(origin.id, undefined, 'no id of this computer');
    ctx.share = share;
    ctx.pageLink = `${ctx.fake.meta.share_origin}/a/${share.id}`;
    ctx.copyLink = `${ctx.pageLink}/copy`;

    const status = await cli(['share', ctx.poll.id, '--status']);
    assert.equal(status.code, 0, status.stderr);
    assert.match(status.stdout, /It is shared as a page made with its type team-poll's page, as the type was at its last update\./);
  });

  it('(c) a copy with team-poll here is a team-poll artifact again, without the type’s files', T, async () => {
    assert.ok(ctx.copyLink, 'the poll is shared');
    const run = await cli(['import', ctx.copyLink]);
    assert.equal(run.code, 0, run.stderr);
    const made = JSON.parse(run.stdout);
    assert.equal(made.type, 'team-poll');
    assert.equal(made.notes, undefined);
    const files = sharedOf(made.root);
    assert.deepEqual(files, ['db/config/main.json', 'db/votes/ada.json', 'db/votes/bo.json'], files.join(', '));
    const marker = JSON.parse(fs.readFileSync(path.join(made.root, '.artifact.json'), 'utf8'));
    assert.equal(marker.type, 'team-poll');
    assert.equal(marker.typeUid, UID);
    assert.equal(marker.flattenedFrom, undefined);
    const got = await ctx.call('ArtifactData', { action: 'get', url: `open-artifacts://artifact/${made.id}`, path: 'votes/bo' });
    assert.equal(got.data?.choice, 'noodles', 'its votes are in its db');
    const page = await fetch(`${ctx.state.url}/a/${made.id}`);
    assert.equal(page.status, 200);
  });

  it('(d) team-poll gone: the share cannot be updated; the copy is a page with the type’s page, saying where it came from', T, async () => {
    assert.ok(ctx.copyLink, 'the poll is shared');
    fs.renameSync(path.join(ctx.userTypes, 'team-poll'), path.join(ctx.root, 'team-poll-away'));
    const update = await cli(['share', ctx.poll.id, '--update']);
    assert.equal(update.code, 1);
    assert.match(update.stderr, /team-poll/);

    const run = await cli(['import', ctx.copyLink]);
    assert.equal(run.code, 0, run.stderr);
    const made = JSON.parse(run.stdout);
    assert.equal(made.type, 'page');
    const files = sharedOf(made.root);
    assert.deepEqual(files, ['artifact-type/style.css', 'db/config/main.json', 'db/votes/ada.json', 'db/votes/bo.json', 'index.html'], files.join(', '));
    assert.equal(fs.readFileSync(path.join(made.root, 'index.html'), 'utf8'), fs.readFileSync(path.join(FIXTURE, 'index.html'), 'utf8'));
    const marker = JSON.parse(fs.readFileSync(path.join(made.root, '.artifact.json'), 'utf8'));
    assert.equal(marker.type, 'page');
    assert.deepEqual(marker.flattenedFrom, { type: 'team-poll', uid: UID, source: 'local', release: '1.0.0' });
    assert.deepEqual(marker.capabilities, { db: { rules: [{ path: 'votes', write: 'view' }] }, comments: {}, user: {} });
    assert.ok(Array.isArray(made.notes) && made.notes.length === 1, JSON.stringify(made.notes));
    assert.match(made.notes[0], new RegExp(`the type team-poll \\(uid ${UID}\\), which this computer does not have: the copy is a page`));
    ctx.pageCopy = made;
  });

  it('(e) the page copy runs: the type’s stylesheet from its own artifact-type/, the votes from its db', { ...T, skip: noBrowser }, async () => {
    assert.ok(ctx.pageCopy, 'a page copy was made');
    ctx.browser ??= await launch({ width: 1200, height: 800 });
    const page = await ctx.browser.load(`${ctx.state.url}/a/${ctx.pageCopy.id}`, { ready: `${IN_PAGE} && document.getElementById('status')?.textContent === 'ready'`, ignore: [/favicon/] });
    const inPage = inPageOf(page);
    assert.ok(await page.waitFor(`${IN_PAGE} && document.querySelectorAll('#votes li').length === 2`, 15000), `the votes did not show: ${await inPage("document.body.innerText")}`);
    assert.deepEqual(await inPage("[...document.querySelectorAll('#votes li')].map(li => li.textContent).sort()"), ['noodles', 'soup']);
    assert.equal(await inPage("document.getElementById('question').textContent"), 'Lunch?');
    assert.match(await inPage('pageTest.style()'), /system-ui/, 'the stylesheet in its own artifact-type/ loaded');
  });
});
