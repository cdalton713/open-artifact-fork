// End-to-end test of marketplaces, from the command line (no browser): a daemon run from source (its own process, with
// its own temporary home, types folders, home workspace and port). A folder marketplace is written and its lock built
// (`marketplace build`, then `--check`); `marketplace add` adds it, `types search` finds its entry and `types install
// <slug>@<marketplace> --yes` installs it, which `types list` names. Then the entry changes: `--check` says the lock is
// out of date, `marketplace build` writes it again, `marketplace update` reads it, `types search` says an update is
// there, and `types update` says what changed (a site added, SKILL.md's new line) before installing it. Inside an
// agent's session adding a marketplace is refused, and quickstart names an entry the intent names exactly as available. Last, a
// local server stands in for GitHub (its API and raw files): a marketplace without a lock is added from owner/repo
// (its files listed by git/trees) and one of its entries installed, with no credentials sent. While its API answers 403
// (its hourly limit), a computer that never read the official marketplace reads it and installs from it all the same; and
// while GitHub gives no list at all, it reads the copy our website has (a stand-in too). An agent about to use an
// installed official template gets its newest version first, once the list is an hour old; not when the new version
// reaches another site or its files were changed here, and never another marketplace's.
//
// Then, on the home page in Chrome (another computer, GitHub's stand-in holding the official marketplace and a few
// third parties' repositories): Templates has a chip for each source with its count (the official one is Official),
// and under the cards a row for each marketplace (the official one with no Remove). Add marketplace reads a GitHub
// address first and shows what it would add (its publisher, repository, commit, entries and the name it gets here),
// adds nothing until Add marketplace, then shows its chip and cards. It says why it cannot: no marketplace.json at the
// top (with the folder to try), no such repository (a private template installs from a .zip file in Settings →
// Types), not allowed by this computer's settings (`allowedMarketplaces`, in the daemon's words), added already (Show
// it), a name taken (which source has it, a free name to use; also when the daemon refuses one the page did not know),
// and that GitHub is slow (after 8 s, with Stop reading). Below 720 px wide nothing spills sideways. A page in Chinese
// says it in Chinese. Opening Templates fetches the official list again only when it was read more than an hour ago;
// the Refresh button by the search fetches it at once; a fetch that fails keeps the cards, on Templates and at home.
// The home page fetches an old list too, when it opens and on coming back to it, and a template's start form links to the
// newer version beside the one on this computer: in place, with what was typed kept, or in the details when it asks for
// more or the template was changed here.
// The first time Templates opens, on another computer, GitHub's API answers 429: the official cards are there.
//
// - `OA_E2E_SHOTS=<folder>`: Templates with the official marketplace, the add dialog's preview, its failures and a page
//   in Chinese go there.
//
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { fakeGitHub } from './lib/fake-github.mjs';
import { browserOff, removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 90000 };
const BIN = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');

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

/** The environment of one computer, everything under `root`; agent session variables are left out (the person's terminal). */
async function computer(root, agentVariables, github) {
  const c = { root, home: path.join(root, 'home'), types: path.join(root, 'user-types'), installed: path.join(root, 'installed-types'), workspace: path.join(root, 'home-workspace'), cwd: path.join(root, 'cwd') };
  for (const dir of [c.home, c.types, c.installed, c.workspace, c.cwd]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(c.home, 'settings.json'), JSON.stringify({ homeWorkspace: c.workspace }));
  c.port = await freePort();
  const env = { ...process.env };
  for (const name of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_TRUST_PROJECTS', ...agentVariables]) delete env[name];
  Object.assign(env, {
    OPEN_ARTIFACTS_HOME: c.home,
    OPEN_ARTIFACTS_USER_TYPES: c.types,
    OPEN_ARTIFACTS_INSTALLED_TYPES: c.installed,
    OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'servers'),
    OPEN_ARTIFACTS_PORT: String(c.port),
    OPEN_ARTIFACTS_IDLE_MS: '0',
    OPEN_ARTIFACTS_BROWSER: 'none',
    // GitHub is the stand-in: nothing of this suite reaches the real one (the official marketplace is never read).
    OPEN_ARTIFACTS_GITHUB_API: `${github}/api`,
    OPEN_ARTIFACTS_GITHUB_RAW: `${github}/raw`,
    OPEN_ARTIFACTS_GITHUB_GIT: `${github}/git`,
  });
  c.env = env;
  return c;
}

async function startDaemon(c) {
  c.child = spawn(process.execPath, [BIN, 'daemon', 'run', '--port', String(c.port)], { cwd: c.cwd, env: c.env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  c.child.stderr.on('data', chunk => (stderr += chunk));
  const end = Date.now() + 30000;
  for (;;) {
    try {
      c.state = JSON.parse(fs.readFileSync(path.join(c.home, 'daemon.json'), 'utf8'));
      const r = await fetch(`${c.state.url}/api/open-artifacts.types`, { headers: { Authorization: `Bearer ${c.state.token}` } });
      if (r.ok) return;
    } catch {}
    if (c.child.exitCode !== null || Date.now() > end) throw new Error(`the daemon of ${c.root} did not start: ${stderr}`);
    await new Promise(done => setTimeout(done, 100));
  }
}

function stopDaemon(c) {
  if (!c?.child || c.child.exitCode !== null) return Promise.resolve();
  return new Promise(done => {
    c.child.once('exit', done);
    c.child.kill('SIGTERM');
    setTimeout(() => (c.child.kill('SIGKILL'), done()), 5000).unref();
  });
}

/** `open-artifacts …` from source in `c`'s own working folder: its exit code, output and errors. */
const cli = async (c, args, env = {}) => {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [BIN, ...args], { cwd: c.cwd, env: { ...c.env, ...env }, timeout: 60000 });
    return { code: 0, stdout, stderr };
  } catch (e) {
    return { code: e.code, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? '') };
  }
};
const json = run => {
  assert.equal(run.code, 0, run.stderr);
  return JSON.parse(run.stdout);
};

/** A page type to share at `dir`, the `types new` page starter with `extra` in its manifest and `more` at the end of its SKILL.md. */
async function writeEntry(dir, { slug, uid, version = '1.0.0', extra = {}, more = '' }) {
  const { starterFiles } = await import('../packages/daemon/src/type-authoring.ts');
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [file, text] of Object.entries(starterFiles({ id: slug, uid, name: `Team ${slug}`, template: 'page' }))) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), file === 'SKILL.md' ? text + more : text);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'artifact-type.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'artifact-type.json'), `${JSON.stringify({ ...manifest, version, ...extra }, null, 2)}\n`);
}

describe('marketplaces from the command line', () => {
  const ctx = {};

  before(async () => {
    ctx.gh = fakeGitHub();
    ctx.github = await ctx.gh.listen();
    const { agentVariables } = await import('../packages/daemon/src/agent-session.ts');
    ctx.agents = [...agentVariables([path.join(repoRoot, 'packages', 'daemon', 'harnesses')]).keys()];
    ctx.c = await computer(tmpDir('marketplaces'), ctx.agents, ctx.github);
    ctx.market = path.join(ctx.c.root, 'team-market');
    ctx.uid = randomUUID();
    await writeEntry(path.join(ctx.market, 'types', 'memo'), { slug: 'memo', uid: ctx.uid, extra: { summary: 'A one-page team memo.', intents: ['team memo'] } });
    await writeEntry(path.join(ctx.market, 'types', 'retro'), { slug: 'retro', uid: randomUUID(), extra: { summary: 'A sprint retrospective.', intents: ['sprint retrospective'] } });
    fs.writeFileSync(path.join(ctx.market, 'marketplace.json'), JSON.stringify({ schema: 1, name: 'team', title: 'Team kits', entries: [{ source: './types/memo' }, { source: './types/retro' }] }, null, 2));
    await startDaemon(ctx.c);
  });

  after(async () => {
    await stopDaemon(ctx.c);
    await ctx.gh.close();
    removeTmp();
  });

  it('builds the lock of a folder marketplace, adds it, finds its entry and installs it', T, async () => {
    const c = ctx.c;
    let run = await cli(c, ['marketplace', 'build', ctx.market]);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /Wrote .*marketplace\.lock\.json \(2 entries\)/);
    const lock = JSON.parse(fs.readFileSync(path.join(ctx.market, 'marketplace.lock.json'), 'utf8'));
    assert.deepEqual(lock.entries.map(e => e.slug), ['memo', 'retro']);
    assert.ok(lock.entries[0].files.some(f => f.path === 'SKILL.md' && /^[0-9a-f]{64}$/.test(f.sha256)));
    run = await cli(c, ['marketplace', 'build', ctx.market, '--check']);
    assert.equal(run.code, 0, run.stdout + run.stderr);

    // Inside an agent's session, adding one is the person's to do.
    run = await cli(c, ['marketplace', 'add', ctx.market], { CLAUDECODE: '1' });
    assert.notEqual(run.code, 0);
    assert.match(run.stderr, /Adding a marketplace is the person's decision/);

    const added = json(await cli(c, ['marketplace', 'add', ctx.market, '--json']));
    assert.equal(added.marketplace.name, 'team');
    assert.equal(added.marketplace.title, 'Team kits');
    assert.equal(added.entries, 2);
    const listed = await cli(c, ['marketplace', 'list']);
    assert.match(listed.stdout, /^open-artifacts \(official\)\topenartifactsai\/open-artifacts-templates#main\tnot read yet$/m);
    assert.match(listed.stdout, new RegExp(`^team\\t${ctx.market.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\t2 entries`, 'm'));

    const found = json(await cli(c, ['types', 'search', 'memo', '--json']));
    assert.equal(found.entries[0].key, 'memo@team');
    assert.equal(found.entries[0].standing, 'new');
    assert.equal(found.entries[0].summary, 'A one-page team memo.');
    assert.deepEqual(found.unread, ['open-artifacts']);

    const installed = json(await cli(c, ['types', 'install', 'memo@team', '--yes']));
    assert.equal(installed.id, 'memo');
    assert.ok(fs.existsSync(path.join(c.installed, 'memo', 'SKILL.md')));
    const memo = json(await cli(c, ['types', 'list'])).find(t => t.id === 'memo');
    assert.equal(memo.marketplace, 'team');
    assert.match(memo.installedFrom, /^team:memo@[0-9a-f]{12}$/);
    const index = JSON.parse(fs.readFileSync(path.join(c.home, 'types.json'), 'utf8')).types.memo;
    assert.equal(index.marketplace.name, 'team');
    assert.equal(index.digest, lock.entries[0].digest);
  });

  it('says what an update changes before installing it', T, async () => {
    const c = ctx.c;
    await writeEntry(path.join(ctx.market, 'types', 'memo'), {
      slug: 'memo',
      uid: ctx.uid,
      version: '1.1.0',
      extra: { summary: 'A one-page team memo.', intents: ['team memo'], openArtifacts: { network: ['https://api.example.com'] } },
      more: '\nKeep it to one page.\n',
    });
    let run = await cli(c, ['marketplace', 'build', ctx.market, '--check']);
    assert.equal(run.code, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /out of date:\n {2}memo: changed/);
    run = await cli(c, ['marketplace', 'build', ctx.market]);
    assert.equal(run.code, 0, run.stderr);
    run = await cli(c, ['marketplace', 'update', 'team']);
    assert.equal(run.code, 0, run.stderr);

    const found = json(await cli(c, ['types', 'search', 'memo', '--json']));
    assert.equal(found.entries[0].standing, 'update');
    assert.equal(found.entries[0].version, '1.1.0');

    // Without --yes and no terminal: the preview, what changed, and nothing installed.
    run = await cli(c, ['types', 'update', 'memo']);
    assert.notEqual(run.code, 0);
    assert.match(run.stderr, /marketplace: {2}team, .*: entry memo at [0-9a-f]{12}/);
    assert.match(run.stderr, /changes: {6}capabilities unchanged/);
    assert.match(run.stderr, /network \+ https:\/\/api\.example\.com/);
    assert.match(run.stderr, /SKILL\.md changed \(\d+ lines?\):\n(?: {18}.*\n)*? {18}\+ Keep it to one page\./);
    assert.equal(json(await cli(c, ['types', 'list'])).find(t => t.id === 'memo').version, '1.0.0');

    run = await cli(c, ['types', 'update', 'memo', '--yes']);
    assert.equal(run.code, 0, run.stderr);
    assert.equal(json(await cli(c, ['types', 'list'])).find(t => t.id === 'memo').version, '1.1.0');
    assert.equal(json(await cli(c, ['types', 'search', 'memo', '--json'])).entries[0].standing, 'installed');
  });

  it('quickstart names an entry the intent names exactly as available, for the person to install', T, async () => {
    const c = ctx.c;
    const r = await fetch(`${c.state.url}/api/open-artifacts.tools.call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.state.token}` },
      body: JSON.stringify({ name: 'Artifact', arguments: { action: 'quickstart', intent: 'sprint retrospective' }, caller: { harness: 'dsh', session: 'e2e-marketplaces', workspace: c.workspace } }),
    });
    const out = await r.json();
    assert.equal(out.recommended, null, JSON.stringify(out));
    assert.equal(out.available[0].entry, 'retro@team');
    assert.match(out.available_note, /you cannot install it/);
  });

  it('adds a marketplace from GitHub (a stand-in) without a lock and installs one of its entries', T, async () => {
    const c = ctx.c;
    const repo = path.join(c.root, 'acme-repo');
    await writeEntry(path.join(repo, 'kits', 'zine'), { slug: 'zine', uid: randomUUID(), extra: { summary: 'A folded zine.' } });
    // No lock: the daemon lists the entry's files with git/trees and reads its manifest from raw.
    fs.writeFileSync(path.join(repo, 'marketplace.json'), JSON.stringify({ schema: 1, name: 'acme', entries: [{ source: './kits/zine' }] }));
    const commit = ctx.gh.push('acme/kits', repo);
    const added = json(await cli(c, ['marketplace', 'add', 'acme/kits', '--json']));
    assert.equal(added.marketplace.name, 'acme');
    assert.equal(added.marketplace.at, commit);
    assert.equal(added.entries, 1);
    const installed = json(await cli(c, ['types', 'install', 'zine@acme', '--yes']));
    assert.equal(installed.id, 'zine');
    const zine = json(await cli(c, ['types', 'list'])).find(t => t.id === 'zine');
    assert.equal(zine.marketplace, 'acme');
    assert.equal(zine.installedFrom, `acme:zine@${commit}`);
    const paths = ctx.gh.requests.map(r => r.path);
    assert.ok(paths.includes('/api/repos/acme/kits/commits/HEAD'), paths.join('\n'));
    assert.ok(paths.includes(`/api/repos/acme/kits/git/trees/${commit}?recursive=1`), paths.join('\n'));
    assert.ok(paths.includes(`/raw/acme/kits/${commit}/kits/zine/SKILL.md`), paths.join('\n'));
    assert.ok(!paths.some(p => /archive|tarball|zipball/.test(p)), 'never a whole archive of the repository');
    for (const r of ctx.gh.requests) {
      assert.equal(r.headers.cookie, undefined);
      assert.equal(r.headers.authorization, undefined);
    }
    // Removing it keeps what was installed from it.
    const removed = json(await cli(c, ['marketplace', 'remove', 'acme', '--json']));
    assert.deepEqual(removed, { removed: 'acme', installed: ['zine'] });
    assert.ok(fs.existsSync(path.join(c.installed, 'zine')));
  });

  it("the first read of the official marketplace works while GitHub's API answers 403, and so does an install from it", T, async () => {
    const c = ctx.c;
    const commit = await pushOfficial(c, ctx.gh, [{ slug: 'one-pager', base: 'docs', name: 'One-pager' }, { slug: 'talk', base: 'slides', name: 'Talk' }]);
    assert.ok(!fs.existsSync(path.join(c.home, 'marketplaces', 'open-artifacts', 'read.json')), 'never read here');
    const from = ctx.gh.requests.length;
    ctx.gh.limit(403);
    try {
      const updated = json(await cli(c, ['marketplace', 'update', 'open-artifacts', '--json']));
      assert.equal(updated.entries, 2);
      assert.equal(updated.marketplace.at, commit);
      assert.equal(updated.marketplace.error, null);
      const installed = json(await cli(c, ['types', 'install', 'one-pager@open-artifacts', '--yes']));
      assert.equal(installed.id, 'one-pager');
      const type = json(await cli(c, ['types', 'list'])).find(t => t.id === 'one-pager');
      assert.equal(type.installedFrom, `open-artifacts:one-pager@${commit}`);
    } finally {
      ctx.gh.limit(null);
    }
    const asked = ctx.gh.requests.slice(from);
    assert.deepEqual(asked.slice(0, 4).map(r => r.path), [
      `/api/repos/${OFFICIAL_REPO}/commits/main`,
      `/git/${OFFICIAL_REPO}.git/info/refs?service=git-upload-pack`,
      `/raw/${OFFICIAL_REPO}/${commit}/marketplace.json`,
      `/raw/${OFFICIAL_REPO}/${commit}/marketplace.lock.json`,
    ]);
    for (const r of asked) assert.deepEqual([r.headers.cookie, r.headers.authorization], [undefined, undefined]);
  });

  it("an agent's use of an installed official template updates it first; what asks for more, was changed here or is another marketplace's stays", T, async () => {
    const c = ctx.c;
    const uid = randomUUID();
    const version = async id => json(await cli(c, ['types', 'list'])).find(t => t.id === id).version;
    const recap = (v, extra = {}) => ({ slug: 'recap', base: 'docs', name: 'Recap', extra: { uid, version: v, ...extra } });
    await pushOfficial(c, ctx.gh, [recap('1.0.0')]);
    json(await cli(c, ['marketplace', 'update', 'open-artifacts', '--json']));
    json(await cli(c, ['types', 'install', 'recap@open-artifacts', '--yes']));

    await pushOfficial(c, ctx.gh, [recap('1.1.0')]);
    readAgo(c, 59);
    assert.doesNotMatch(notesOf(await publishWith(c, 'recap')), /recap@open-artifacts/);
    assert.equal(await version('recap'), '1.0.0', 'its list was read less than an hour ago');
    readAgo(c, 61);
    assert.match(notesOf(await publishWith(c, 'recap')), /Updated the official template recap@open-artifacts from 1\.0\.0 to 1\.1\.0 before using it/);
    assert.equal(await version('recap'), '1.1.0');

    const site = { openArtifacts: { network: ['https://api.example.com'] } };
    await pushOfficial(c, ctx.gh, [recap('1.2.0', site)]);
    readAgo(c, 61);
    assert.match(notesOf(await publishWith(c, 'recap')), /newer version \(1\.2\.0\).*asks for more than the installed one \(https:\/\/api\.example\.com\)/);
    assert.equal(await version('recap'), '1.1.0');
    assert.equal((await cli(c, ['types', 'update', 'recap', '--yes'])).code, 0);
    assert.equal(await version('recap'), '1.2.0');

    await pushOfficial(c, ctx.gh, [recap('1.3.0', site)]);
    fs.appendFileSync(path.join(c.installed, 'recap', 'SKILL.md'), '\nMy own rule.\n');
    readAgo(c, 61);
    assert.match(notesOf(await publishWith(c, 'recap')), /newer version \(1\.3\.0\).*its files were changed on this computer/);
    assert.match(fs.readFileSync(path.join(c.installed, 'recap', 'SKILL.md'), 'utf8'), /My own rule\./);

    const crew = path.join(c.root, 'crew-market');
    const briefUid = randomUUID();
    const brief = v => writeMarket(crew, { name: 'crew', title: 'Crew', entries: [{ slug: 'brief', base: 'docs', name: 'Brief', extra: { uid: briefUid, version: v } }] });
    brief('1.0.0');
    json(await cli(c, ['marketplace', 'add', crew, '--json']));
    json(await cli(c, ['types', 'install', 'brief@crew', '--yes']));
    brief('2.0.0');
    json(await cli(c, ['marketplace', 'update', 'crew', '--json']));
    assert.equal(json(await cli(c, ['types', 'search', 'brief', '--json'])).entries[0].standing, 'update');
    await publishWith(c, 'brief');
    assert.equal(await version('brief'), '1.0.0');
  });

  it("the first list comes from our website's copy when GitHub gives none, and installs are checked by its lock", T, async () => {
    const NOBODY = 'http://127.0.0.1:9';
    const c = await computer(tmpDir('marketplaces-copy'), ctx.agents, ctx.github);
    const commit = await pushOfficial(c, ctx.gh, [{ slug: 'one-pager', base: 'docs', name: 'One-pager' }, { slug: 'talk', base: 'slides', name: 'Talk' }]);
    const dir = path.join(c.root, 'repos', 'official-locked');
    const read = file => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const copy = JSON.stringify({ schema: 1, repo: OFFICIAL_REPO, commit, index: read('marketplace.json'), lock: read('marketplace.lock.json') });
    const asked = [];
    const site = http.createServer((req, res) => {
      asked.push(req.url);
      if (req.url === '/templates/official.json') return void res.end(copy);
      res.writeHead(404).end();
    });
    await new Promise(done => site.listen(0, '127.0.0.1', done));
    // GitHub says no commit; its raw files are there.
    Object.assign(c.env, { OPEN_ARTIFACTS_GITHUB_API: NOBODY, OPEN_ARTIFACTS_GITHUB_GIT: NOBODY, OPEN_ARTIFACTS_OFFICIAL_SITE_URL: `http://127.0.0.1:${site.address().port}` });
    try {
      await startDaemon(c);
      const updated = await cli(c, ['marketplace', 'update', 'open-artifacts']);
      assert.equal(updated.code, 0, updated.stderr);
      assert.match(updated.stderr, /note: GitHub did not give the list: .* This is the copy 127\.0\.0\.1:\d+ has\./);
      const listed = await cli(c, ['marketplace', 'list']);
      assert.match(listed.stdout, /^open-artifacts \(official\)\t\S+\t2 entries/m);
      json(await cli(c, ['types', 'install', 'one-pager@open-artifacts', '--yes']));
      const type = json(await cli(c, ['types', 'list'])).find(t => t.id === 'one-pager');
      assert.equal(type.installedFrom, `open-artifacts:one-pager@${commit}`);
      // Read once: from now on a failure keeps this list, and the site is not asked again.
      const again = await cli(c, ['marketplace', 'update', 'open-artifacts']);
      assert.notEqual(again.code, 0);
      assert.match(json(await cli(c, ['types', 'search', 'talk', '--json'])).entries[0].key, /^talk@open-artifacts$/);
      assert.equal(asked.filter(p => p === '/templates/official.json').length, 1, asked.join('\n'));
    } finally {
      await stopDaemon(c);
      site.closeAllConnections();
      await new Promise(done => site.close(done));
    }
  });
});

/** Says the official list was last read `minutes` ago on the computer `c`. */
function readAgo(c, minutes) {
  for (const name of ['state.json', 'read.json']) {
    const file = path.join(c.home, 'marketplaces', 'open-artifacts', name);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), readAt: new Date(Date.now() - minutes * 60000).toISOString() }));
  }
}

/** What an agent's Artifact call answers on the computer `c`. */
async function artifactCall(c, args) {
  const r = await fetch(`${c.state.url}/api/open-artifacts.tools.call`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.state.token}` },
    body: JSON.stringify({ name: 'Artifact', arguments: args, caller: { harness: 'dsh', session: 'e2e-marketplaces', workspace: c.workspace } }),
  });
  const out = await r.json();
  assert.equal(r.status, 200, JSON.stringify(out));
  return out;
}
const publishWith = (c, type) => artifactCall(c, { action: 'publish', type_url: `open-artifacts://type/${type}`, title: 'E2E', open: 'never' });
const notesOf = out => (out.notes ?? []).join('\n');

/** A template on `base` at `dir`: its manifest (with `extra`) and its SKILL.md. */
function writeTemplate(dir, { slug, base, name, extra = {} }) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const description = `${name}: a template for ${base} artifacts.`;
  const manifest = { slug, uid: randomUUID(), name, title: name, description, summary: `${name}, in one line.`, version: '1.0.0', skill: 'SKILL.md', base, intents: [slug], when: `The person asks for a ${name.toLowerCase()}.`, engines: { openArtifacts: '>=1' }, ...extra };
  fs.writeFileSync(path.join(dir, 'artifact-type.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${slug}\ndescription: >-\n  ${description}\n---\n\n# ${name}\n\nA template on ${base}: only what it adds.\n`);
}

/** A marketplace at `dir` (its marketplace.json, with `more`) listing the templates `entries` (`{slug, base, name, extra}`). */
function writeMarket(dir, { name, title, entries, more = {} }) {
  for (const entry of entries) writeTemplate(path.join(dir, 'types', entry.slug), entry);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'marketplace.json'), JSON.stringify({ schema: 1, name, title, entries: entries.map(e => ({ source: `./types/${e.slug}` })), ...more }, null, 2));
}

const OFFICIAL_REPO = 'openartifactsai/open-artifacts-templates';

/** Publishes the official marketplace listing `entries`, with its lock (built on the computer `c`); its commit. */
async function pushOfficial(c, gh, entries) {
  const dir = path.join(c.root, 'repos', 'official-locked');
  writeMarket(dir, { name: 'open-artifacts', title: 'Open Artifacts', entries });
  const built = await cli(c, ['marketplace', 'build', dir]);
  assert.equal(built.code, 0, built.stdout + built.stderr);
  return gh.push(OFFICIAL_REPO, dir);
}

describe('marketplaces on the home page', { skip: browserOff || !findChrome() ? 'no browser (E2E_BROWSER=0 or no Chrome)' : !fs.existsSync(path.join(repoRoot, 'dist', 'daemon', 'home', 'library', 'index.html')) ? 'the home page is not built (npm run build)' : false }, () => {
  const ctx = {};
  const shots = screenshots();
  // A read that fails answers an error status: expected, and said on the page.
  const IGNORE = [/favicon\.ico/, /HTTP (403|404): .*open-artifacts\.marketplaces\.add/, /HTTP 409: .*open-artifacts\.marketplaces\.add/];
  const card = key => `[data-gallery-card=${JSON.stringify(key)}]`;
  const chip = id => `[data-testid=gallery-chip][data-source=${JSON.stringify(id)}]`;
  const SOURCE = '[data-testid=gallery-source]';
  const sourceIs = id => `document.querySelector('${SOURCE}')?.dataset.source === ${JSON.stringify(id)}`;
  const CHIPS = "[...document.querySelectorAll('[data-testid=gallery-chip]')].map(c => [c.dataset.source, Number(c.dataset.count)])";
  const text = (page, selector) => page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? null`);
  const settings = () => JSON.parse(fs.readFileSync(path.join(ctx.c.home, 'settings.json'), 'utf8'));
  /** A real click in the middle of the element `selector`, once it is there and has stopped moving. */
  const clickOn = async (page, selector) => {
    assert.ok(await page.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, 15000), `nothing matches ${selector}`);
    const at = await page.evaluate(`(async () => {
      const e = document.querySelector(${JSON.stringify(selector)});
      e.scrollIntoView({ block: 'center' });
      const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      let last = null;
      for (let i = 0; i < 20; i++) {
        await frame();
        const r = e.getBoundingClientRect();
        const now = [r.x + r.width / 2, r.y + r.height / 2];
        if (last && last[0] === now[0] && last[1] === now[1]) return now;
        last = now;
      }
      return last;
    })()`);
    await page.click(...at);
  };
  /** Picks a source in the sources' menu. */
  const pick = async (page, id) => {
    await clickOn(page, SOURCE);
    await clickOn(page, chip(id));
    assert.ok(await page.waitFor(`${sourceIs(id)} && !document.querySelector('[role=menu]')`, 5000), `${id} is not the source picked`);
  };
  /** What the sources' menu has: each one's id and count. */
  const sources = async (page) => {
    await clickOn(page, SOURCE);
    assert.ok(await page.waitFor("!!document.querySelector('[data-testid=gallery-chips]')", 5000), 'the sources did not open');
    const listed = await page.evaluate(CHIPS);
    await page.press('Escape');
    assert.ok(await page.waitFor("!document.querySelector('[role=menu]')", 5000), 'the sources did not close');
    return listed;
  };
  /** Types `value` in place of what the field `selector` holds. */
  const fill = async (page, selector, value) => {
    await clickOn(page, selector);
    await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).select()`);
    await page.type(value);
  };
  const state = page => page.evaluate("document.querySelector('[data-testid=market-add]')?.dataset.state ?? null");
  /** Opens the add dialog, reads `address`, and waits until it has been read (well or not). */
  const read = async (page, address) => {
    if (!(await page.evaluate("!!document.querySelector('[data-testid=gallery-add-dialog]')"))) await clickOn(page, '[data-testid=market-add-open]');
    await fill(page, '[data-testid=market-add-source]', address);
    await clickOn(page, '[data-testid=market-add-read]');
    assert.ok(await page.waitFor("!['idle', 'reading'].includes(document.querySelector('[data-testid=market-add]')?.dataset.state)", 20000), `${address} was not read: ${await text(page, '[data-testid=gallery-add-dialog]')}`);
    return state(page);
  };
  const submitOff = page => page.evaluate("document.querySelector('[data-testid=market-add-submit]').disabled");
  const open = (browser = ctx.browser) => browser.load(`${ctx.c.state.url}/#templates`, { ready: `!!document.querySelector('${card('one-pager@open-artifacts')}')`, ignore: IGNORE });

  before(async () => {
    ctx.gh = fakeGitHub();
    ctx.github = await ctx.gh.listen();
    const { agentVariables } = await import('../packages/daemon/src/agent-session.ts');
    ctx.agents = [...agentVariables([path.join(repoRoot, 'packages', 'daemon', 'harnesses')]).keys()];
    ctx.c = await computer(tmpDir('marketplaces-page'), ctx.agents, ctx.github);
    ctx.c.env.OPEN_ARTIFACTS_OFFICIAL_SITE_URL = `http://127.0.0.1:${await freePort()}`;
    const repo = name => path.join(ctx.c.root, 'repos', name);
    // The official marketplace (in the settings by default) and the third parties' repositories.
    writeMarket(repo('official'), { name: 'open-artifacts', title: 'Open Artifacts', entries: [{ slug: 'one-pager', base: 'docs', name: 'One-pager' }, { slug: 'talk', base: 'slides', name: 'Talk' }] });
    ctx.gh.push(OFFICIAL_REPO, repo('official'));
    writeMarket(repo('awesome'), {
      name: 'awesome',
      title: 'Awesome Templates',
      entries: [
        { slug: 'weekly', base: 'docs', name: 'Weekly report' },
        { slug: 'okr', base: 'data', name: 'OKR board', extra: { openArtifacts: { network: ['https://api.github.com'] } } },
      ],
      more: { description: 'Weekly reports and OKR boards.', owner: { name: 'Jim' } },
    });
    ctx.awesomeAt = ctx.gh.push('jim/awesome-templates', repo('awesome'));
    writeMarket(repo('lee'), { name: 'awesome', title: 'Lee’s templates', entries: [{ slug: 'retro', base: 'docs', name: 'Retro' }], more: { owner: { name: 'Lee' } } });
    ctx.gh.push('lee/awesome', repo('lee'));
    // Its marketplace.json in a folder, not at the top.
    writeMarket(path.join(repo('kits'), 'templates'), { name: 'kits', title: 'Kits', entries: [{ slug: 'zine', base: 'docs', name: 'Zine' }] });
    fs.writeFileSync(path.join(repo('kits'), 'README.md'), '# Kits\n');
    ctx.gh.push('jim/kits', repo('kits'));
    writeMarket(repo('posters'), { name: 'posters', title: '海报模板', entries: [{ slug: 'poster', base: 'design', name: 'Poster', extra: { i18n: { 'zh-CN': { name: '海报' } } } }], more: { owner: { name: 'Ann' }, description: '活动海报。' } });
    ctx.gh.push('ann/posters', repo('posters'));
    ctx.gh.push('jim/slow', repo('posters'));
    ctx.gh.slow('jim/slow', 11000);
    // A folder marketplace that takes the name `kits` while the page is not looking.
    writeMarket(repo('local-kits'), { name: 'kits', title: 'Local kits', entries: [{ slug: 'memo', base: 'docs', name: 'Memo' }] });
    ctx.localKits = repo('local-kits');
    await startDaemon(ctx.c);
    ctx.browser = await launch({ width: 1200, height: 900 });
  });

  after(async () => {
    await ctx.browser?.close();
    await stopDaemon(ctx.c);
    await ctx.gh.close();
    removeTmp();
  });

  it('Templates: a menu of the sources, each with its count, the official one as Official; its row has no Remove', T, async () => {
    const page = await open();
    try {
      assert.ok(await page.waitFor(`!!document.querySelector('${card('talk@open-artifacts')}')`, 20000));
      assert.deepEqual(await sources(page), [['all', 2], ['market:open-artifacts', 2], ['installed', 0]]);
      await clickOn(page, SOURCE);
      assert.equal(await text(page, chip('market:open-artifacts')), 'Official2', 'named Official, not by its title');
      assert.equal(await page.evaluate(`document.querySelector('${chip('market:open-artifacts')}').dataset.kind`), 'official');
      await clickOn(page, chip('market:open-artifacts'));
      assert.ok(await page.waitFor(sourceIs('market:open-artifacts'), 5000));
      assert.equal(await page.evaluate('document.querySelectorAll("[data-gallery-card]").length'), 2);
      // Its row: Official, where it is, how many and when read; Refresh, and no Remove.
      const row = '[data-testid=market-row][data-gallery-market-row=open-artifacts]';
      assert.ok(await page.waitFor(`!!document.querySelector('${row}')`, 10000));
      assert.equal(await text(page, `${row} [data-testid=template-official]`), 'Official');
      assert.match(await text(page, `${row} [data-testid=market-row-line]`), /^openartifactsai\/open-artifacts-templates#main · 2 templates · read (just now|now|\d+ seconds? ago)$/);
      assert.equal(await page.evaluate(`!!document.querySelector('${row} [data-testid=gallery-market-refresh]')`), true);
      assert.equal(await page.evaluate(`!!document.querySelector('${row} [data-testid=gallery-market-remove]')`), false, 'no Remove for the official marketplace');
      await shots(page, 'marketplaces-official.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('Add marketplace reads a GitHub address and shows what it would add; nothing is added until Add marketplace', T, async () => {
    const page = await open();
    try {
      await clickOn(page, '[data-testid=market-add-open]');
      assert.ok(await page.waitFor("document.activeElement?.dataset.testid === 'market-add-source'", 5000), 'the address has no focus');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-source]').placeholder"), 'https://github.com/owner/repo');
      assert.equal(await read(page, 'https://github.com/jim/awesome-templates'), 'preview');
      assert.equal(await text(page, '[data-testid=market-add-title]'), 'Awesome Templates');
      assert.equal(await text(page, '[data-testid=market-add-preview] .oa-gthird'), 'Third-party');
      assert.equal(await text(page, '[data-testid=market-add-from]'), `Says it’s by Jim · jim/awesome-templates · default branch, commit ${ctx.awesomeAt.slice(0, 7)}`);
      assert.equal(await text(page, '[data-testid=market-add-about]'), '“Weekly reports and OKR boards.”');
      assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-testid=market-add-entries] li')].map(li => [li.dataset.entry, li.textContent])"), [
        ['weekly@awesome', 'Weekly reportBased on Docs · No network access'],
        ['okr@awesome', 'OKR boardBased on Data · Reaches api.github.com'],
      ]);
      assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-name]').value"), 'awesome');
      assert.equal(await text(page, '[data-testid=market-add-key]'), 'You’d install one as weekly@awesome. The name is used on this computer only.');
      assert.match(await text(page, '[data-testid=market-add-unreviewed]'), /Open Artifacts hasn’t reviewed them\. Adding a marketplace installs nothing/);
      assert.equal(await submitOff(page), false);
      assert.equal(settings().marketplaces?.awesome, undefined, 'reading it added nothing');
      await shots(page, 'marketplaces-add-preview.png');
      await clickOn(page, '[data-testid=market-add-submit]');
      assert.ok(await page.waitFor("!document.querySelector('[data-testid=gallery-add-dialog]')", 20000), `not added: ${await text(page, '[data-testid=gallery-add-dialog]')}`);
      assert.deepEqual(settings().marketplaces.awesome.source, { source: 'github', repo: 'jim/awesome-templates' });
      // It is the source picked, with its cards; the counts take it in; its row is a third party's, with Remove.
      assert.ok(await page.waitFor(`${sourceIs('market:awesome')}`, 10000), 'it is not the source picked');
      assert.ok(await page.waitFor(`!!document.querySelector('${card('weekly@awesome')}') && !!document.querySelector('${card('okr@awesome')}')`, 20000), 'its cards are not shown');
      assert.equal(await page.evaluate('document.querySelectorAll("[data-gallery-card]").length'), 2);
      assert.deepEqual(await sources(page), [['all', 4], ['market:open-artifacts', 2], ['installed', 0], ['market:awesome', 2]]);
      assert.equal(await text(page, SOURCE), 'Awesome Templates');
      const row = '[data-gallery-market-row=awesome]';
      assert.equal(await text(page, `${row} [data-testid=market-row-third-party]`), 'Third-party');
      assert.match(await text(page, `${row} [data-testid=market-row-line]`), /^jim\/awesome-templates · 2 templates · read /);
      assert.equal(await page.evaluate(`!!document.querySelector('${row} [data-testid=gallery-market-remove]')`), true);
      await shots(page, 'marketplaces-added.png');
      for (const r of ctx.gh.requests) assert.deepEqual([r.headers.cookie, r.headers.authorization], [undefined, undefined], 'no credentials sent to GitHub');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('says why it cannot add one: no marketplace.json there, no such repository, not allowed here, added already', T, async () => {
    const page = await open();
    try {
      // No marketplace.json at the top: the folder to try, which reads.
      assert.equal(await read(page, 'jim/kits'), 'no_index');
      assert.equal(await text(page, '[data-testid=market-add-state]'), 'There’s no marketplace.json at the top of this repository. If its templates are in a folder, add the folder to the address, for example jim/kits/templates.');
      assert.equal(await text(page, '[data-testid=market-add-state] b'), 'jim/kits/templates');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-source]').getAttribute('aria-invalid')"), 'true');
      assert.equal(await submitOff(page), true);
      assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-source]').value"), 'jim/kits', 'the address stays, to be changed');
      await shots(page, 'marketplaces-no-index.png');
      assert.equal(await read(page, 'jim/kits/templates'), 'preview');
      assert.equal(await text(page, '[data-testid=market-add-title]'), 'Kits');
      // No such repository (or a private one): a private template installs from its file, in Settings → Types.
      assert.equal(await read(page, 'acme/internal-kit'), 'no_source');
      assert.equal(await text(page, '[data-testid=market-add-state]'), 'Couldn’t read acme/internal-kit: the repository isn’t there, or it isn’t public. Only public repositories can be added; a private template can be exported as a .zip file and installed in Settings → Types.');
      assert.equal(await page.evaluate("!!document.querySelector('[data-testid=market-add-preview]')"), false);
      await shots(page, 'marketplaces-no-source.png');
      await clickOn(page, '[data-testid=market-add-settings]');
      assert.ok(await page.waitFor("!document.querySelector('[data-testid=gallery-add-dialog]') && !!document.querySelector('[data-testid=install-type]')", 10000), 'Settings → Types did not open');
      await page.evaluate("location.hash = '#templates'");
      assert.ok(await page.waitFor(`!!document.querySelector('${card('one-pager@open-artifacts')}')`, 10000));
      // Not allowed by this computer's settings: said plainly, with the daemon's words naming what is.
      const before = fs.readFileSync(path.join(ctx.c.home, 'settings.json'), 'utf8');
      fs.writeFileSync(path.join(ctx.c.home, 'settings.json'), JSON.stringify({ ...JSON.parse(before), allowedMarketplaces: [OFFICIAL_REPO, 'jim/awesome-templates'] }));
      try {
        assert.equal(await read(page, 'lee/awesome'), 'not_granted');
        assert.match(await text(page, '[data-testid=market-add-state]'), /^This computer’s settings allow adding only certain marketplaces, and this isn’t one of them\. If you need it, ask whoever manages this computer to add it to the allowed list\./);
        assert.match(await text(page, '[data-testid=market-add-detail]'), new RegExp(`allowedMarketplaces \\(${OFFICIAL_REPO}, jim/awesome-templates\\): lee/awesome is not one`));
        assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-state]').dataset.tone"), 'neutral');
        assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-source]').getAttribute('aria-invalid')"), null, 'nothing wrong with the address');
        await shots(page, 'marketplaces-not-granted.png');
      } finally {
        fs.writeFileSync(path.join(ctx.c.home, 'settings.json'), before);
      }
      // Added already: how many it has, and Show it goes to its chip.
      assert.equal(await read(page, `https://github.com/${OFFICIAL_REPO}/tree/main`), 'added');
      assert.equal(await text(page, '[data-testid=market-add-state] .oa-gadd-alert-text'), 'This marketplace is added already, as open-artifacts, with 2 templates.');
      assert.equal(await submitOff(page), true);
      await shots(page, 'marketplaces-added-already.png');
      await clickOn(page, '[data-testid=market-add-show]');
      assert.ok(await page.waitFor(`!document.querySelector('[data-testid=gallery-add-dialog]') && ${sourceIs('market:open-artifacts')}`, 10000), 'Show it did not pick it');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('a name taken: which source has it and a free one to use, also when the daemon refuses one the page did not know', T, async () => {
    const page = await open();
    try {
      assert.ok(await page.waitFor(`!!document.querySelector('[data-gallery-market-row=awesome]')`, 10000), 'the marketplace added before is not here');
      // Lee's is also called awesome: a free name is filled in, and said why.
      assert.equal(await read(page, 'lee/awesome'), 'preview');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-name]').value"), 'awesome-lee');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-state]').dataset.state"), 'name-suggested');
      assert.equal(await text(page, '[data-testid=market-add-state]'), 'It calls itself awesome, but a marketplace here has that name (from jim/awesome-templates), so awesome-lee is filled in. You can change it.');
      // Its own name: refused here, with the free one to pick.
      await fill(page, '[data-testid=market-add-name]', 'awesome');
      assert.ok(await page.waitFor("document.querySelector('[data-testid=market-add-state]')?.dataset.state === 'name-taken'", 5000));
      assert.equal(await text(page, '[data-testid=market-add-state]'), 'There’s a marketplace called awesome already (from jim/awesome-templates). Pick another name, such as awesome-lee.');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-name]').getAttribute('aria-invalid')"), 'true');
      assert.equal(await submitOff(page), true);
      await shots(page, 'marketplaces-name-taken.png');
      await clickOn(page, '[data-testid=market-add-suggestion]');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-name]').value"), 'awesome-lee');
      assert.equal(await submitOff(page), false);
      await clickOn(page, '[data-testid=market-add-submit]');
      assert.ok(await page.waitFor(`!document.querySelector('[data-testid=gallery-add-dialog]') && ${sourceIs('market:awesome-lee')}`, 20000), `not added: ${await text(page, '[data-testid=gallery-add-dialog]')}`);
      assert.ok(await page.waitFor(`!!document.querySelector('${card('retro@awesome-lee')}')`, 20000));
      assert.deepEqual(settings().marketplaces['awesome-lee'].source, { source: 'github', repo: 'lee/awesome' });
      assert.equal(await text(page, SOURCE), 'Lee’s templates');
      assert.equal(new Map(await sources(page)).get('market:awesome-lee'), 1);

      // The daemon refuses a name the page did not know was taken: said the same way, and the list is read again.
      assert.equal(await read(page, 'jim/kits/templates'), 'preview');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-name]').value"), 'kits');
      const r = await fetch(`${ctx.c.state.url}/api/open-artifacts.marketplaces.add`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${ctx.c.state.token}` },
        body: JSON.stringify({ source: ctx.localKits }),
      });
      assert.ok(r.ok, await r.text());
      await clickOn(page, '[data-testid=market-add-submit]');
      assert.ok(await page.waitFor("document.querySelector('[data-testid=market-add-state]')?.dataset.state === 'name-taken'", 20000), `not refused: ${await text(page, '[data-testid=gallery-add-dialog]')}`);
      assert.ok(await page.waitFor(`document.querySelector('[data-testid=market-add-state]')?.textContent === ${JSON.stringify(`There’s a marketplace called kits already (from ${ctx.localKits}). Pick another name, such as kits-jim.`)}`, 10000), await text(page, '[data-testid=market-add-state]'));
      assert.equal(settings().marketplaces.kits.source.path, ctx.localKits, 'the other one stays');
      await clickOn(page, '[data-testid=market-add-suggestion]');
      await clickOn(page, '[data-testid=market-add-submit]');
      assert.ok(await page.waitFor(`${sourceIs('market:kits-jim')}`, 20000), `not added: ${await text(page, '[data-testid=gallery-add-dialog]')}`);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('a slow read says so after 8 seconds and can be stopped', T, async () => {
    const page = await open();
    try {
      await clickOn(page, '[data-testid=market-add-open]');
      await fill(page, '[data-testid=market-add-source]', 'jim/slow');
      await clickOn(page, '[data-testid=market-add-read]');
      assert.ok(await page.waitFor("document.querySelector('[data-testid=market-add-state]')?.dataset.state === 'reading'", 5000));
      assert.equal(await text(page, '[data-testid=market-add-state] .oa-set-loading'), 'Reading the template list of jim/slow from GitHub…');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-read]').disabled"), true);
      assert.ok(await page.waitFor("document.querySelector('[data-testid=market-add-state]')?.dataset.state === 'slow'", 12000), 'not said to be slow');
      assert.match(await text(page, '[data-testid=market-add-state] .oa-gadd-slow'), /^GitHub is slow to answer\. Still waiting\.Stop reading$/);
      await shots(page, 'marketplaces-slow.png');
      await clickOn(page, '[data-testid=market-add-stop]');
      assert.equal(await state(page), 'idle');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=market-add-read]').disabled"), false);
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('below 720 px wide nothing spills sideways: the menu of sources, the rows and the add dialog fit', T, async () => {
    const page = await open();
    try {
      await page.cdp('Emulation.setDeviceMetricsOverride', { width: 600, height: 900, deviceScaleFactor: 1, mobile: false });
      assert.ok(await page.waitFor("!!document.querySelector('[data-gallery-market-row=kits-jim]')", 20000));
      const spill = () => page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth");
      assert.equal(await spill(), 0, 'the page scrolls sideways');
      const inside = sel => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(sel)})].every(e => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= document.documentElement.clientWidth + 0.5; })`);
      await clickOn(page, SOURCE);
      assert.ok(await page.waitFor(`!!document.querySelector('${chip('market:kits-jim')}')`, 5000));
      assert.equal(await inside('[data-testid=gallery-chip]'), true, 'a source is out of sight');
      await page.press('Escape');
      assert.equal(await inside('[data-testid=market-row] .oa-set-btn'), true, 'a row’s button is out of sight');
      await page.evaluate("document.querySelector('[data-testid=gallery-markets]').scrollIntoView({ block: 'center' })");
      await shots(page, 'marketplaces-narrow.png');
      assert.equal(await read(page, 'ann/posters'), 'preview');
      assert.equal(await spill(), 0);
      assert.equal(await inside('[data-testid=gallery-add-dialog] input, [data-testid=gallery-add-dialog] button'), true, 'part of the dialog is out of sight');
      await shots(page, 'marketplaces-narrow-add.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it('a page in Chinese says it in Chinese', T, async () => {
    const zh = await launch({ width: 1200, height: 900, args: ['--lang=zh-CN', '--accept-lang=zh-CN'] });
    try {
      const page = await open(zh);
      assert.ok(await page.waitFor("!!document.querySelector('[data-gallery-market-row=kits-jim]')", 20000));
      await clickOn(page, SOURCE);
      assert.ok(await page.waitFor("!!document.querySelector('[data-testid=gallery-chips]')", 5000));
      assert.deepEqual(await page.evaluate("[...document.querySelectorAll('[data-testid=gallery-chip] .oa-gsources-label')].slice(0, 3).map(e => e.textContent)"), ['全部来源', '官方', '已安装']);
      await page.press('Escape');
      assert.equal(await page.evaluate("document.querySelector('[data-testid=gallery-search]').placeholder"), '搜索模板：翻译、周报、幻灯片…');
      assert.equal(await text(page, '[data-gallery-market-row=awesome] [data-testid=market-row-third-party]'), '第三方');
      assert.equal(await text(page, '[data-testid=gallery-add-market]'), '用仓库地址添加市场');
      await shots(page, 'marketplaces-zh.png');
      assert.equal(await read(page, 'ann/posters'), 'preview');
      assert.equal(await text(page, '[data-testid=gallery-add-dialog] h2'), '添加模板市场');
      assert.match(await text(page, '[data-testid=market-add-from]'), /^发布者自称 Ann · ann\/posters · 默认分支，提交 [0-9a-f]{7}$/);
      assert.equal(await page.evaluate("[...document.querySelectorAll('[data-testid=market-add-entries] li')].map(li => li.textContent).join()"), '海报基于设计 · 不联网');
      assert.equal(await text(page, '[data-testid=market-add-key]'), '安装时写 poster@posters。名字只在这台电脑上用。');
      await shots(page, 'marketplaces-zh-preview.png');
      assert.equal(await read(page, 'acme/internal-kit'), 'no_source');
      assert.equal(await text(page, '[data-testid=market-add-state]'), '读不到 acme/internal-kit：仓库不存在，或者不是公开的。只能添加公开仓库；私有的模板可以导出成 .zip 文件，在「设置 → 类型」里安装。');
      assert.equal(await read(page, 'jim/awesome-templates'), 'added');
      assert.equal(await text(page, '[data-testid=market-add-state]'), '已经添加过这个市场，名字是 awesome，有 2 个模板。去看看');
      await shots(page, 'marketplaces-zh-added.png');
      assert.deepEqual(page.problems, []);
      await page.close();
    } finally {
      await zh.close();
    }
  });

  it('opening Templates reads an hour-old official list again; Refresh reads it at once; a failed read keeps the cards', T, async () => {
    const OFFICIAL = [{ slug: 'one-pager', base: 'docs', name: 'One-pager' }, { slug: 'talk', base: 'slides', name: 'Talk' }];
    /** The official repository's next commit, listing `more` besides its first two templates. */
    const publish = (...more) => {
      const dir = path.join(ctx.c.root, 'repos', `official-${more.length}`);
      writeMarket(dir, { name: 'open-artifacts', title: 'Open Artifacts', entries: [...OFFICIAL, ...more] });
      ctx.gh.push(OFFICIAL_REPO, dir);
    };
    const asked = () => ctx.gh.requests.filter(r => r.path.startsWith(`/api/repos/${OFFICIAL_REPO}/commits/`)).length;
    const settled = "document.querySelector('[data-testid=gallery-refresh]')?.disabled === false";
    const has = key => `!!document.querySelector('${card(key)}')`;
    const explainer = { slug: 'explainer', base: 'motion', name: 'Explainer' };

    publish(explainer);
    readAgo(ctx.c, 50);
    const before = asked();
    let page = await open();
    try {
      assert.ok(await page.waitFor(settled, 20000));
      assert.equal(await page.evaluate(has('explainer@open-artifacts')), false, 'read less than an hour ago: not read again');
      assert.equal(asked(), before);
    } finally {
      await page.close();
    }

    readAgo(ctx.c, 61);
    page = await open();
    try {
      assert.ok(await page.waitFor(has('explainer@open-artifacts'), 20000), 'an hour-old list is read again by itself');
      assert.ok(await page.waitFor(settled, 20000));
      assert.equal(asked(), before + 1);

      publish(explainer, { slug: 'recap', base: 'slides', name: 'Recap' });
      assert.equal(await page.evaluate(has('recap@open-artifacts')), false);
      await shots(page, 'marketplaces-refresh.png');
      await clickOn(page, '[data-testid=gallery-refresh]');
      assert.ok(await page.waitFor(has('recap@open-artifacts'), 20000), 'Refresh reads it at once');
      assert.ok(await page.waitFor(settled, 20000));
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }

    // What the repository holds now cannot be read.
    const broken = path.join(ctx.c.root, 'repos', 'official-broken');
    fs.mkdirSync(broken, { recursive: true });
    fs.writeFileSync(path.join(broken, 'marketplace.json'), '{');
    ctx.gh.push(OFFICIAL_REPO, broken);
    readAgo(ctx.c, 61);
    page = await open();
    try {
      const line = '[data-gallery-market-row=open-artifacts] [data-testid=market-row-line]';
      assert.ok(await page.waitFor(`document.querySelector('${line}')?.dataset.tone === 'danger'`, 20000), 'the failed read is said on its row');
      assert.equal(await page.evaluate(has('recap@open-artifacts')), true, 'the cards read before stay');
    } finally {
      await page.close();
    }
    const home = await ctx.browser.load(`${ctx.c.state.url}/`, { ready: `!!document.querySelector('[data-testid=home-templates] ${card('one-pager@open-artifacts')}')`, ignore: IGNORE });
    await home.close();
  });

  it('the home page reads an old official list again, on opening and on coming back; the start form updates the template by its link', T, async () => {
    const uid = randomUUID();
    const c = ctx.c;
    const topic = { id: 'topic', label: 'Topic', type: 'text' };
    const site = { openArtifacts: { network: ['https://api.example.com'] } };
    const others = [];
    const publish = async (extra, ...more) => {
      others.push(...more);
      await pushOfficial(c, ctx.gh, [{ slug: 'recap', base: 'docs', name: 'Recap', extra: { uid, inputs: [topic], ...extra } }, ...others]);
    };
    const shelf = key => `!!document.querySelector('[data-testid=home-templates] ${card(key)}')`;
    const here = () => JSON.parse(fs.readFileSync(path.join(c.installed, 'recap', 'artifact-type.json'), 'utf8')).version;
    const FORM = '[data-testid=start-dialog]';
    const DETAIL = '[data-testid=gallery-detail]';
    /** The home page, once it lists `key`, with Recap's start form open. */
    const openForm = async key => {
      const page = await ctx.browser.load(`${c.state.url}/`, { ready: shelf('recap@open-artifacts'), ignore: IGNORE });
      assert.ok(await page.waitFor(shelf(key), 20000), 'the home page reads an hour-old list again');
      await clickOn(page, `[data-testid=home-templates] ${card('recap@open-artifacts')}`);
      assert.ok(await page.waitFor(`!!document.querySelector('${FORM} [data-testid=template-version]')`, 10000), 'the start form did not open');
      return page;
    };
    await publish({ version: '1.0.0' });
    json(await cli(c, ['marketplace', 'update', 'open-artifacts', '--json']));
    json(await cli(c, ['types', 'install', 'recap@open-artifacts', '--yes']));

    // Nothing more asked: updated in place, the form now the new version's, with what was typed.
    await publish({ version: '1.1.0', inputs: [topic, { id: 'audience', label: 'Audience', type: 'text' }] }, { slug: 'minutes', base: 'docs', name: 'Minutes' });
    readAgo(c, 61);
    let page = await openForm('minutes@open-artifacts');
    try {
      assert.equal(await text(page, `${FORM} [data-testid=template-version]`), '1.0.0');
      assert.equal(await text(page, `${FORM} [data-testid=template-update]`), 'Update to 1.1.0');
      await fill(page, `${FORM} [data-input=topic]`, 'Rivers');
      await shots(page, 'marketplaces-version.png');
      await clickOn(page, `${FORM} [data-testid=template-update]`);
      assert.ok(await page.waitFor(`!!document.querySelector('${FORM} [data-input=audience]')`, 20000), `not the new version's form: ${await text(page, FORM)}`);
      assert.equal(await text(page, `${FORM} [data-testid=template-version]`), '1.1.0');
      assert.equal(await text(page, `${FORM} [data-testid=template-update]`), null);
      assert.equal(await page.evaluate(`document.querySelector('${FORM} [data-input=topic]').value`), 'Rivers', 'what was typed stays');
      assert.equal(here(), '1.1.0');
      await shots(page, 'marketplaces-version-updated.png');
      await page.press('Escape');

      // Left open for an hour, then come back to.
      await publish({ version: '1.1.0', inputs: [topic, { id: 'audience', label: 'Audience', type: 'text' }] }, { slug: 'agenda', base: 'docs', name: 'Agenda' });
      readAgo(c, 61);
      await page.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
      assert.ok(await page.waitFor(shelf('agenda@open-artifacts'), 20000), 'coming back reads it again');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }

    // It reaches another site: the link opens the details, which say so, and Update there brings it.
    await publish({ version: '1.2.0', ...site }, { slug: 'notes', base: 'docs', name: 'Notes' });
    readAgo(c, 61);
    page = await openForm('notes@open-artifacts');
    try {
      await clickOn(page, `${FORM} [data-testid=template-update]`);
      assert.ok(await page.waitFor(`!!document.querySelector('${DETAIL} [data-change=NetAdded]')`, 20000), 'the details do not say what it asks for');
      assert.match(await text(page, `${DETAIL} [data-change=NetAdded]`), /https:\/\/api\.example\.com/);
      assert.equal(await text(page, `${DETAIL} [data-testid=gallery-update-asks]`), 'The new version asks for more: https://api.example.com', 'said by the button too');
      assert.equal(here(), '1.1.0', 'nothing is updated before the person has seen it');
      await clickOn(page, `${DETAIL} [data-testid=gallery-update]`);
      assert.ok(await page.waitFor(`!document.querySelector('${DETAIL} [data-testid=gallery-update]')`, 20000));
      assert.equal(here(), '1.2.0');
    } finally {
      await page.close();
    }

    // Changed on this computer: the same, and the details say that an update replaces the changes.
    await publish({ version: '1.3.0', ...site }, { slug: 'digest', base: 'docs', name: 'Digest' });
    fs.appendFileSync(path.join(c.installed, 'recap', 'SKILL.md'), '\nMy own rule.\n');
    readAgo(c, 61);
    page = await openForm('digest@open-artifacts');
    try {
      await clickOn(page, `${FORM} [data-testid=template-update]`);
      assert.ok(await page.waitFor(`!!document.querySelector('${DETAIL} [data-testid=gallery-update-edited]')`, 20000), 'the details do not say the changes are replaced');
      const seen = await page.evaluate(`(() => { const r = document.querySelector('${DETAIL} [data-testid=gallery-update-edited]').getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.dataset.testid; })()`);
      assert.equal(seen, 'gallery-update-edited', 'in sight with the button, without scrolling');
      assert.equal(here(), '1.2.0');
      await shots(page, 'marketplaces-version-edited.png');
      assert.deepEqual(page.problems, []);
    } finally {
      await page.close();
    }
  });

  it("Templates opened for the first time while GitHub's API answers 429 shows the official templates", T, async () => {
    const first = await computer(tmpDir('marketplaces-first'), ctx.agents, ctx.github);
    first.env.OPEN_ARTIFACTS_OFFICIAL_SITE_URL = ctx.c.env.OPEN_ARTIFACTS_OFFICIAL_SITE_URL;
    const commit = await pushOfficial(first, ctx.gh, [{ slug: 'one-pager', base: 'docs', name: 'One-pager' }, { slug: 'talk', base: 'slides', name: 'Talk' }]);
    ctx.gh.limit(429);
    try {
      await startDaemon(first);
      const page = await ctx.browser.load(`${first.state.url}/#templates`, { ready: `!!document.querySelector('${card('one-pager@open-artifacts')}')`, ignore: IGNORE });
      try {
        assert.equal(await page.evaluate('document.querySelectorAll("[data-gallery-card]").length'), 2);
        const line = '[data-gallery-market-row=open-artifacts] [data-testid=market-row-line]';
        assert.ok(await page.waitFor(`!!document.querySelector('${line}')`, 10000));
        assert.match(await text(page, line), /· 2 templates · read /);
        assert.notEqual(await page.evaluate(`document.querySelector('${line}').dataset.tone ?? null`), 'danger');
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
      assert.equal(JSON.parse(fs.readFileSync(path.join(first.home, 'marketplaces', 'open-artifacts', 'read.json'), 'utf8')).at, commit);
    } finally {
      ctx.gh.limit(null);
      await stopDaemon(first);
    }
  });
});
