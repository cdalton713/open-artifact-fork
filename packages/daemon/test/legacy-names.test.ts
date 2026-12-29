/**
 * The names on disk from before 0.23, when Open Artifacts was "Open Artifact", that the daemon still reads
 * (`src/legacy.ts`): a project's settings file `.agents/open-artifact/settings.json`, the marker of a project's folder
 * `.open-artifact-project.json`, the person's Open Artifacts folder `~/OpenArtifact`, the machine policy file, the old
 * home in `doctor`, and the variables a type server gets by both names.
 */
import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, test } from 'node:test';
import { PROJECT_SETTINGS_FILE } from '@openartifactsai/protocol';
import { configList, configSet } from '../src/config.ts';
import { LEGACY_HOME_PROJECT_MARKER, LEGACY_PROJECT_SETTINGS_FILE, legacyMachinePolicyFile, newOrLegacy } from '../src/legacy.ts';
import { files } from '../src/paths.ts';
import { HOME_PROJECT_MARKER, homeProjectDir, projectOf } from '../src/project.ts';
import { machinePolicyFile } from '../src/runtime.ts';
import { TypeServers } from '../src/servers.ts';
import { artifactsPlacement, loadSettings } from '../src/settings.ts';
import { slugify } from '../src/store.ts';
import { readTypeFolder } from '../src/types.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));

function repo(): string {
  const dir = tempDir('oa-legacy-repo-');
  mkdirSync(join(dir, '.git'));
  return dir;
}

function write(file: string, settings: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(settings));
}

const read = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

beforeEach(() => rmSync(files.settings(), { force: true }));

describe("a project's settings file by its name before 0.23", () => {
  test('read when the new one is not there; the new one first when both are', () => {
    const top = repo();
    const inner = join(top, 'packages', 'app');
    mkdirSync(inner, { recursive: true });
    const old = join(top, LEGACY_PROJECT_SETTINGS_FILE);
    write(old, { artifactsLocation: 'workspace', artifactsDir: 'docs/old' });
    const info = projectOf(inner);
    assert.equal(info.configDir, top);
    assert.equal(info.configFile, old);
    const placed = artifactsPlacement(inner);
    assert.equal(placed.locationSource, 'project');
    assert.equal(placed.layers.project.artifactsDir, 'docs/old');
    assert.deepEqual(configList(inner, null).values.artifactsDir, { value: 'docs/old', source: 'project' });

    write(join(top, PROJECT_SETTINGS_FILE), { artifactsLocation: 'workspace', artifactsDir: 'docs/new' });
    assert.equal(projectOf(inner).configFile, join(top, PROJECT_SETTINGS_FILE));
    assert.equal(artifactsPlacement(inner).layers.project.artifactsDir, 'docs/new');
  });

  test('a nearer old file inside the checkout makes its folder the project, as a new one would', () => {
    const top = repo();
    const pkg = join(top, 'packages', 'app');
    mkdirSync(join(pkg, 'src'), { recursive: true });
    write(join(top, PROJECT_SETTINGS_FILE), {});
    write(join(pkg, LEGACY_PROJECT_SETTINGS_FILE), { artifactsDir: 'decks' });
    const info = projectOf(join(pkg, 'src'));
    assert.equal(info.configDir, pkg);
    assert.equal(info.configFile, join(pkg, LEGACY_PROJECT_SETTINGS_FILE));
  });

  test('config set --project writes to the old file when only it is there, and makes no new one', () => {
    const top = repo();
    const inner = join(top, 'src');
    mkdirSync(inner);
    const old = join(top, LEGACY_PROJECT_SETTINGS_FILE);
    write(old, { artifactsLocation: 'workspace' });
    const done = configSet({ key: 'artifactsDir', value: 'docs/kept', scope: 'project', workspace: inner });
    assert.equal(done.file, old);
    assert.deepEqual(read(old), { artifactsLocation: 'workspace', artifactsDir: 'docs/kept' });
    assert.equal(existsSync(join(top, PROJECT_SETTINGS_FILE)), false);
    assert.equal(existsSync(join(top, '.agents', 'open-artifacts')), false);
    // A checkout with no file at all gets the new name.
    const fresh = repo();
    assert.equal(configSet({ key: 'artifactsDir', value: 'x', scope: 'project', workspace: fresh }).file, join(fresh, PROJECT_SETTINGS_FILE));
    assert.equal(existsSync(join(fresh, LEGACY_PROJECT_SETTINGS_FILE)), false);
  });
});

describe("the marker of a project's folder made before 0.23", () => {
  test('a folder that carries the old marker is that project\'s; a new folder gets the new marker only', () => {
    const base = tempDir('oa-legacy-home-ws-');
    const project = repo();
    const dir = join(base, slugify(basename(project)));
    write(join(dir, LEGACY_HOME_PROJECT_MARKER), { project });
    writeFileSync(join(dir, 'an-artifact.txt'), 'kept');
    assert.equal(homeProjectDir(base, project), dir);
    assert.equal(existsSync(join(dir, HOME_PROJECT_MARKER)), false, 'the folder is left as it was');

    const other = repo();
    const made = homeProjectDir(base, other);
    assert.ok(existsSync(join(made, HOME_PROJECT_MARKER)));
    assert.equal(existsSync(join(made, LEGACY_HOME_PROJECT_MARKER)), false);
  });

  test("another project's old marker keeps that folder theirs", () => {
    const base = tempDir('oa-legacy-home-ws-');
    const one = join(tempDir('oa-legacy-a-'), 'site');
    const two = join(tempDir('oa-legacy-b-'), 'site');
    mkdirSync(one);
    mkdirSync(two);
    write(join(base, 'site', LEGACY_HOME_PROJECT_MARKER), { project: one });
    assert.match(basename(homeProjectDir(base, two)), /^site-[0-9a-f]{4}$/);
    assert.equal(homeProjectDir(base, one), join(base, 'site'));
  });
});

describe("the person's Open Artifacts folder when nothing is saved", () => {
  test('~/OpenArtifact while only that one is there, else ~/OpenArtifacts', () => {
    const user = tempDir('oa-legacy-user-');
    const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, OPEN_ARTIFACTS_HOME_WORKSPACE: process.env.OPEN_ARTIFACTS_HOME_WORKSPACE };
    process.env.HOME = user;
    process.env.USERPROFILE = user;
    delete process.env.OPEN_ARTIFACTS_HOME_WORKSPACE;
    try {
      assert.equal(loadSettings().homeWorkspace, join(user, 'OpenArtifacts'));
      mkdirSync(join(user, 'OpenArtifact'));
      assert.equal(loadSettings().homeWorkspace, join(user, 'OpenArtifact'));
      mkdirSync(join(user, 'OpenArtifacts'));
      assert.equal(loadSettings().homeWorkspace, join(user, 'OpenArtifacts'));
      // A folder the person saved is theirs, whatever is there.
      writeFileSync(files.settings(), JSON.stringify({ homeWorkspace: '~/Elsewhere' }));
      assert.equal(loadSettings().homeWorkspace, join(user, 'Elsewhere'));
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

describe('the machine policy file by its place before 0.23', () => {
  test('the old place on each platform', () => {
    assert.equal(legacyMachinePolicyFile({}, 'darwin'), '/Library/Application Support/Open Artifact/policy.json');
    assert.equal(legacyMachinePolicyFile({}, 'linux'), '/etc/open-artifact/policy.json');
    assert.equal(legacyMachinePolicyFile({ ProgramData: 'D:\\Data' }, 'win32'), 'D:\\Data\\Open Artifact\\policy.json');
    assert.equal(legacyMachinePolicyFile({}, 'win32'), win32.join('C:\\ProgramData', 'Open Artifact', 'policy.json'));
  });

  test('the new file, else the old one when only it is there', () => {
    const dir = tempDir('oa-legacy-policy-');
    const fresh = join(dir, 'new.json');
    const old = join(dir, 'old.json');
    assert.equal(newOrLegacy(fresh, old), fresh, 'neither: the new one');
    writeFileSync(old, '{}');
    assert.equal(newOrLegacy(fresh, old), old);
    writeFileSync(fresh, '{}');
    assert.equal(newOrLegacy(fresh, old), fresh);
  });

  test('OPEN_ARTIFACTS_MACHINE_POLICY still names the file; otherwise the new place on Windows', () => {
    assert.equal(machinePolicyFile({ OPEN_ARTIFACTS_MACHINE_POLICY: '/x/policy.json' }, 'darwin'), '/x/policy.json');
    assert.equal(machinePolicyFile({ ProgramData: 'D:\\Nowhere' }, 'win32'), 'D:\\Nowhere\\Open Artifacts\\policy.json');
  });
});

describe('doctor: the home from before 0.23', () => {
  /** `open-artifacts doctor --json` with `user` as the person's home folder and no home named. */
  const doctorHome = (user: string): { status: string; message: string; fix?: string } => {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: user, USERPROFILE: user };
    delete env.OPEN_ARTIFACTS_HOME;
    const r = spawnSync(process.execPath, [BIN, 'doctor', '--json'], { env, cwd: user, encoding: 'utf8', timeout: 60_000 });
    const report = JSON.parse(r.stdout) as { findings: Array<{ id: string; status: string; message: string; fix?: string }> };
    return report.findings.find((finding) => finding.id === 'home')!;
  };

  test('both homes are folders: a warning that says the old one is used, and how to keep one', () => {
    const user = tempDir('oa-legacy-doctor-');
    mkdirSync(join(user, '.agents', 'open-artifact'), { recursive: true });
    mkdirSync(join(user, '.agents', 'open-artifacts'), { recursive: true });
    const home = doctorHome(user);
    assert.equal(home.status, 'warn', JSON.stringify(home));
    assert.match(home.message, /^Both .*open-artifact .* exist: using .*open-artifact and moving nothing/);
    assert.match(home.fix ?? '', /Keep one of them/);
  });

  test('the old home alone: moved, and said so', () => {
    const user = tempDir('oa-legacy-doctor-');
    mkdirSync(join(user, '.agents', 'open-artifact'), { recursive: true });
    const home = doctorHome(user);
    assert.equal(home.status, 'ok', JSON.stringify(home));
    assert.match(home.message, /Moved the home .* now links to it/);
  });
});

describe('a type server gets every variable by both names', () => {
  test("the daemon's and its manifest's, a manifest's old name included", async () => {
    const dir = join(tempDir('open-artifacts-types-'), 'old-sdk');
    mkdirSync(dir);
    const seen = join(dir, 'env.json');
    // A type server built with an SDK from before 0.23 reads the old names only.
    writeFileSync(
      join(dir, 'server.mjs'),
      `
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^OPEN_ARTIFACTS?_/.test(k)));
writeFileSync(${JSON.stringify(seen)}, JSON.stringify(env));
const secret = process.env.OPEN_ARTIFACT_SECRET;
const server = createServer((req, res) => {
  if (req.headers.authorization !== 'Bearer ' + secret) return void res.writeHead(401).end();
  if (req.url === '/__open-artifacts/health') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"openArtifacts":1}');
  if (req.url === '/__open-artifacts/open') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"url":"/page"}');
  res.writeHead(404).end();
});
server.listen(Number(process.env.OPEN_ARTIFACT_PORT) || 0, '127.0.0.1', () => {
  console.log(JSON.stringify({ openArtifacts: 'ready', url: 'http://127.0.0.1:' + server.address().port + '/' }));
});
process.once('SIGTERM', () => { server.close(); process.exit(0); });
`,
    );
    writeFileSync(
      join(dir, 'artifact-type.json'),
      JSON.stringify({ name: 'Old SDK', description: 'A test type.', entry: { start: { command: 'node', args: ['server.mjs'], env: { OPEN_ARTIFACT_FLAVOUR: 'from-manifest' } }, open: true } }),
    );
    const servers = new TypeServers({ daemonUrl: () => 'http://127.0.0.1:9', tokenFor: () => 't', version: '0.0.0', log: () => undefined });
    try {
      const type = readTypeFolder(dir, { root: dir, scope: 'user', trusted: true })!;
      const page = await servers.open(type, { id: 'a1', root: dir, title: 'A' }, { shell: 'http://127.0.0.1:9' });
      assert.match(page.url, /\/page$/);
      const env = read(seen) as Record<string, string>;
      assert.equal(env.OPEN_ARTIFACTS_HOME, TEST_HOME);
      assert.equal(env.OPEN_ARTIFACT_HOME, TEST_HOME);
      assert.ok(env.OPEN_ARTIFACT_SECRET && env.OPEN_ARTIFACT_SECRET === env.OPEN_ARTIFACTS_SECRET);
      assert.equal(env.OPEN_ARTIFACT_PORT, env.OPEN_ARTIFACTS_PORT);
      assert.equal(env.OPEN_ARTIFACTS_FLAVOUR, 'from-manifest');
      assert.equal(env.OPEN_ARTIFACT_FLAVOUR, 'from-manifest');
      for (const [name, value] of Object.entries(env)) {
        if (!name.startsWith('OPEN_ARTIFACT_')) continue;
        assert.equal(env[`OPEN_ARTIFACTS_${name.slice('OPEN_ARTIFACT_'.length)}`], value, `${name} has its new name too`);
      }
    } finally {
      servers.closeAll();
      await servers.drained();
    }
  });
});
