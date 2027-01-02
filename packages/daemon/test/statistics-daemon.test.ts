/**
 * Where the daemon counts for the anonymous statistics (`src/statistics.ts`) and what its routes let whom do: an
 * artifact made by an agent or on the home page, a comment sent to an agent, a day of use; an install of the official
 * marketplace's template (and none of an update, a reinstall, another marketplace or a type of the person's own); the
 * installs on the entries; the setting, by its routes and by `config`; and the command line. GitHub and the service are
 * stand-ins of this file.
 */
import { tempDir, until } from './helpers.ts';
import { runTestCli } from './cli-helper.ts';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, join, relative, sep } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { LIBRARY_ROUTES, type DaemonState, type StatisticsView, type WakeThread } from '@openartifactsai/protocol';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { marketplaceBuild } from '../src/marketplace-build.ts';
import { files } from '../src/paths.ts';
import { loadSettings, saveSettings } from '../src/settings.ts';
import { starterFiles } from '../src/type-authoring.ts';
import { packTypeBytes } from '../src/type-packages.ts';
import { TypeRegistry } from '../src/types.ts';

const R = LIBRARY_ROUTES;
const OFFICIAL = 'openartifactsai/open-artifacts-templates';
const workspace = tempDir('open-artifacts-statistics-ws-');
const authoring = tempDir('open-artifacts-statistics-author-');
const TRANSLATE = randomUUID();

// ---- GitHub and the statistics service, on one server ---------------------------------------------------------------

const repos = new Map<string, { commit: string; dir: string }>();
let asked: Array<{ method: string; path: string; body: string }> = [];
let installs: Record<string, number> = { translate: 1234 };
let server: Server;
let origin = '';

function walk(root: string, dir = root, out: Array<Record<string, unknown>> = []): Array<Record<string, unknown>> {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const path = relative(root, full).split(sep).join('/');
    if (statSync(full).isDirectory()) {
      out.push({ path, mode: '040000', type: 'tree' });
      walk(root, full, out);
    } else out.push({ path, mode: '100644', type: 'blob', size: statSync(full).size });
  }
  return out;
}

function push(repo: string, folder: string): void {
  const dir = tempDir('open-artifacts-statistics-gh-');
  cpSync(folder, dir, { recursive: true });
  repos.set(repo, { commit: createHash('sha1').update(`${repo}${Math.random()}`).digest('hex'), dir });
}

async function serve(): Promise<void> {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const send = (status: number, body: Buffer | string): void => void res.writeHead(status).end(body);
      if (url.pathname.startsWith('/api/v1/')) {
        asked.push({ method: req.method ?? '', path: url.pathname, body: Buffer.concat(chunks).toString('utf8') });
        if (req.method === 'POST') return send(202, '{"ok":true,"counted":true}');
        return send(200, JSON.stringify({ schema: 1, marketplaces: { 'open-artifacts': { templates: Object.fromEntries(Object.entries(installs).map(([slug, n]) => [slug, { installs: n }])) } } }));
      }
      let m = /^\/api\/repos\/([^/]+\/[^/]+)\/commits\//.exec(url.pathname);
      if (m) return repos.has(m[1]!) ? send(200, repos.get(m[1]!)!.commit) : send(404, '{}');
      m = /^\/api\/repos\/([^/]+\/[^/]+)\/git\/trees\//.exec(url.pathname);
      if (m) return repos.has(m[1]!) ? send(200, JSON.stringify({ sha: repos.get(m[1]!)!.commit, tree: walk(repos.get(m[1]!)!.dir), truncated: false })) : send(404, '{}');
      m = /^\/raw\/([^/]+\/[^/]+)\/[0-9a-f]+\/(.+)$/.exec(url.pathname);
      const file = m && repos.has(m[1]!) ? join(repos.get(m[1]!)!.dir, ...decodeURIComponent(m[2]!).split('/')) : '';
      return file && existsSync(file) && statSync(file).isFile() ? send(200, readFileSync(file)) : send(404, 'not here');
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

/** A template on docs at `dir` (`translate`, `acme-letter`), or a type with a page of its own. */
function writeType(dir: string, slug: string, uid: string, version = '1.0.0'): void {
  rmSync(dir, { recursive: true, force: true });
  if (slug === 'translate' || slug === 'acme-letter') {
    mkdirSync(join(dir, 'starter'), { recursive: true });
    writeFileSync(join(dir, 'artifact-type.json'), JSON.stringify({ slug, uid, name: `Kit ${slug}`, title: `Kit ${slug}`, description: 'A note.', version, skill: 'SKILL.md', base: 'docs', intents: ['note'], when: 'The person asks for a note.', starter: 'starter' }));
    writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${slug}\ndescription: A note.\n---\n\n# Kit\n\nWrite it.\n`);
    writeFileSync(join(dir, 'starter', 'doc.md'), '# Note\n');
    return;
  }
  for (const [path, text] of Object.entries(starterFiles({ id: slug, uid, name: `Kit ${slug}`, template: 'page' }))) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const file = join(dir, 'artifact-type.json');
  writeFileSync(file, `${JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as object), version }, null, 2)}\n`);
}

async function publish(repo: string, name: string, slugs: Array<[slug: string, uid: string, version: string]>): Promise<void> {
  const dir = join(authoring, name);
  for (const [slug, uid, version] of slugs) writeType(join(dir, slug), slug, uid, version);
  writeFileSync(join(dir, 'marketplace.json'), `${JSON.stringify({ schema: 1, name, entries: slugs.map(([slug]) => ({ source: `./${slug}` })) }, null, 2)}\n`);
  const settings = loadSettings();
  const registry = new TypeRegistry(() => settings);
  try {
    await marketplaceBuild(dir, { settings, registry, check: false });
  } finally {
    registry.close();
  }
  push(repo, dir);
}

// ---- the daemon -----------------------------------------------------------------------------------------------------

let daemon: Daemon;
let state: DaemonState;
const kept: Record<string, string | undefined> = {};
const set = (env: Record<string, string | undefined>): void => {
  for (const [name, value] of Object.entries(env)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
};

async function start(): Promise<void> {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
}

before(async () => {
  await serve();
  for (const name of ['OPEN_ARTIFACTS_GITHUB_API', 'OPEN_ARTIFACTS_GITHUB_RAW', 'OPEN_ARTIFACTS_STATISTICS', 'OPEN_ARTIFACTS_STATISTICS_ENDPOINT', 'CI', 'DO_NOT_TRACK']) kept[name] = process.env[name];
  set({ OPEN_ARTIFACTS_GITHUB_API: `${origin}/api`, OPEN_ARTIFACTS_GITHUB_RAW: `${origin}/raw`, OPEN_ARTIFACTS_STATISTICS: undefined, OPEN_ARTIFACTS_STATISTICS_ENDPOINT: origin, CI: undefined, DO_NOT_TRACK: undefined });
  await publish(OFFICIAL, 'open-artifacts', [['translate', TRANSLATE, '1.0.0'], ['zebra', randomUUID(), '1.0.0'], ['book-cards', randomUUID(), '0.3.0']]);
  await publish('acme/secret-kit', 'acme', [['payroll', randomUUID(), '1.0.0']]);
  await start();
});
after(async () => {
  await daemon.close();
  server.closeAllConnections();
  server.close();
  set(kept);
});
beforeEach(() => {
  asked = [];
});

async function call(method: 'GET' | 'POST', name: string, body?: unknown, headers: Record<string, string> = { authorization: `Bearer ${state.token}` }): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`${state.url}/api/open-artifacts.${name}`, { method, headers: { ...headers, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) }, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}
const agent = { 'x-open-artifacts-agent': 'claude-code' };
const page = (): Record<string, string> => ({ origin: state.url });
const view = async (): Promise<StatisticsView> => (await call('GET', R.statistics)).body as unknown as StatisticsView;
const today = async (): Promise<StatisticsView['pending'][number] | undefined> => (await view()).pending.at(-1);
/** What the service was sent: not what it was asked for. */
const posts = (): string[] => asked.filter((a) => a.method === 'POST').map((a) => `${a.path} ${a.body}`);
/** Long enough for a request that should not be made to have been made. */
const quiet = (): Promise<void> => new Promise((done) => setTimeout(done, 150));

async function install(body: Record<string, unknown>, o: { counted?: boolean; headers?: Record<string, string> } = {}): Promise<Record<string, any>> {
  const headers = { authorization: `Bearer ${state.token}`, ...o.headers };
  const preview = await call('POST', R.typesPreview, body, headers);
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const done = await call('POST', R.typesInstall, { sha256: preview.body.sha256, ...(o.counted === undefined ? {} : { counted: o.counted }) }, headers);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  return done.body;
}
/** The files of the statistics, and the daemon's log of them. */
const written = (): string => {
  const dir = dirname(files.statisticsState());
  return existsSync(dir) ? readdirSync(dir).map((name) => readFileSync(join(dir, name), 'utf8')).join('\n') : '';
};

function cli(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return runTestCli(args, { cwd: workspace, env });
}

test('before the person was told: nothing is counted or asked for, and the entries have no installs', async () => {
  const seen = await view();
  assert.deepEqual([seen.on, seen.reason, seen.notice, seen.startsAt, seen.pending, seen.sent, seen.setting, seen.installs], [false, 'notice', null, null, [], [], null, true]);
  const made = await call('POST', R.create, { type: 'design', title: 'Quiet', folder: join(workspace, 'quiet') }, page());
  assert.equal(made.status, 201, JSON.stringify(made.body));
  await call('GET', `${R.statistics}?opened=1`, undefined, page());
  const entries = await call('GET', `${R.marketplacesEntries}?name=open-artifacts`);
  assert.deepEqual(entries.body.entries.map((e: any) => [e.slug, e.installs]).sort(), [['book-cards', null], ['translate', null], ['zebra', null]]);
  assert.equal((await view()).pending.length, 0);
  // An install by a program that shows nobody the line.
  await install({ entry: 'zebra@open-artifacts' });
  await quiet();
  assert.deepEqual(asked, []);
  assert.ok(!existsSync(files.statisticsState()) && !existsSync(files.statisticsDays()));
});

test('an agent cannot say that the person saw a notice, and a page of another origin can do nothing', async () => {
  for (const [name, body] of [[R.statisticsNotice, { where: 'home' }], [R.statisticsSet, { on: true }], [R.statisticsClear, {}]] as const) {
    const refused = await call('POST', name, body, { authorization: `Bearer ${state.token}`, ...agent });
    assert.deepEqual([refused.status, refused.body.code], [403, 'not_granted'], name);
    const elsewhere = await call('POST', name, body, { origin: 'https://example.com' });
    assert.equal(elsewhere.status, 403, name);
    assert.equal((await call('GET', name)).status, 405, name);
  }
  assert.equal((await call('GET', R.statistics, undefined, { origin: 'https://example.com' })).status, 403);
  assert.equal((await call('POST', R.statistics, {})).status, 405);
  assert.equal((await call('POST', R.statisticsNotice, { where: 'elsewhere' })).status, 400);
  assert.equal((await call('POST', R.statisticsSet, { on: 'yes' })).status, 400);
  // An agent with full access may install, but not say for the person that they were shown the line.
  await daemon.close();
  saveSettings({ agentAccess: 'full' });
  await start();
  await install({ entry: 'book-cards@open-artifacts' }, { counted: true, headers: agent });
  await quiet();
  assert.deepEqual(posts(), []);
  assert.equal((await view()).reason, 'notice');
  await daemon.close();
  saveSettings({ agentAccess: 'protected' });
  await start();
});

test('told: what an agent makes, what the person makes, comments, and the day; a private name is never written', async () => {
  const told = await call('POST', R.statisticsNotice, { where: 'home' }, page());
  assert.equal(told.status, 200);
  assert.equal(told.body.reason, 'on');
  const { created: none, comments } = (await today())!;
  assert.deepEqual([none, comments], [{ type: {}, agent: {}, template: {} }, undefined]);

  // A type of the person's own.
  writeType(join(process.env.OPEN_ARTIFACTS_USER_TYPES!, 'acme-payroll'), 'acme-payroll', randomUUID());
  writeType(join(process.env.OPEN_ARTIFACTS_USER_TYPES!, 'acme-letter'), 'acme-letter', randomUUID());
  const make = async (type: string, harness: string): Promise<string> => {
    const out = await daemon.tools.call('Artifact', { action: 'publish', type_url: `open-artifacts://type/${type}`, title: 'Q3 layoffs', folder: join(workspace, `${harness}-${randomUUID()}`), open: 'never' }, { harness, session: `s-${harness}`, workspace });
    assert.equal(out.error, undefined, JSON.stringify(out.error));
    return String(out.url).split('/').at(-1)!;
  };
  const docs = await make('docs', 'claude-code');
  await make('docs', 'acme-secret-agent');
  await make('acme-payroll', 'codex');
  await make('acme-letter', 'codex');
  const byHand = await call('POST', R.create, { type: 'design', title: 'By hand', folder: join(workspace, 'by-hand') }, page());
  assert.equal(byHand.status, 201);
  // An official template: installed (counted: the person was told), then used.
  await install({ entry: 'translate@open-artifacts' });
  await until(() => posts().length === 1);
  assert.deepEqual(posts(), ['/api/v1/stats/installs {"schema":1,"marketplace":"open-artifacts","template":"translate","version":"1.0.0"}']);
  await make('translate', 'claude-code');
  // An official entry with a page of its own (installed before the person was told).
  await make('zebra', 'claude-code');

  // Two comments sent to the agent, and a message from the box below the page, which is no comment.
  const thread = (id: string): WakeThread => ({ id, anchor: null, messages: [{ id: `${id}-1`, author: 'You', text: 'Say less about Acme', at: Date.now() }] }) as unknown as WakeThread;
  void daemon.wake.queue(docs, { thread: thread('t1') });
  void daemon.wake.queue(docs, { thread: thread('t2') });
  await call('POST', R.ask, { id: docs, text: 'Make it blue' }, page());

  const report = (await today())!;
  assert.deepEqual(report.created, {
    type: { design: 1, docs: 4, other: 2 },
    agent: { 'claude-code': 3, codex: 2, none: 1, other: 1 },
    template: { other: 1, translate: 1, zebra: 1 },
  });
  assert.equal(report.comments, 2);
  assert.deepEqual(report.first, ['ever', 'month', 'week']);
  for (const name of ['acme', 'payroll', 'secret', 'Q3', 'layoffs', 'By hand', 'blue', workspace, docs]) assert.ok(!written().toLowerCase().includes(name.toLowerCase()), name);
});

test('an update, a reinstall, another marketplace and a type of the person’s own are not installs of a template', async () => {
  // Installed again as it is.
  await install({ entry: 'translate@open-artifacts' }, { counted: true });
  // A newer version, by an update and by installing it over the old one.
  await publish(OFFICIAL, 'open-artifacts', [['translate', TRANSLATE, '1.1.0']]);
  await call('POST', R.marketplacesUpdate, { name: 'open-artifacts' });
  const id = Object.entries(JSON.parse(readFileSync(files.typesIndex(), 'utf8')).types as Record<string, { uid: string }>).find(([, t]) => t.uid === TRANSLATE)![0];
  const preview = await call('POST', R.typesUpdate, { id });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const updated = await call('POST', R.typesUpdate, { id, sha256: preview.body.sha256, counted: true });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.version, '1.1.0');
  await install({ entry: 'translate@open-artifacts' }, { counted: true });
  // Another marketplace.
  const added = await call('POST', R.marketplacesAdd, { source: 'acme/secret-kit' });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  await install({ entry: 'payroll@acme' }, { counted: true });
  // A folder of the person's.
  writeType(join(authoring, 'mine'), 'mine', randomUUID());
  const settings = loadSettings();
  const registry = new TypeRegistry(() => settings);
  const packed = await packTypeBytes(join(authoring, 'mine'), { settings, registry }).finally(() => registry.close());
  await install({ name: 'mine.zip', data: Buffer.from(packed.bytes).toString('base64') }, { counted: true });
  await quiet();
  assert.deepEqual(posts(), []);
  assert.doesNotMatch(written(), /acme|secret|payroll|mine/);
});

test('the installs are on the official entries only, asked for once', async () => {
  const entries = await call('GET', `${R.marketplacesEntries}?name=open-artifacts`);
  // Three answered; the count that came before this test's installs is asked for at most once an hour.
  assert.equal(entries.body.entries.find((e: any) => e.slug === 'translate').installs, 1235);
  await call('GET', `${R.marketplacesEntries}?name=open-artifacts`);
  assert.deepEqual(asked.filter((a) => a.method === 'GET').length, 0);
  const others = await call('GET', `${R.marketplacesEntries}?name=acme`);
  assert.deepEqual(others.body.entries.map((e: any) => e.installs), [null]);
});

test('off: by its route or by config, what was waiting is gone, nothing more is counted, sent or asked for', async () => {
  const off = await call('POST', R.statisticsSet, { on: false }, page());
  assert.deepEqual([off.body.on, off.body.reason, off.body.setting, off.body.pending], [false, 'setting', false, []]);
  assert.equal(loadSettings().statistics, false);
  assert.ok(!existsSync(files.statisticsDays()));
  assert.equal(off.body.sent.length, 1, 'the record stays');
  await call('POST', R.create, { type: 'design', title: 'Off', folder: join(workspace, 'off') }, page());
  await publish(OFFICIAL, 'open-artifacts', [['translate', TRANSLATE, '1.1.0'], ['lion', randomUUID(), '1.0.0']]);
  await call('POST', R.marketplacesUpdate, { name: 'open-artifacts' });
  await install({ entry: 'lion@open-artifacts' }, { counted: true });
  const entries = await call('GET', `${R.marketplacesEntries}?name=open-artifacts`);
  assert.deepEqual(entries.body.entries.map((e: any) => e.installs), [null, null]);
  await quiet();
  assert.deepEqual(asked, []);
  assert.equal((await view()).pending.length, 0);

  // On and off with the setting's own command: an agent's session is refused, as for any setting.
  const refused = await call('POST', R.configSet, { key: 'statistics', value: 'on' }, { authorization: `Bearer ${state.token}`, ...agent });
  assert.equal(refused.status, 403);
  const project = await call('POST', R.configSet, { key: 'statistics', value: 'off', scope: 'project', workspace });
  assert.equal(project.status, 400, 'a project’s file cannot set it');
  assert.equal((await call('POST', R.configSet, { key: 'statistics', value: 'on' })).status, 200);
  assert.equal((await view()).on, true);
  await call('GET', `${R.statistics}?opened=1`, undefined, page());
  assert.equal((await view()).pending.length, 1);
  assert.equal((await call('POST', R.configSet, { key: 'statistics', value: 'off' })).status, 200);
  assert.deepEqual([(await view()).on, (await view()).pending.length], [false, 0]);
  const cleared = await call('POST', R.statisticsClear, {}, page());
  assert.deepEqual(cleared.body.sent, []);
});

test('open-artifacts statistics: show, on, off, and an agent’s session', async () => {
  const shown = await cli(['statistics']);
  assert.equal(shown.code, 0, shown.stderr);
  assert.match(shown.stdout, /off: you turned it off/);
  const refused = await cli(['statistics', 'on'], { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x' });
  assert.notEqual(refused.code, 0);
  assert.equal(loadSettings().statistics, false);
  const on = await cli(['statistics', 'on']);
  assert.equal(on.code, 0, on.stderr);
  assert.equal(loadSettings().statistics, true);
  const json = await cli(['statistics', 'show', '--json']);
  assert.equal(json.code, 0, json.stderr);
  const answer = JSON.parse(json.stdout) as StatisticsView;
  assert.equal(answer.on, true);
  assert.deepEqual(answer.pending, (await view()).pending);
  const off = await cli(['statistics', 'off']);
  assert.equal(off.code, 0, off.stderr);
  assert.equal(loadSettings().statistics, false);
  // No terminal: the general notice is not printed, so a script's output is as it was.
  for (const run of [shown, on, json, off]) assert.doesNotMatch(run.stderr, /anonymous/i);
  const bad = await cli(['statistics', 'maybe']);
  assert.notEqual(bad.code, 0);
});
