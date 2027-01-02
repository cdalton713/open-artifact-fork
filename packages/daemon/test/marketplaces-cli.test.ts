/**
 * Marketplaces from the command line, against an in-process daemon and the in-process `open-artifacts`:
 *
 *  - A folder marketplace is written and its lock built (`marketplace build`, then `--check`); `marketplace add` adds it,
 *    `types search` finds its entry and `types install <slug>@<marketplace> --yes` installs it, which `types list` names.
 *  - The entry changes: `--check` says the lock is out of date, `marketplace build` writes it again, `marketplace update`
 *    reads it, `types search` says an update is there, and `types update` says what changed (a site added, SKILL.md's new
 *    line) before installing it.
 *  - Inside an agent's session adding a marketplace is refused, and quickstart names an entry the intent names exactly as
 *    available.
 *  - A local server stands in for GitHub (`e2e/lib/fake-github.mjs`): a marketplace without a lock is added from
 *    owner/repo (its files listed by git/trees) and one of its entries installed, with no credentials sent. While its API
 *    answers 403 (its hourly limit), a computer that never read the official marketplace reads it and installs from it
 *    all the same; and while GitHub gives no list at all, it reads the copy our website has (a stand-in too).
 *  - An agent about to use an installed official template gets its newest version first, once the list is an hour old; not
 *    when the new version reaches another site or its files were changed here, and never another marketplace's.
 *
 * The routes are in marketplaces.test.ts; Templates on the library page is `e2e/marketplaces.test.mjs`.
 */

import './helpers.ts';
import { artifactCall, cli, json, listedType, newComputer, turnOff, turnOn, type Computer } from './cli-computer.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { starterFiles } from '../src/type-authoring.ts';

/** The e2e suites' stand-in for GitHub: what is used of it here. */
interface FakeGitHub {
  requests: Array<{ path: string; headers: http.IncomingHttpHeaders }>;
  /** Publishes the folder as `<owner>/<name>` at a new commit, and answers it. */
  push(repo: string, dir: string): string;
  /** Makes its API refuse everything with `status`, until `null`. */
  limit(status: number | null): void;
  listen(): Promise<string>;
  close(): Promise<void>;
}
const { fakeGitHub } = (await import(new URL('../../../e2e/lib/fake-github.mjs', import.meta.url).href)) as { fakeGitHub: () => FakeGitHub };

const OFFICIAL_REPO = 'openartifactsai/open-artifacts-templates';
const NOBODY = 'http://127.0.0.1:9';

/** A computer whose GitHub is the stand-in at `github`. */
const computerOn = (github: string, env: Record<string, string> = {}): Promise<Computer> =>
  turnOn(newComputer({ OPEN_ARTIFACTS_GITHUB_API: `${github}/api`, OPEN_ARTIFACTS_GITHUB_RAW: `${github}/raw`, OPEN_ARTIFACTS_GITHUB_GIT: `${github}/git`, ...env }));

/** A page type to share at `dir`, the `types new` page starter with `extra` in its manifest and `more` at the end of its SKILL.md. */
function writeEntry(dir: string, { slug, uid, version = '1.0.0', extra = {}, more = '' }: { slug: string; uid: string; version?: string; extra?: Record<string, unknown>; more?: string }): void {
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [file, text] of Object.entries(starterFiles({ id: slug, uid, name: `Team ${slug}`, template: 'page' }))) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), file === 'SKILL.md' ? text + more : text);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'artifact-type.json'), 'utf8')) as Record<string, unknown>;
  fs.writeFileSync(path.join(dir, 'artifact-type.json'), `${JSON.stringify({ ...manifest, version, ...extra }, null, 2)}\n`);
}

interface TemplateEntry {
  slug: string;
  base: string;
  name: string;
  extra?: Record<string, unknown>;
}

/** A template on `base` at `dir`: its manifest (with `extra`) and its SKILL.md. */
function writeTemplate(dir: string, { slug, base, name, extra = {} }: TemplateEntry): void {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const description = `${name}: a template for ${base} artifacts.`;
  const manifest = { slug, uid: randomUUID(), name, title: name, description, summary: `${name}, in one line.`, version: '1.0.0', skill: 'SKILL.md', base, intents: [slug], when: `The person asks for a ${name.toLowerCase()}.`, engines: { openArtifacts: '>=1' }, ...extra };
  fs.writeFileSync(path.join(dir, 'artifact-type.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${slug}\ndescription: >-\n  ${description}\n---\n\n# ${name}\n\nA template on ${base}: only what it adds.\n`);
}

/** A marketplace at `dir` listing the templates `entries`. */
function writeMarket(dir: string, { name, title, entries }: { name: string; title: string; entries: TemplateEntry[] }): void {
  for (const entry of entries) writeTemplate(path.join(dir, 'types', entry.slug), entry);
  fs.writeFileSync(path.join(dir, 'marketplace.json'), JSON.stringify({ schema: 1, name, title, entries: entries.map((e) => ({ source: `./types/${e.slug}` })) }, null, 2));
}

/** The folder {@link pushOfficial} publishes from. */
const officialDir = (c: Computer): string => path.join(c.root, 'repos', 'official-locked');

/** Publishes the official marketplace listing `entries`, with its lock (built on the computer `c`); its commit. */
async function pushOfficial(c: Computer, gh: FakeGitHub, entries: TemplateEntry[]): Promise<string> {
  const dir = officialDir(c);
  writeMarket(dir, { name: 'open-artifacts', title: 'Open Artifacts', entries });
  const built = await cli(c, ['marketplace', 'build', dir]);
  assert.equal(built.code, 0, built.stdout + built.stderr);
  return gh.push(OFFICIAL_REPO, dir);
}

/** Says the official list was last read `minutes` ago on the computer `c`. */
function readAgo(c: Computer, minutes: number): void {
  for (const name of ['state.json', 'read.json']) {
    const file = path.join(c.home, 'marketplaces', 'open-artifacts', name);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), readAt: new Date(Date.now() - minutes * 60000).toISOString() }));
  }
}

/** What an agent is told when it makes an artifact with the installed template `type`. */
const publishNotes = async (c: Computer, type: string): Promise<string> => {
  const made = await artifactCall(c, { action: 'publish', type_url: `open-artifacts://type/${type}`, title: 'E2E', open: 'never' });
  return ((made.notes ?? []) as string[]).join('\n');
};

describe('marketplaces from the command line', () => {
  let gh: FakeGitHub;
  let c: Computer;
  let market: string;
  const uid = randomUUID();

  before(async () => {
    gh = fakeGitHub();
    c = await computerOn(await gh.listen());
    market = path.join(c.root, 'team-market');
    writeEntry(path.join(market, 'types', 'memo'), { slug: 'memo', uid, extra: { summary: 'A one-page team memo.', intents: ['team memo'] } });
    writeEntry(path.join(market, 'types', 'retro'), { slug: 'retro', uid: randomUUID(), extra: { summary: 'A sprint retrospective.', intents: ['sprint retrospective'] } });
    fs.writeFileSync(path.join(market, 'marketplace.json'), JSON.stringify({ schema: 1, name: 'team', title: 'Team kits', entries: [{ source: './types/memo' }, { source: './types/retro' }] }, null, 2));
  });

  after(async () => {
    await turnOff(c);
    await gh.close();
  });

  it('builds the lock of a folder marketplace, adds it, finds its entry and installs it', async () => {
    let run = await cli(c, ['marketplace', 'build', market]);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /Wrote .*marketplace\.lock\.json \(2 entries\)/);
    const lock = JSON.parse(fs.readFileSync(path.join(market, 'marketplace.lock.json'), 'utf8'));
    assert.deepEqual(lock.entries.map((e: { slug: string }) => e.slug), ['memo', 'retro']);
    assert.ok(lock.entries[0].files.some((f: { path: string; sha256: string }) => f.path === 'SKILL.md' && /^[0-9a-f]{64}$/.test(f.sha256)));
    run = await cli(c, ['marketplace', 'build', market, '--check']);
    assert.equal(run.code, 0, run.stdout + run.stderr);

    // Inside an agent's session, adding one is the person's to do.
    run = await cli(c, ['marketplace', 'add', market], { CLAUDECODE: '1' });
    assert.notEqual(run.code, 0);
    assert.match(run.stderr, /Adding a marketplace is the person's decision/);

    const added = json(await cli(c, ['marketplace', 'add', market, '--json']));
    assert.equal(added.marketplace.name, 'team');
    assert.equal(added.marketplace.title, 'Team kits');
    assert.equal(added.entries, 2);
    const listed = await cli(c, ['marketplace', 'list']);
    assert.match(listed.stdout, /^open-artifacts \(official\)\topenartifactsai\/open-artifacts-templates#main\tnot read yet$/m);
    assert.match(listed.stdout, new RegExp(`^team\\t${market.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\t2 entries`, 'm'));

    const found = json(await cli(c, ['types', 'search', 'memo', '--json']));
    assert.equal(found.entries[0].key, 'memo@team');
    assert.equal(found.entries[0].standing, 'new');
    assert.equal(found.entries[0].summary, 'A one-page team memo.');
    assert.deepEqual(found.unread, ['open-artifacts']);

    const installed = json(await cli(c, ['types', 'install', 'memo@team', '--yes']));
    assert.equal(installed.id, 'memo');
    assert.ok(fs.existsSync(path.join(c.installed, 'memo', 'SKILL.md')));
    const memo = await listedType(c, 'memo');
    assert.equal(memo.marketplace, 'team');
    assert.match(memo.installedFrom, /^team:memo@[0-9a-f]{12}$/);
    const index = JSON.parse(fs.readFileSync(path.join(c.home, 'types.json'), 'utf8')).types.memo;
    assert.equal(index.marketplace.name, 'team');
    assert.equal(index.digest, lock.entries[0].digest);
  });

  it('says what an update changes before installing it', async () => {
    writeEntry(path.join(market, 'types', 'memo'), {
      slug: 'memo',
      uid,
      version: '1.1.0',
      extra: { summary: 'A one-page team memo.', intents: ['team memo'], openArtifacts: { network: ['https://api.example.com'] } },
      more: '\nKeep it to one page.\n',
    });
    let run = await cli(c, ['marketplace', 'build', market, '--check']);
    assert.equal(run.code, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /out of date:\n {2}memo: changed/);
    run = await cli(c, ['marketplace', 'build', market]);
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
    assert.equal((await listedType(c, 'memo')).version, '1.0.0');

    run = await cli(c, ['types', 'update', 'memo', '--yes']);
    assert.equal(run.code, 0, run.stderr);
    assert.equal((await listedType(c, 'memo')).version, '1.1.0');
    assert.equal(json(await cli(c, ['types', 'search', 'memo', '--json'])).entries[0].standing, 'installed');
  });

  it('quickstart names an entry the intent names exactly as available, for the person to install', async () => {
    const out = await artifactCall(c, { action: 'quickstart', intent: 'sprint retrospective' });
    assert.equal(out.recommended, null, JSON.stringify(out));
    assert.equal(out.available[0].entry, 'retro@team');
    assert.match(out.available_note, /you cannot install it/);
  });

  it('adds a marketplace from GitHub (a stand-in) without a lock and installs one of its entries', async () => {
    const repo = path.join(c.root, 'acme-repo');
    writeEntry(path.join(repo, 'kits', 'zine'), { slug: 'zine', uid: randomUUID(), extra: { summary: 'A folded zine.' } });
    // No lock: the daemon lists the entry's files with git/trees and reads its manifest from raw.
    fs.writeFileSync(path.join(repo, 'marketplace.json'), JSON.stringify({ schema: 1, name: 'acme', entries: [{ source: './kits/zine' }] }));
    const commit = gh.push('acme/kits', repo);
    const added = json(await cli(c, ['marketplace', 'add', 'acme/kits', '--json']));
    assert.equal(added.marketplace.name, 'acme');
    assert.equal(added.marketplace.at, commit);
    assert.equal(added.entries, 1);
    const installed = json(await cli(c, ['types', 'install', 'zine@acme', '--yes']));
    assert.equal(installed.id, 'zine');
    const zine = await listedType(c, 'zine');
    assert.equal(zine.marketplace, 'acme');
    assert.equal(zine.installedFrom, `acme:zine@${commit}`);
    const paths = gh.requests.map((r) => r.path);
    assert.ok(paths.includes('/api/repos/acme/kits/commits/HEAD'), paths.join('\n'));
    assert.ok(paths.includes(`/api/repos/acme/kits/git/trees/${commit}?recursive=1`), paths.join('\n'));
    assert.ok(paths.includes(`/raw/acme/kits/${commit}/kits/zine/SKILL.md`), paths.join('\n'));
    assert.ok(!paths.some((p) => /archive|tarball|zipball/.test(p)), 'never a whole archive of the repository');
    for (const r of gh.requests) {
      assert.equal(r.headers.cookie, undefined);
      assert.equal(r.headers.authorization, undefined);
    }
    // Removing it keeps what was installed from it.
    const removed = json(await cli(c, ['marketplace', 'remove', 'acme', '--json']));
    assert.deepEqual(removed, { removed: 'acme', installed: ['zine'] });
    assert.ok(fs.existsSync(path.join(c.installed, 'zine')));
  });

  it("the first read of the official marketplace works while GitHub's API answers 403, and so does an install from it", async () => {
    const commit = await pushOfficial(c, gh, [{ slug: 'one-pager', base: 'docs', name: 'One-pager' }, { slug: 'talk', base: 'slides', name: 'Talk' }]);
    assert.ok(!fs.existsSync(path.join(c.home, 'marketplaces', 'open-artifacts', 'read.json')), 'never read here');
    const from = gh.requests.length;
    gh.limit(403);
    try {
      const updated = json(await cli(c, ['marketplace', 'update', 'open-artifacts', '--json']));
      assert.equal(updated.entries, 2);
      assert.equal(updated.marketplace.at, commit);
      assert.equal(updated.marketplace.error, null);
      const installed = json(await cli(c, ['types', 'install', 'one-pager@open-artifacts', '--yes']));
      assert.equal(installed.id, 'one-pager');
      const type = await listedType(c, 'one-pager');
      assert.equal(type.installedFrom, `open-artifacts:one-pager@${commit}`);
    } finally {
      gh.limit(null);
    }
    const asked = gh.requests.slice(from);
    assert.deepEqual(asked.slice(0, 4).map((r) => r.path), [
      `/api/repos/${OFFICIAL_REPO}/commits/main`,
      `/git/${OFFICIAL_REPO}.git/info/refs?service=git-upload-pack`,
      `/raw/${OFFICIAL_REPO}/${commit}/marketplace.json`,
      `/raw/${OFFICIAL_REPO}/${commit}/marketplace.lock.json`,
    ]);
    for (const r of asked) assert.deepEqual([r.headers.cookie, r.headers.authorization], [undefined, undefined]);
  });

  it("an agent's use of an installed official template updates it first; what asks for more, was changed here or is another marketplace's stays", async () => {
    const recapUid = randomUUID();
    const version = async (id: string): Promise<string> => (await listedType(c, id)).version;
    const recap = (v: string, extra: Record<string, unknown> = {}): TemplateEntry => ({ slug: 'recap', base: 'docs', name: 'Recap', extra: { uid: recapUid, version: v, ...extra } });
    await pushOfficial(c, gh, [recap('1.0.0')]);
    json(await cli(c, ['marketplace', 'update', 'open-artifacts', '--json']));
    json(await cli(c, ['types', 'install', 'recap@open-artifacts', '--yes']));

    await pushOfficial(c, gh, [recap('1.1.0')]);
    readAgo(c, 59);
    assert.doesNotMatch(await publishNotes(c, 'recap'), /recap@open-artifacts/);
    assert.equal(await version('recap'), '1.0.0', 'its list was read less than an hour ago');
    readAgo(c, 61);
    assert.match(await publishNotes(c, 'recap'), /Updated the official template recap@open-artifacts from 1\.0\.0 to 1\.1\.0 before using it/);
    assert.equal(await version('recap'), '1.1.0');

    const site = { openArtifacts: { network: ['https://api.example.com'] } };
    await pushOfficial(c, gh, [recap('1.2.0', site)]);
    readAgo(c, 61);
    assert.match(await publishNotes(c, 'recap'), /newer version \(1\.2\.0\).*asks for more than the installed one \(https:\/\/api\.example\.com\)/);
    assert.equal(await version('recap'), '1.1.0');
    assert.equal((await cli(c, ['types', 'update', 'recap', '--yes'])).code, 0);
    assert.equal(await version('recap'), '1.2.0');

    await pushOfficial(c, gh, [recap('1.3.0', site)]);
    fs.appendFileSync(path.join(c.installed, 'recap', 'SKILL.md'), '\nMy own rule.\n');
    readAgo(c, 61);
    assert.match(await publishNotes(c, 'recap'), /newer version \(1\.3\.0\).*its files were changed on this computer/);
    assert.match(fs.readFileSync(path.join(c.installed, 'recap', 'SKILL.md'), 'utf8'), /My own rule\./);

    const crew = path.join(c.root, 'crew-market');
    const briefUid = randomUUID();
    const brief = (v: string): void => writeMarket(crew, { name: 'crew', title: 'Crew', entries: [{ slug: 'brief', base: 'docs', name: 'Brief', extra: { uid: briefUid, version: v } }] });
    brief('1.0.0');
    json(await cli(c, ['marketplace', 'add', crew, '--json']));
    json(await cli(c, ['types', 'install', 'brief@crew', '--yes']));
    brief('2.0.0');
    json(await cli(c, ['marketplace', 'update', 'crew', '--json']));
    assert.equal(json(await cli(c, ['types', 'search', 'brief', '--json'])).entries[0].standing, 'update');
    await publishNotes(c, 'brief');
    assert.equal(await version('brief'), '1.0.0');
  });
});

describe('the official marketplace while GitHub gives no list', () => {
  let gh: FakeGitHub;
  let site: http.Server;
  let c: Computer;
  let commit: string;
  const asked: string[] = [];

  before(async () => {
    // Another computer, which never read the official marketplace. GitHub says no commit; its raw files are there.
    gh = fakeGitHub();
    const github = await gh.listen();
    let copy = '';
    site = http.createServer((req, res) => {
      asked.push(req.url ?? '');
      if (req.url === '/templates/official.json') return void res.end(copy);
      res.writeHead(404).end();
    });
    await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
    c = await computerOn(github, {
      OPEN_ARTIFACTS_GITHUB_API: NOBODY,
      OPEN_ARTIFACTS_GITHUB_GIT: NOBODY,
      OPEN_ARTIFACTS_OFFICIAL_SITE_URL: `http://127.0.0.1:${(site.address() as AddressInfo).port}`,
    });
    commit = await pushOfficial(c, gh, [{ slug: 'one-pager', base: 'docs', name: 'One-pager' }, { slug: 'talk', base: 'slides', name: 'Talk' }]);
    const read = (file: string): unknown => JSON.parse(fs.readFileSync(path.join(officialDir(c), file), 'utf8'));
    copy = JSON.stringify({ schema: 1, repo: OFFICIAL_REPO, commit, index: read('marketplace.json'), lock: read('marketplace.lock.json') });
  });

  after(async () => {
    await turnOff(c);
    await gh.close();
    site.closeAllConnections();
    await new Promise((done) => site.close(done));
  });

  it("the first list comes from our website's copy, and installs are checked by its lock", async () => {
    const updated = await cli(c, ['marketplace', 'update', 'open-artifacts']);
    assert.equal(updated.code, 0, updated.stderr);
    assert.match(updated.stderr, /note: GitHub did not give the list: .* This is the copy 127\.0\.0\.1:\d+ has\./);
    const listed = await cli(c, ['marketplace', 'list']);
    assert.match(listed.stdout, /^open-artifacts \(official\)\t\S+\t2 entries/m);
    json(await cli(c, ['types', 'install', 'one-pager@open-artifacts', '--yes']));
    assert.equal((await listedType(c, 'one-pager')).installedFrom, `open-artifacts:one-pager@${commit}`);
    // Read once: from now on a failure keeps this list, and the site is not asked again.
    const again = await cli(c, ['marketplace', 'update', 'open-artifacts']);
    assert.notEqual(again.code, 0);
    assert.match(json(await cli(c, ['types', 'search', 'talk', '--json'])).entries[0].key, /^talk@open-artifacts$/);
    assert.equal(asked.filter((p) => p === '/templates/official.json').length, 1, asked.join('\n'));
  });
});
