import { tempDir } from './helpers.ts';
import { runTestCli } from './cli-helper.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request, type Server } from 'node:http';
import { dirname, join, relative, sep } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { LIBRARY_ROUTES, githubTypeSourceText, githubTypeSourceUrl, parseGithubTypeSource, type DaemonState, type ToolCallResult } from '@openartifactsai/protocol';
import { zipBytes, zipEntries } from '@openartifactsai/server-sdk/zip';
import { api, readDaemon } from '../src/client.ts';
import { BOOT_PLACEHOLDER, startDaemon, type Daemon } from '../src/daemon.ts';
import { files } from '../src/paths.ts';
import { authoringGuide } from '../src/template-authoring.ts';
import { loadTypePackage, readTypePackage } from '../src/type-packages.ts';

/**
 * Sharing templates the way skills are shared: Export (`types.pack`) zips one of the person's own types and refuses a
 * built-in or installed one, or one that does not pass the share check; a zip made by hand (files at its top, Finder's
 * `__MACOSX/` and `.DS_Store`) and a plain folder install as the package they hold; a folder of a GitHub repository
 * installs at its ref's newest commit, and `types update` reads it again; a repository that is a marketplace is
 * refused with the source to add; quickstart's `new-template` points to the guide on this computer. The same from the
 * command line: `types pack`, `types install` and `types update`. The library page's part (Make a template, Export,
 * Install from a file or GitHub) is `e2e/template-sharing.test.mjs`.
 */

const R = LIBRARY_ROUTES;
const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));
const userTypes = process.env.OPEN_ARTIFACTS_USER_TYPES!;
const installedRoot = process.env.OPEN_ARTIFACTS_INSTALLED_TYPES!;
const workspace = tempDir('open-artifacts-share-ws-');

let daemon: Daemon;
let state: DaemonState;

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const token = (): Record<string, string> => ({ Authorization: `Bearer ${state.token}` });

/** A template on docs at `dir`: manifest, SKILL.md, a starter doc, and any `extra` files. */
function writeTemplate(dir: string, id: string, extra: Record<string, string> = {}, version = '0.1.0'): string {
  const uid = randomUUID();
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  write('artifact-type.json', `${JSON.stringify({ slug: id, uid, name: `Weekly ${id}`, title: `Weekly ${id}`, description: 'A weekly note.', version, skill: 'SKILL.md', base: 'docs', intents: ['weekly note'], when: 'The person asks for a weekly note.', engines: { openArtifacts: '>=1' }, license: 'MIT', author: { name: 'Test' } }, null, 2)}\n`);
  write('SKILL.md', `---\nname: ${id}\ndescription: A weekly note.\n---\n\n# Weekly ${id}\n\n## Flow\n\n1. Ask for the week.\n`);
  write('starter/doc.md', '# This week\n\n- \n');
  for (const [path, text] of Object.entries(extra)) write(path, text);
  return uid;
}

/** A POST whose answer is kept as bytes, with its headers. */
function postRaw(name: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
  return new Promise((done, fail) => {
    const req = request(
      { host: '127.0.0.1', port: daemon.port, path: `/api/open-artifacts.${name}`, method: 'POST', headers: { 'Content-Type': 'application/json', Host: `127.0.0.1:${daemon.port}`, ...token(), ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('error', fail);
    req.end(JSON.stringify(body));
  });
}

/** A POST answered with JSON. */
async function post(name: string, body: unknown, o: { bytes?: Uint8Array; query?: string } = {}): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`http://127.0.0.1:${daemon.port}/api/open-artifacts.${name}${o.query ? `?${o.query}` : ''}`, {
    method: 'POST',
    headers: { 'Content-Type': o.bytes ? 'application/octet-stream' : 'application/json', ...token() },
    body: o.bytes ? Buffer.from(o.bytes) : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

/** Preview then install, as the command line does; the install's answer. */
async function installPreview(preview: { status: number; body: Record<string, any> }, as?: string): Promise<Record<string, any>> {
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const done = await post(R.typesInstall, { sha256: preview.body.sha256, ...(as ? { as } : {}) });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  return done.body;
}

// ---- a stand-in for GitHub: refs name commits, each commit a folder ------------------------------------------------

class FakeGitHub {
  private server: Server | null = null;
  port = 0;
  private readonly refs = new Map<string, string>();
  private readonly snaps = new Map<string, string>();
  /** The paths asked for. */
  readonly requests: string[] = [];
  private n = 0;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      this.requests.push(url.pathname);
      const send = (status: number, body: Buffer | string, type = 'application/octet-stream'): void => void res.writeHead(status, { 'Content-Type': type }).end(body);
      let m = /^\/api\/repos\/([^/]+\/[^/]+)\/commits\/(.+)$/.exec(url.pathname);
      if (m) {
        const commit = this.refs.get(`${m[1]}#${decodeURIComponent(m[2]!)}`);
        return commit ? send(200, commit, 'text/plain') : send(404, '{"message":"Not Found"}', 'application/json');
      }
      m = /^\/api\/repos\/([^/]+\/[^/]+)\/git\/trees\/([0-9a-f]+)$/.exec(url.pathname);
      if (m) {
        const snap = this.snaps.get(`${m[1]}@${m[2]}`);
        return snap ? send(200, JSON.stringify({ sha: m[2], tree: walk(snap), truncated: false }), 'application/json') : send(404, '{}', 'application/json');
      }
      m = /^\/raw\/([^/]+\/[^/]+)\/([0-9a-f]+)\/(.+)$/.exec(url.pathname);
      if (m) {
        const snap = this.snaps.get(`${m[1]}@${m[2]}`);
        const file = snap ? join(snap, ...decodeURIComponent(m[3]!).split('/')) : '';
        return snap && existsSync(file) && statSync(file).isFile() ? send(200, readFileSync(file)) : send(404, '404: Not Found', 'text/plain');
      }
      send(404, 'not here', 'text/plain');
    });
    await new Promise<void>((done) => this.server!.listen(0, '127.0.0.1', done));
    this.port = (this.server!.address() as { port: number }).port;
  }

  /** A new commit of `repo` holding `folder`'s files, named by `ref` (and HEAD for main). */
  push(repo: string, ref: string, folder: string): string {
    const commit = createHash('sha1').update(`${repo}${ref}${++this.n}`).digest('hex');
    const snap = tempDir('open-artifacts-fake-gh-');
    cpSync(folder, snap, { recursive: true });
    this.snaps.set(`${repo}@${commit}`, snap);
    this.refs.set(`${repo}#${ref}`, commit);
    if (ref === 'main') this.refs.set(`${repo}#HEAD`, commit);
    return commit;
  }

  close(): void {
    this.server?.close();
  }
}

function walk(root: string): Array<{ path: string; mode: string; type: string; size?: number }> {
  const out: Array<{ path: string; mode: string; type: string; size?: number }> = [];
  const visit = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const path = relative(root, full).split(sep).join('/');
      if (statSync(full).isDirectory()) {
        out.push({ path, mode: '040000', type: 'tree' });
        visit(full);
      } else out.push({ path, mode: '100644', type: 'blob', size: statSync(full).size });
    }
  };
  visit(root);
  return out;
}

const gh = new FakeGitHub();

before(async () => {
  writeFileSync(files.settings(), JSON.stringify({ homeWorkspace: workspace }));
  await gh.start();
  process.env.OPEN_ARTIFACTS_GITHUB_API = `http://127.0.0.1:${gh.port}/api`;
  process.env.OPEN_ARTIFACTS_GITHUB_RAW = `http://127.0.0.1:${gh.port}/raw`;
  const shellDir = tempDir('open-artifacts-shell-');
  writeFileSync(join(shellDir, 'index.html'), `<!doctype html><title>shell</title><script>window.__OPEN_ARTIFACTS_BOOT__ = ${BOOT_PLACEHOLDER};</script>`);
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: join(shellDir, 'no-home') });
  state = (await readDaemon())!;
});

after(() => {
  daemon.close();
  gh.close();
});

describe('Export (types.pack)', () => {
  test("one of the person's own templates comes back as <id>-<version>.zip, the type's folder inside", async () => {
    writeTemplate(join(userTypes, 'weekly-note'), 'weekly-note');
    const r = await postRaw(R.typesPack, { id: 'weekly-note' });
    assert.equal(r.status, 200, r.body.toString('utf8'));
    assert.equal(r.headers['content-type'], 'application/zip');
    assert.equal(r.headers['content-disposition'], 'attachment; filename="weekly-note-0.1.0.zip"');
    assert.equal(r.headers['x-open-artifacts-sha256'], sha(r.body));
    const names = zipEntries(r.body).entries.map((e) => e.name).sort();
    assert.deepEqual(names, ['weekly-note/SKILL.md', 'weekly-note/artifact-type.json', 'weekly-note/starter/doc.md']);
  });

  test('as JSON for the home page: the name and the zip in base64; a project\'s type by its folder', async () => {
    const json = await post(R.typesPack, { id: 'weekly-note', as: 'json' });
    assert.equal(json.status, 200, JSON.stringify(json.body));
    assert.equal(json.body.name, 'weekly-note-0.1.0.zip');
    const bytes = Buffer.from(String(json.body.data), 'base64');
    assert.equal(json.body.sha256, sha(bytes));
    assert.equal(json.body.bytes, bytes.length);
    assert.ok(zipEntries(bytes).entries.some((e) => e.name === 'weekly-note/artifact-type.json'));

    const project = tempDir('open-artifacts-share-project-');
    writeTemplate(join(project, '.agents', 'artifact-types', 'site-brief'), 'site-brief');
    const missing = await post(R.typesPack, { id: 'site-brief', as: 'json' });
    assert.equal(missing.body.code, 'not_found');
    const found = await post(R.typesPack, { id: 'site-brief', as: 'json', scope: 'project', project });
    assert.equal(found.status, 200, JSON.stringify(found.body));
    assert.equal(found.body.name, 'site-brief-0.1.0.zip');
  });

  test('a built-in type is not exported', async () => {
    const r = await postRaw(R.typesPack, { id: 'slides' });
    const body = JSON.parse(r.body.toString('utf8')) as { code: string; message: string };
    assert.equal(body.code, 'unsupported');
    assert.match(body.message, /only your own types/);
  });

  test('one that does not pass the share check answers check_failed with the check, and no zip', async () => {
    writeTemplate(join(userTypes, 'weekly-scripts'), 'weekly-scripts', { 'scripts/run.sh': 'echo hi\n' });
    const r = await postRaw(R.typesPack, { id: 'weekly-scripts' });
    assert.equal(r.status, 422);
    const body = JSON.parse(r.body.toString('utf8')) as { code: string; current: { check: { ok: boolean; errors: unknown[] } }; fix: string };
    assert.equal(body.code, 'check_failed');
    assert.equal(body.current.check.ok, false);
    assert.ok(body.current.check.errors.length > 0);
    assert.match(body.fix, /types check weekly-scripts --for-share/);
  });

  test('an exported zip installs on another computer as it is', async () => {
    const r = await postRaw(R.typesPack, { id: 'weekly-note' });
    const preview = await post(R.typesPreview, null, { bytes: r.body, query: 'name=weekly-note-0.1.0.zip&as=weekly-copy' });
    assert.equal(preview.body.id, 'weekly-copy');
    const done = await installPreview(preview, 'weekly-copy');
    assert.equal(done.id, 'weekly-copy');
    assert.ok(existsSync(join(installedRoot, 'weekly-copy', 'starter', 'doc.md')));
  });
});

describe('zips made by hand, and folders', () => {
  test('a zip with its files at its top installs as the folder they make', async () => {
    const at = new Date();
    const entry = (name: string, text: string) => ({ name, file: '', data: Buffer.from(text), size: Buffer.byteLength(text), mode: 0o644, mtime: at });
    const folder = tempDir('open-artifacts-flat-');
    writeTemplate(folder, 'flat-note');
    const names = ['artifact-type.json', 'SKILL.md', 'starter/doc.md'];
    const bytes = await zipBytes(names.map((n) => entry(n, readFileSync(join(folder, n), 'utf8'))));
    const preview = await post(R.typesPreview, null, { bytes, query: 'name=flat-note.zip' });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.id, 'flat-note');
    assert.equal(preview.body.skill.path, 'flat-note/SKILL.md');
    const done = await installPreview(preview);
    assert.ok(existsSync(join(done.dir, 'starter', 'doc.md')));
  });

  test("Finder's zip (one folder, __MACOSX/ and .DS_Store beside it) installs, and says what was left out", async () => {
    const at = new Date();
    const entry = (name: string, text: string) => ({ name, file: '', data: Buffer.from(text), size: Buffer.byteLength(text), mode: 0o644, mtime: at });
    const folder = tempDir('open-artifacts-finder-');
    writeTemplate(folder, 'finder-note');
    const names = ['artifact-type.json', 'SKILL.md', 'starter/doc.md'];
    const bytes = await zipBytes([
      ...names.map((n) => entry(`finder-note/${n}`, readFileSync(join(folder, n), 'utf8'))),
      entry('finder-note/.DS_Store', 'junk'),
      entry('__MACOSX/finder-note/._SKILL.md', 'fork'),
    ]);
    const preview = await post(R.typesPreview, null, { bytes, query: 'name=finder-note.zip' });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.ok(preview.body.warnings.some((w: string) => /Left out/.test(w) && /\.DS_Store/.test(w) && /__MACOSX/.test(w)), JSON.stringify(preview.body.warnings));
    const done = await installPreview(preview);
    assert.equal(existsSync(join(done.dir, '.DS_Store')), false);
  });

  test('a folder (a package someone unpacked) is read as the package it was, dotfiles left out', async () => {
    const folder = join(tempDir('open-artifacts-unpacked-'), 'folder-note');
    writeTemplate(folder, 'folder-note', { '.DS_Store': 'junk', '.git/HEAD': 'ref: x\n' });
    const loaded = await loadTypePackage(folder);
    assert.equal(loaded.source, folder);
    const names = zipEntries(Buffer.from(loaded.bytes)).entries.map((e) => e.name).sort();
    assert.deepEqual(names, ['folder-note/SKILL.md', 'folder-note/artifact-type.json', 'folder-note/starter/doc.md']);
    const read = await readTypePackage(loaded.bytes, loaded.source);
    assert.equal(read.preview.id, 'folder-note');
    await assert.rejects(loadTypePackage(tempDir('open-artifacts-empty-')), /no artifact-type\.json/);
  });
});

describe('a folder of a GitHub repository', () => {
  test('the addresses it is given as', () => {
    assert.deepEqual(parseGithubTypeSource('jim/weekly'), { repo: 'jim/weekly' });
    assert.deepEqual(parseGithubTypeSource('https://github.com/jim/mono/tree/v2/types/weekly'), { repo: 'jim/mono', path: 'types/weekly', ref: 'v2' });
    assert.deepEqual(parseGithubTypeSource('github:jim/mono/types/weekly#v2'), { repo: 'jim/mono', path: 'types/weekly', ref: 'v2' });
    assert.deepEqual(parseGithubTypeSource('https://github.com/jim/mono/blob/main/types/weekly/artifact-type.json'), { repo: 'jim/mono', path: 'types/weekly', ref: 'main' });
    assert.equal(parseGithubTypeSource('https://github.com/jim/mono/releases/download/v1/weekly-1.0.0.zip'), null, "a release's file is a package to download");
    assert.equal(parseGithubTypeSource('./weekly'), null);
    assert.equal(parseGithubTypeSource('https://example.com/weekly.zip'), null);
    assert.equal(githubTypeSourceText({ repo: 'jim/mono', path: 'types/weekly', ref: 'v2' }), 'github:jim/mono/types/weekly#v2');
    assert.equal(githubTypeSourceUrl({ repo: 'jim/weekly' }), 'https://github.com/jim/weekly');
    assert.equal(githubTypeSourceUrl({ repo: 'jim/mono', path: 'types/weekly', ref: 'v2' }), 'https://github.com/jim/mono/tree/v2/types/weekly');
    assert.equal(githubTypeSourceUrl({ repo: 'jim/mono', path: 'types/weekly' }), 'https://github.com/jim/mono/tree/HEAD/types/weekly');
    assert.equal(githubTypeSourceUrl({ repo: 'jim/mono', path: 'types/my kit', ref: 'release/v1' }), 'https://github.com/jim/mono/tree/release/v1/types/my%20kit');
  });

  test('installs at its newest commit (dotfiles left out), and update reads the newer one', async () => {
    const repo = tempDir('open-artifacts-gh-weekly-');
    const uid = writeTemplate(repo, 'gh-weekly', { '.github/workflows/check.yml': 'on: push\n', 'README.md': '# Weekly\n' });
    const first = gh.push('jim/weekly', 'main', repo);
    const preview = await post(R.typesPreview, { url: 'https://github.com/jim/weekly' });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.source, 'github:jim/weekly');
    assert.equal(preview.body.commit, first);
    assert.ok(preview.body.warnings.some((w: string) => /Left out of github:jim\/weekly/.test(w) && /\.github\/workflows\/check\.yml/.test(w)), JSON.stringify(preview.body.warnings));
    const done = await installPreview(preview);
    assert.equal(done.source, 'github:jim/weekly');
    assert.ok(existsSync(join(done.dir, 'README.md')));
    assert.equal(existsSync(join(done.dir, '.github')), false);

    // A new version on main: update previews it, then installs it over the same uid.
    const manifest = JSON.parse(readFileSync(join(repo, 'artifact-type.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(repo, 'artifact-type.json'), JSON.stringify({ ...manifest, uid, version: '0.2.0' }));
    const second = gh.push('jim/weekly', 'main', repo);
    const again = await post(R.typesUpdate, { id: 'gh-weekly' });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.commit, second);
    assert.equal(again.body.version, '0.2.0');
    const updated = await post(R.typesUpdate, { id: 'gh-weekly', sha256: again.body.sha256 });
    assert.equal(updated.status, 200, JSON.stringify(updated.body));
    assert.equal(updated.body.version, '0.2.0');
  });

  test('a folder of a repository, by its page address', async () => {
    const mono = tempDir('open-artifacts-gh-mono-');
    writeTemplate(join(mono, 'types', 'mono-weekly'), 'mono-weekly');
    gh.push('jim/mono', 'v2', mono);
    const preview = await post(R.typesPreview, { url: 'https://github.com/jim/mono/tree/v2/types/mono-weekly' });
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.source, 'github:jim/mono/types/mono-weekly#v2');
    assert.equal(preview.body.files, 3);
  });

  test('a repository that is a marketplace is refused, with the source to add it by', async () => {
    const market = tempDir('open-artifacts-gh-market-');
    writeFileSync(join(market, 'marketplace.json'), JSON.stringify({ name: 'jims', entries: [] }));
    gh.push('jim/market', 'main', market);
    const r = await post(R.typesPreview, { url: 'jim/market' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'is_marketplace');
    assert.equal(r.body.current.marketplace, 'jim/market');
    assert.match(r.body.fix, /marketplace add jim\/market/);
  });

  test('a repository GitHub does not have (or a private one) says so', async () => {
    const r = await post(R.typesPreview, { url: 'jim/nowhere' });
    assert.equal(r.status, 404);
    assert.match(r.body.message, /private/);
    assert.match(r.body.fix, /\.zip/);
  });
});

describe('from the command line', () => {
  let cwd: string;
  let shared: string;

  before(() => {
    cwd = tempDir('open-artifacts-share-cwd-');
    shared = tempDir('open-artifacts-share-files-');
  });

  /** `open-artifacts …` in a folder of its own, and its output as JSON. */
  const cli = async (...args: string[]) => {
    const run = await runTestCli(args, { cwd });
    let json: any = null;
    try {
      json = JSON.parse(run.stdout);
    } catch {
      // not JSON
    }
    return { ...run, json };
  };
  const listed = async (id: string): Promise<Record<string, unknown>> => (await cli('types', 'list')).json.find((t: { id: string }) => t.id === id);

  test('types pack writes <id>-<version>.zip, holding the folder under its id', async () => {
    writeTemplate(join(userTypes, 'cli-note'), 'cli-note');
    // A real process: the zip goes into the folder it runs in.
    const packed = await promisify(execFile)(process.execPath, [BIN, 'types', 'pack', 'cli-note'], { cwd });
    const { file } = JSON.parse(packed.stdout) as { file: string };
    assert.equal(file, join(cwd, 'cli-note-0.1.0.zip'));
    const names = zipEntries(readFileSync(file)).entries.map((e) => e.name).sort();
    assert.deepEqual(names, ['cli-note/SKILL.md', 'cli-note/artifact-type.json', 'cli-note/starter/doc.md']);
  });

  test('types install takes a folder, and a zip made by hand with its files at its top and Finder’s extras', async () => {
    const folder = join(shared, 'cli-folder-note');
    writeTemplate(folder, 'cli-folder-note');
    const fromFolder = await cli('types', 'install', folder, '--yes');
    assert.equal(fromFolder.code, 0, fromFolder.stderr);
    assert.equal(fromFolder.json.id, 'cli-folder-note');
    assert.ok(existsSync(join(installedRoot, 'cli-folder-note', 'starter', 'doc.md')));

    // The zip Finder's Compress makes of the folder's files: at its top, with __MACOSX/ and .DS_Store.
    const flat = join(shared, 'cli-flat-note');
    writeTemplate(flat, 'cli-flat-note');
    const at = new Date();
    const entry = (name: string, text: string) => ({ name, file: '', data: Buffer.from(text), size: Buffer.byteLength(text), mode: 0o644, mtime: at });
    const names = ['artifact-type.json', 'SKILL.md', 'starter/doc.md'];
    const zip = join(shared, 'cli-flat-note.zip');
    writeFileSync(zip, await zipBytes([...names.map((n) => entry(n, readFileSync(join(flat, n), 'utf8'))), entry('.DS_Store', 'junk'), entry('__MACOSX/._SKILL.md', 'fork')]));
    const fromZip = await cli('types', 'install', zip, '--yes');
    assert.equal(fromZip.code, 0, fromZip.stderr);
    assert.equal(fromZip.json.id, 'cli-flat-note');
    assert.match(fromZip.stderr, /Left out \(a type to share never holds them\): .*__MACOSX/);
    assert.deepEqual(readdirSync(join(installedRoot, 'cli-flat-note')).sort(), ['SKILL.md', 'artifact-type.json', 'starter']);
  });

  test('types install owner/repo/path installs a template’s folder of a GitHub repository; types update reads the newest commit', async () => {
    const repo = join(shared, 'templates');
    const uid = writeTemplate(join(repo, 'podcast-digest'), 'podcast-digest');
    writeFileSync(join(repo, 'README.md'), '# Templates\n');
    const first = gh.push('jim/templates', 'main', repo);
    const installed = await cli('types', 'install', 'jim/templates/podcast-digest', '--yes');
    assert.equal(installed.code, 0, installed.stderr);
    assert.equal(installed.json.id, 'podcast-digest');
    assert.match(installed.stderr, /github:jim\/templates\/podcast-digest/);
    const here = await listed('podcast-digest');
    assert.equal(here.source, 'installed');
    assert.equal(here.installedFrom, 'github:jim/templates/podcast-digest');
    assert.equal(here.version, '0.1.0');
    assert.ok(gh.requests.some((path) => path.includes(`/raw/jim/templates/${first}/podcast-digest/artifact-type.json`)), 'read at the commit');

    // A new commit with version 0.2.0: types update reads it there.
    const file = join(repo, 'podcast-digest', 'artifact-type.json');
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as object), uid, version: '0.2.0' }));
    gh.push('jim/templates', 'main', repo);
    const updated = await cli('types', 'update', 'podcast-digest', '--yes');
    assert.equal(updated.code, 0, updated.stderr);
    assert.equal((await listed('podcast-digest')).version, '0.2.0');
  });

  test('a repository that is a marketplace is not installed as one template: it says to add it', async () => {
    const market = join(shared, 'market');
    writeTemplate(join(market, 'types', 'memo'), 'memo');
    writeFileSync(join(market, 'marketplace.json'), JSON.stringify({ schema: 1, name: 'team', entries: [{ source: './types/memo' }] }));
    gh.push('jim/team-market', 'main', market);
    const refused = await cli('types', 'install', 'jim/team-market', '--yes');
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /marketplace/);
    assert.match(refused.stderr, /open-artifacts marketplace add/);
    assert.equal(existsSync(join(installedRoot, 'memo')), false);

    const missing = await cli('types', 'install', 'jim/no-such-repo', '--yes');
    assert.notEqual(missing.code, 0);
    assert.match(missing.stderr, /not there|private/);
  });
});

describe('the guide to making a template', () => {
  test('quickstart for new-template names the guide on this computer and where it is published', async () => {
    const out = await api<ToolCallResult>(state, 'tools.call', { name: 'Artifact', arguments: { action: 'quickstart', intent: 'a template', type: 'new-template' }, caller: { harness: 'dsh', session: 's-t', workspace } });
    const error = out.error as { code?: string; message?: string; fix?: string } | undefined;
    const current = (out as { current?: { guide: string | null; guide_url: string } }).current;
    assert.equal(error?.code, 'type_missing');
    assert.match(String(error?.message), /new-template is not a type/);
    const guide = authoringGuide('new-template');
    assert.ok(guide && existsSync(guide), 'the guide is found from the daemon');
    assert.equal(current?.guide, guide);
    assert.match(String(error?.fix), /new-template\.md/);
    assert.match(String(error?.fix), /types new <id> --base/);
    assert.equal(current?.guide_url, 'https://open-artifacts.ai/llms/skills/open-artifacts/reference/new-template.md');
  });

  test('a new template comes with a prompt that leaves nothing for the person to fill in', async () => {
    const made = await post(R.typesNew, { id: 'prompt-note', base: 'docs' });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.doesNotMatch(made.body.prompt, /<say/);
    assert.match(made.body.prompt, /\/open-artifacts new-template/);
    assert.match(made.body.prompt, /types check prompt-note --for-share/);
    assert.match(made.body.prompt, /example artifact/);
  });

  test('new-template is no type id', async () => {
    const r = await post(R.typesNew, { id: 'new-template', base: 'docs' });
    assert.equal(r.body.code, 'invalid_argument');
  });
});
