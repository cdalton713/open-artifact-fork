import './helpers.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import { OFFICIAL_MARKETPLACE, type MarketplaceSource, type OpenArtifactsSettings } from '@openartifactsai/protocol';
import { embeddingHost } from '../src/embedding-host.ts';
import { githubCommit, githubGit, Marketplaces, officialListUrl, parseGitRefs } from '../src/marketplaces.ts';
import { files } from '../src/paths.ts';
import { loadSettings } from '../src/settings.ts';

/**
 * Which commit a branch or a tag of a GitHub repository names: GitHub's API says it, and when the API refuses (it answers
 * a network about 60 times an hour without signing in) the repository's refs as git lists them do. The official
 * marketplace is so read the first time too, at one commit, with its lock. When GitHub gives nothing at all, the first
 * list is the copy our website has (`/templates/official.json`), and only the first.
 */

const MAIN = 'a1'.repeat(20);
const DEV = 'b2'.repeat(20);
const TAGGED = 'c3'.repeat(20);
const TAG_OBJECT = 'd4'.repeat(20);
const REPO = 'openartifactsai/open-artifacts-templates';

/** One line of a git server's answer. */
const line = (text: string): string => (text.length + 4).toString(16).padStart(4, '0') + text;
const refsAnswer = (refs: ReadonlyArray<readonly [string, string]>): string =>
  `${line('# service=git-upload-pack\n')}0000${refs.map(([name, at], i) => line(`${at} ${name}${i ? '' : '\0multi_ack symref=HEAD:refs/heads/main agent=git/github'}\n`)).join('')}0000`;

const REFS: Array<[string, string]> = [
  ['HEAD', MAIN],
  ['refs/heads/dev', DEV],
  ['refs/heads/main', MAIN],
  ['refs/heads/both', DEV],
  ['refs/heads/feature/one', DEV],
  ['refs/pull/7/head', DEV],
  ['refs/tags/both', TAGGED],
  ['refs/tags/light', DEV],
  ['refs/tags/v1', TAG_OBJECT],
  ['refs/tags/v1^{}', TAGGED],
];

const uid = 'f3b1c1de-52a4-4a0e-9d52-0b8f6a4f8a11';
const FILE = '{}';
const index = { schema: 1, name: OFFICIAL_MARKETPLACE.name, title: 'Open Artifacts', entries: [{ source: './types/brief' }] };
const lock = {
  schema: 1,
  name: OFFICIAL_MARKETPLACE.name,
  entries: [{ ref: { source: './types/brief' }, slug: 'brief', uid, name: 'Brief', version: '1.0.0', description: 'A brief.', base: ['docs'], intents: ['brief'], gallery: {}, files: [{ path: 'artifact-type.json', size: FILE.length, sha256: createHash('sha256').update(FILE).digest('hex') }] }],
};

let server: Server;
let origin = '';
/** What the API answers: a commit (200), or this status. */
let api = 200;
/** What git's list of refs answers. */
let git: { status: number; body: string } = { status: 200, body: '' };
/** What our website answers for its copy of the official list. */
let site: { status: number; body: string } = { status: 200, body: '' };
const asked: Array<{ path: string; headers: IncomingMessage['headers'] }> = [];
const paths = (): string[] => asked.map((r) => r.path);
const VARIABLES = ['OPEN_ARTIFACTS_GITHUB_API', 'OPEN_ARTIFACTS_GITHUB_RAW', 'OPEN_ARTIFACTS_GITHUB_GIT', 'OPEN_ARTIFACTS_OFFICIAL_SITE_URL'] as const;
const kept = VARIABLES.map((name) => [name, process.env[name]] as const);
const put = (values: ReadonlyArray<readonly [string, string | undefined]>): void => {
  for (const [name, value] of values) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
};

before(async () => {
  server = createServer((req, res) => {
    const path = req.url!;
    asked.push({ path, headers: req.headers });
    const send = (status: number, body: string): void => void res.writeHead(status).end(body);
    if (path.startsWith(`/api/repos/${REPO}/commits/`)) {
      if (api === 200) return send(200, MAIN);
      return void res.writeHead(api, { 'X-RateLimit-Remaining': '0' }).end('{"message":"API rate limit exceeded"}');
    }
    if (path === `/git/${REPO}.git/info/refs?service=git-upload-pack`) return send(git.status, git.body);
    if (path === `/raw/${REPO}/${MAIN}/marketplace.json`) return send(200, JSON.stringify(index));
    if (path === `/raw/${REPO}/${MAIN}/marketplace.lock.json`) return send(200, JSON.stringify(lock));
    if (path === '/templates/official.json') return send(site.status, site.body);
    send(404, 'not here');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  put(kept);
});
beforeEach(() => {
  api = 200;
  git = { status: 200, body: refsAnswer(REFS) };
  site = { status: 200, body: JSON.stringify({ schema: 1, repo: REPO, commit: TAGGED, index, lock }) };
  asked.length = 0;
  rmSync(files.marketplaces(), { recursive: true, force: true });
  put([['OPEN_ARTIFACTS_OFFICIAL_SITE_URL', undefined], ['OPEN_ARTIFACTS_GITHUB_API', `${origin}/api`], ['OPEN_ARTIFACTS_GITHUB_RAW', `${origin}/raw`], ['OPEN_ARTIFACTS_GITHUB_GIT', `${origin}/git/`]]);
});

const settings = (): OpenArtifactsSettings => ({ ...loadSettings(), marketplaces: { [OFFICIAL_MARKETPLACE.name]: { source: OFFICIAL_MARKETPLACE.source } } });

describe('the official marketplace while GitHub limits its API', () => {
  for (const status of [403, 429]) {
    test(`${status} on the first read: its templates are listed, at the commit git says, checked by their lock`, async () => {
      api = status;
      const market = new Marketplaces({ settings });
      const read = await market.entries(OFFICIAL_MARKETPLACE.name, false);
      assert.deepEqual(read.entries.map((e) => e.key), ['brief@open-artifacts']);
      assert.deepEqual([read.marketplace.at, read.marketplace.code, read.marketplace.error], [MAIN, null, null]);
      assert.deepEqual(paths(), [
        `/api/repos/${REPO}/commits/main`,
        `/git/${REPO}.git/info/refs?service=git-upload-pack`,
        `/raw/${REPO}/${MAIN}/marketplace.json`,
        `/raw/${REPO}/${MAIN}/marketplace.lock.json`,
      ]);
      for (const { headers } of asked) assert.deepEqual([headers.cookie, headers.authorization], [undefined, undefined]);
    });
  }

  test('neither says a commit: the failure is what the API said, and a list read before stays', async () => {
    const market = new Marketplaces({ settings });
    await market.refresh(OFFICIAL_MARKETPLACE.name);
    api = 403;
    git = { status: 429, body: '' };
    const read = await market.entries(OFFICIAL_MARKETPLACE.name, true);
    assert.equal(read.entries.length, 1);
    assert.equal(read.marketplace.code, 'unreachable');
    assert.match(read.marketplace.error ?? '', /commits\/main answered 403 \(GitHub limits how often/);
  });
});

describe("our website's copy of the official list", () => {
  const NAME = OFFICIAL_MARKETPLACE.name;
  const COPY = '/templates/official.json';
  /** GitHub cannot be reached; our website can. */
  const offGithub = (): void => put([...VARIABLES.slice(0, 3).map((name) => [name, 'http://127.0.0.1:9'] as const), ['OPEN_ARTIFACTS_OFFICIAL_SITE_URL', origin]]);
  const other = (source: MarketplaceSource, name: string = NAME): Marketplaces => new Marketplaces({ settings: () => ({ ...loadSettings(), marketplaces: { [name]: { source } } }) });

  test('the first list, when GitHub gives nothing: at the commit it names, and a note says where it came from', async () => {
    offGithub();
    const read = await new Marketplaces({ settings }).entries(NAME, false);
    assert.deepEqual(read.entries.map((e) => e.key), ['brief@open-artifacts']);
    assert.deepEqual([read.marketplace.at, read.marketplace.code, read.marketplace.error], [TAGGED, null, null]);
    assert.match(JSON.stringify(read), /GitHub did not give the list: .*commits\/main could not be reached.* This is the copy 127\.0\.0\.1:\d+ has\./);
    assert.deepEqual(paths(), [COPY]);
    assert.deepEqual([asked[0]!.headers.cookie, asked[0]!.headers.authorization], [undefined, undefined]);
  });

  test('GitHub names the commit and does not give the files: the copy too', async () => {
    put([['OPEN_ARTIFACTS_GITHUB_RAW', 'http://127.0.0.1:9'], ['OPEN_ARTIFACTS_OFFICIAL_SITE_URL', origin]]);
    assert.equal((await new Marketplaces({ settings }).entries(NAME, false)).marketplace.at, TAGGED);
  });

  test('not asked while GitHub gives the list, nor once a list was read: that one stays, with the failure', async () => {
    process.env.OPEN_ARTIFACTS_OFFICIAL_SITE_URL = origin;
    const market = new Marketplaces({ settings });
    assert.equal((await market.entries(NAME, false)).marketplace.at, MAIN);
    offGithub();
    const read = await market.entries(NAME, true);
    assert.deepEqual([read.entries.length, read.marketplace.at, read.marketplace.code], [1, MAIN, 'unreachable']);
    assert.ok(!paths().includes(COPY), paths().join('\n'));
  });

  test('only for the official marketplace, and only when GitHub gives no answer', async () => {
    offGithub();
    const market = other({ source: 'github', repo: 'jim/templates' }, 'kits');
    assert.equal((await market.entries('kits', false)).marketplace.code, 'unreachable');
    // Its repository, at another branch: the copy is of main.
    assert.equal((await other({ source: 'github', repo: REPO, ref: 'dev' }).entries(NAME, false)).marketplace.code, 'unreachable');
    // GitHub answers that it is not there.
    put([['OPEN_ARTIFACTS_GITHUB_API', `${origin}/api`]]);
    api = 404;
    assert.equal((await new Marketplaces({ settings }).entries(NAME, false)).marketplace.code, 'not_found');
    assert.ok(!paths().includes(COPY), paths().join('\n'));
  });

  test('a site without the copy, or with something else there: the failure is what GitHub said', async () => {
    offGithub();
    const good = { schema: 1, repo: REPO, commit: TAGGED, index, lock };
    const answers = [
      { status: 404, body: '<!doctype html>' },
      { status: 200, body: '<!doctype html>' },
      ...[{ ...good, schema: 2 }, { ...good, repo: 'someone/else' }, { ...good, commit: 'main' }, { ...good, index: undefined }, { ...good, lock: { ...lock, name: 'kits' } }, { ...good, index: { ...index, name: 'kits' } }].map((copy) => ({ status: 200, body: JSON.stringify(copy) })),
    ];
    for (const answer of answers) {
      site = answer;
      const read = await new Marketplaces({ settings }).entries(NAME, false);
      assert.deepEqual([read.entries.length, read.marketplace.code], [0, 'unreachable'], answer.body);
      assert.match(read.marketplace.error ?? '', /commits\/main could not be reached/);
    }
  });

  test('where it is; not asked when only GitHub was moved, nor in an app that keeps marketplaces to their own source', () => {
    assert.equal(officialListUrl(), null, 'GitHub is a stand-in: our website is not asked');
    process.env.OPEN_ARTIFACTS_OFFICIAL_SITE_URL = origin;
    assert.equal(officialListUrl(), `${origin}${COPY}`);
    put(VARIABLES.map((name) => [name, undefined]));
    assert.equal(officialListUrl(), 'https://open-artifacts.ai/templates/official.json');
    try {
      writeFileSync(files.host(), JSON.stringify({ schema: 1, harness: 'my-app', title: 'My App', marketplaces: { sameSourceOnly: true } }));
      embeddingHost({ fresh: true });
      assert.equal(officialListUrl(), null);
    } finally {
      rmSync(files.host(), { force: true });
      embeddingHost({ fresh: true });
    }
  });
});

describe('githubCommit', () => {
  const at = (ref?: string): Promise<string> => githubCommit(REPO, ref);
  const refused = (ref?: string): Promise<void> => assert.rejects(at(ref), (e: Error & { code?: string }) => e.code === 'unreachable' && /answered 403/.test(e.message));

  test('the API answers: git is not asked', async () => {
    assert.equal(await at('main'), MAIN);
    assert.deepEqual(paths(), [`/api/repos/${REPO}/commits/main`]);
  });

  test('a repository or a ref the API says is not there is not looked for elsewhere', async () => {
    api = 404;
    await assert.rejects(at('main'), { code: 'not_found', reason: 'no_source' });
    api = 422;
    await assert.rejects(at('main'), { code: 'not_found', reason: 'no_source' });
    api = 409;
    await assert.rejects(at('main'), { code: 'not_found', reason: 'no_index' });
    assert.ok(!paths().some((p) => p.startsWith('/git/')), paths().join('\n'));
  });

  test('refused: a branch, a tag (the commit it tags), the default branch and the longer names', async () => {
    api = 403;
    for (const [ref, commit] of [[undefined, MAIN], ['main', MAIN], ['dev', DEV], ['feature/one', DEV], ['v1', TAGGED], ['light', DEV], ['tags/v1', TAGGED], ['heads/both', DEV], ['refs/tags/both', TAGGED]] as const) {
      assert.equal(await at(ref), commit, ref ?? 'the default branch');
    }
  });

  test('refused: a whole hash is its own commit, asked of nobody', async () => {
    api = 403;
    assert.equal(await at(TAGGED.toUpperCase()), TAGGED);
    assert.ok(!paths().some((p) => p.startsWith('/git/')), paths().join('\n'));
  });

  test('refused: what the refs do not settle stays refused', async () => {
    api = 403;
    // A branch and a tag of one name at two commits, a ref that is not there, part of a hash.
    for (const ref of ['both', 'nothing', MAIN.slice(0, 8)]) await refused(ref);
    // A page in place of the list, a list cut short, a repository that is not there (GitHub asks for a sign-in).
    for (const answer of [{ status: 200, body: '<!doctype html>' }, { status: 200, body: refsAnswer(REFS).slice(0, 300) }, { status: 401, body: 'Repository not found.' }, { status: 404, body: '' }]) {
      git = answer;
      await refused('main');
    }
  });

  test('the API cannot be reached at all: git says it too', async () => {
    process.env.OPEN_ARTIFACTS_GITHUB_API = 'http://127.0.0.1:9';
    assert.equal(await at('main'), MAIN);
  });

  test("where git is read: GitHub's own site, except when only the API or the raw files were moved", async () => {
    delete process.env.OPEN_ARTIFACTS_GITHUB_GIT;
    assert.equal(githubGit(), null, 'a mirror or a stand-in: the real GitHub is not asked');
    api = 403;
    await refused('main');
    delete process.env.OPEN_ARTIFACTS_GITHUB_API;
    assert.equal(githubGit(), null);
    delete process.env.OPEN_ARTIFACTS_GITHUB_RAW;
    assert.equal(githubGit(), 'https://github.com');
  });
});

test('parseGitRefs: names and commits, an empty repository has none', () => {
  const refs = parseGitRefs(Buffer.from(refsAnswer(REFS)));
  assert.equal(refs.get('HEAD'), MAIN);
  assert.equal(refs.get('refs/tags/v1'), TAGGED);
  assert.equal(refs.size, REFS.length - 1);
  assert.equal(parseGitRefs(Buffer.from(refsAnswer([['capabilities^{}', '0'.repeat(40)]]))).get('HEAD'), undefined);
  assert.equal(parseGitRefs(Buffer.alloc(0)).size, 0);
});
