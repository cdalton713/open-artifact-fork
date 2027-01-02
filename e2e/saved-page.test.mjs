// A page saved from another host, made into a type, used, shared and copied back, on a real daemon (`open-artifacts
// daemon run`, from source, a temporary OPEN_ARTIFACTS_HOME and HOME on a free port) with the synthetic saved page
// e2e/fixtures/saved-page/visit-log (an inlined runtime between markers, a declaration without capabilities, notes for
// the agent, metadata.json with its card: a pitch, a summary, the category "Enterprise", an icon and two preview
// pictures), against the fake share service (`lib/fake-share-server.mjs`): nothing reaches the real one.
//
//  (a) `open-artifacts types from <folder> --id visit-log`: the card goes into the manifest's `gallery` (what
//      Templates shows: the category as its professional, the two pictures copied into preview/), the type's title is
//      its name, the runtime is out and the db and room it calls are declared for it; `types check --for-share`
//      passes.
//  (b) In Chrome, an artifact of it made by the agent's session: the room answers the page's canSendToClaudeSession
//      with "available"; a visit added on the page is in its db; its button's sendToClaudeSession (with deliver:
//      "stage", as such pages send) wakes the session with the page's request (skipped without a browser).
//  (c) Shared to the fake (which does not show visit-log), it goes as a page; copied back, it is a visit-log artifact
//      with its visits. With visit-log turned off here, the copy is a page whose notes say to turn the type on.
//  (d) The template e2e/fixtures/saved-page/note-kit (on the page type, with a starter): made with open:
//      "after_first_write" by a session that shows pages, the starter alone opens nothing; the agent's first write
//      does. artifacts.create { blank: true } with it starts from the starter, records the template and has no
//      prompt; with start too it is refused and nothing is made.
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
const SAVED = path.join(repoRoot, 'e2e', 'fixtures', 'saved-page', 'visit-log');
const TEMPLATE = path.join(repoRoot, 'e2e', 'fixtures', 'saved-page', 'note-kit');
// A 1×1 lossless WebP, written beside the saved page as its two preview pictures (no binary file in the fixture).
const WEBP = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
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

describe('a saved page made into a type, used in Chrome, shared and copied back', () => {
  const ctx = { wakes: [], opened: [] };

  before(async () => {
    ctx.fake = await startFakeShareServer({ autoApprove: true });
    assert.ok(ctx.fake.meta.types.includes('page') && !ctx.fake.meta.types.includes('visit-log'), 'the fake shows pages, not visit-log');
    const root = tmpDir('saved-page');
    ctx.root = root;
    ctx.home = path.join(root, 'oa-home');
    ctx.workspace = path.join(root, 'work');
    const userHome = path.join(root, 'user-home');
    ctx.userTypes = path.join(root, 'user');
    ctx.saved = path.join(root, 'saved', 'visit-log');
    for (const dir of [ctx.workspace, ctx.userTypes, userHome, ctx.home]) fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(SAVED, ctx.saved, { recursive: true });
    fs.writeFileSync(path.join(ctx.saved, 'preview-back.webp'), WEBP);
    fs.writeFileSync(path.join(ctx.saved, 'preview-front.webp'), WEBP);
    fs.cpSync(TEMPLATE, path.join(ctx.userTypes, 'note-kit'), { recursive: true });
    // The share service is the fake, set before the daemon starts: never the official one.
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
    // The agent's app: it takes wakes, and shows pages itself (so a create opens after the first write).
    ctx.host = await createHarness({
      harness: 'saved-page-e2e',
      agentName: 'Visitor',
      home: ctx.home,
      autoStart: false,
      caps: { tools: 'native', library: 'own' },
      wake: params => {
        ctx.wakes.push(params);
        return 'queued';
      },
      open: request => {
        ctx.opened.push(request.url);
        return true;
      },
    });
    await ctx.host.ready();
    ctx.caller = { session: 'visits-1', workspace: ctx.workspace };
    await ctx.host.attach({ ...ctx.caller, title: 'Visits chat', status: 'idle' });
    ctx.call = async (tool, args) => {
      const result = await ctx.host.call(tool, args, ctx.caller);
      assert.equal(result.error, undefined, `${tool} ${args.action}: ${JSON.stringify(result.error)}`);
      return result;
    };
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

  /** A Library API call from the daemon's own origin, as its home page makes one (a read without a body). */
  const library = (route, body) =>
    fetch(`${ctx.state.url}/api/open-artifacts.${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Origin: ctx.state.url },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }).then(async r => ({ status: r.status, body: await r.json() }));

  const noBrowser = browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : false;
  const inPageOf = page => async expression => (await page.evaluateAll(`${IN_PAGE} ? (${expression}) : undefined`).catch(() => [])).find(v => v !== undefined);

  it('(a) types from reads the card into the manifest and copies its pictures; types check --for-share passes', T, async () => {
    const run = await cli(['types', 'from', ctx.saved, '--id', 'visit-log']);
    assert.equal(run.code, 0, run.stderr);
    const from = JSON.parse(run.stdout);
    assert.equal(from.dir, path.join(ctx.userTypes, 'visit-log'));
    assert.deepEqual(from.files.filter(f => f.startsWith('preview/')), ['preview/1.webp', 'preview/2.webp']);
    const manifest = JSON.parse(fs.readFileSync(path.join(from.dir, 'artifact-type.json'), 'utf8'));
    assert.equal(manifest.name, 'Visit log');
    assert.equal(manifest.title, 'Visit log', 'the type’s title is its name, not the card’s pitch');
    assert.deepEqual(manifest.gallery, {
      title: 'Log the places your team visits, then ask for a summary',
      summary: 'Add each visit as it happens; one button asks the agent to sum them up.',
      category: 'professional',
      preview: ['preview/1.webp', 'preview/2.webp'],
    });
    assert.deepEqual(fs.readFileSync(path.join(from.dir, 'preview', '1.webp')), WEBP);
    assert.ok(fs.existsSync(path.join(from.dir, 'preview', '2.webp')));
    const html = fs.readFileSync(path.join(from.dir, 'index.html'), 'utf8');
    assert.ok(!html.includes('frame-runtime') && !html.includes('__savedRuntime'), 'the saved runtime is out');
    for (const name of ['db', 'room']) assert.ok(from.capabilities?.inferred?.includes(name), `${name} declared for it: ${JSON.stringify(from.capabilities)}`);
    assert.match(fs.readFileSync(path.join(from.dir, 'SKILL.md'), 'utf8'), /db collection "visits"/);

    const check = await cli(['types', 'check', 'visit-log', '--for-share']);
    assert.equal(check.code, 0, `${check.stdout}\n${check.stderr}`);
    assert.equal(JSON.parse(check.stdout).ok, true);
    assert.ok(await until(async () => (await library('types')).body.types?.some(t => t.id === 'visit-log' && t.gallery?.category === 'professional'), 10000), 'the daemon lists it with its card');
  });

  it('(b) in Chrome, the page’s sendToClaudeSession reaches the agent’s session', { ...T, skip: noBrowser }, async () => {
    const made = await ctx.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/visit-log', title: 'Team visits', open: 'never' });
    ctx.visits = { ...made, id: idOf(made.url) };
    ctx.browser = await launch({ width: 1200, height: 800 });
    const page = await ctx.browser.load(`${ctx.state.url}/a/${ctx.visits.id}`, { ready: `${IN_PAGE} && document.getElementById('status')?.textContent === 'ready'`, ignore: [/favicon/] });
    const inPage = inPageOf(page);
    assert.equal(await inPage("document.getElementById('can').textContent"), 'available', 'the check answers with a word');
    assert.equal(await inPage("pageTest.add('Harbor office')"), 'ok');
    assert.equal(await inPage("pageTest.add('North depot')"), 'ok');
    assert.ok(await page.waitFor(`${IN_PAGE} && document.querySelectorAll('#visits li').length === 2`, 15000), 'the visits show');
    const listed = await ctx.call('ArtifactData', { action: 'list', url: made.url, collection: 'visits' });
    assert.deepEqual(JSON.stringify(listed).match(/Harbor office|North depot/g)?.sort(), ['Harbor office', 'North depot'], JSON.stringify(listed));

    const before = ctx.wakes.length;
    await page.evaluateFrames(`${IN_PAGE} ? document.getElementById('ask').click() : undefined`, { userGesture: true });
    assert.ok(await until(() => ctx.wakes.length > before, 15000), `the session was not woken: ${await inPage("document.getElementById('sent').textContent")}`);
    const wake = ctx.wakes.at(-1);
    assert.ok(String(wake.text).includes(JSON.stringify({ ask: 'summarize the visits', places: ['Harbor office', 'North depot'] })), String(wake.text));
    assert.ok(await page.waitFor(`${IN_PAGE} && document.getElementById('sent').textContent === 'sent'`, 10000), 'the page hears it went');
    await page.close();
  });

  it('(c) shared, it goes as a page; copied back it is visit-log again, and a page while visit-log is turned off', T, async () => {
    if (!ctx.visits) {
      // Without a browser, (b) made nothing: make the artifact here.
      const made = await ctx.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/visit-log', title: 'Team visits', open: 'never' });
      ctx.visits = { ...made, id: idOf(made.url) };
    }
    // One visit the agent wrote, whatever the page added.
    await ctx.call('ArtifactData', { action: 'set', url: ctx.visits.url, path: 'visits/agent', data: { place: 'West yard' } });
    const login = await cli(['account', 'login']);
    assert.equal(login.code, 0, login.stderr);
    const shared = await cli(['share', ctx.visits.id, '--yes']);
    assert.equal(shared.code, 0, shared.stderr);
    const [share] = ctx.fake.shares.values();
    assert.equal(share.type, 'page', 'a page at the service');
    const origin = JSON.parse(Buffer.from(share.live.stored.get('_artifact.json')).toString('utf8'));
    assert.equal(origin.flattenedFrom?.type, 'visit-log');
    const copyLink = `${ctx.fake.meta.share_origin}/a/${share.id}/copy`;

    const back = await cli(['import', copyLink]);
    assert.equal(back.code, 0, back.stderr);
    const copy = JSON.parse(back.stdout);
    assert.equal(copy.type, 'visit-log');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(copy.root, 'db', 'visits', 'agent.json'), 'utf8')), { place: 'West yard' }, 'its visits came with it');

    const off = await cli(['types', 'disable', 'visit-log']);
    assert.equal(off.code, 0, off.stderr);
    try {
      const run = await cli(['import', copyLink]);
      assert.equal(run.code, 0, run.stderr);
      const page = JSON.parse(run.stdout);
      assert.equal(page.type, 'page', 'a turned-off type is not restored to');
      const marker = JSON.parse(fs.readFileSync(path.join(page.root, '.artifact.json'), 'utf8'));
      assert.equal(marker.flattenedFrom?.type, 'visit-log');
      assert.ok(page.notes?.some(n => /which is turned off on this computer/.test(n) && n.includes('open-artifacts types enable visit-log')), JSON.stringify(page.notes));
    } finally {
      const on = await cli(['types', 'enable', 'visit-log']);
      assert.equal(on.code, 0, on.stderr);
    }
  });

  it('(d) a template’s starter does not open the page, the first write does; blank starts from the starter', T, async () => {
    const made = await ctx.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/note-kit', title: 'Depot note' });
    assert.equal(made.open, 'after_first_write');
    assert.equal(JSON.parse(fs.readFileSync(path.join(made.root, '.artifact.json'), 'utf8')).type, 'page');
    const index = path.join(made.root, 'index.html');
    assert.match(fs.readFileSync(index, 'utf8'), /The note's subject/, 'the starter is there');
    await sleep(3500); // past a poll and the settle
    assert.deepEqual(ctx.opened.filter(u => u === made.url), [], 'the starter alone opens nothing');
    fs.writeFileSync(index, '<!doctype html><html><head><meta charset="utf-8"><title>Note</title></head><body><h1 id="subject">North depot</h1></body></html>\n');
    assert.ok(await until(() => ctx.opened.includes(made.url), 10000), 'the first write opens it');

    const blank = await library('artifacts.create', { type: 'note-kit', title: 'Blank note', blank: true });
    assert.equal(blank.status, 201, JSON.stringify(blank.body));
    assert.equal(blank.body.type, 'page');
    assert.equal(blank.body.template?.slug, 'note-kit');
    assert.equal(blank.body.prompt, null, 'no agent');
    assert.match(fs.readFileSync(path.join(blank.body.root, 'index.html'), 'utf8'), /The note's subject/, 'started from the starter');
    assert.equal(JSON.parse(fs.readFileSync(path.join(blank.body.root, '.artifact.json'), 'utf8')).template?.slug, 'note-kit');

    const count = (await library('artifacts')).body.artifacts?.length;
    const both = await library('artifacts.create', { type: 'note-kit', title: 'Both', blank: true, start: { subject: 'x' } });
    assert.ok(both.status >= 400, JSON.stringify(both.body));
    assert.equal(both.body.code, 'invalid_argument', JSON.stringify(both.body));
    assert.equal((await library('artifacts')).body.artifacts?.length, count, 'nothing made');
  });
});
