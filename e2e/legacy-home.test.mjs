// The names on disk and in the environment from before 0.23, when Open Artifacts was "Open Artifact", which a person's
// machine still has: a real daemon (`open-artifacts daemon run`, from source) and the `open-artifacts` command line,
// each case with a temporary HOME of its own (never this computer's home). `note` is a static user type, so nothing
// has to be built.
//
//  (a) A library in the old home, `~/.agents/open-artifact`, and no new one: the daemon moves it to
//      `~/.agents/open-artifacts`, leaves a link where it was, and its artifact is still listed.
//  (b) The old variables (`OPEN_ARTIFACT_HOME`, `OPEN_ARTIFACT_HOME_WORKSPACE`, …), as an adapter of 0.22 sets them:
//      the daemon and the command line use that home and that Open Artifacts folder.
//  (c) A project's old settings file, `.agents/open-artifact/settings.json`: its folder is used, `config set --project`
//      writes to it (making no new file), and a new `.agents/open-artifacts/settings.json` comes before it.
//  (d) Both homes are folders: the old one is used and nothing is moved; the daemon's log and `doctor` say so.
//
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { until } from './lib/http.mjs';
import { repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 120000 };
const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const skip = spawnSync('git', ['--version']).status === 0 ? false : 'git is not installed';
// What of the runner's environment a case keeps: the rest of our variables (by either name) would name a home, a
// daemon or a session.
const KEEP = new Set(['OPEN_ARTIFACTS_APP_HOME', 'OPEN_ARTIFACTS_PASEO', 'OPEN_ARTIFACTS_ORCA']);

/** A TCP port nobody listens on now. */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

describe('names from before 0.23: the old home, the old variables, a project\'s old settings file', { skip }, () => {
  const daemons = [];

  /**
   * A case's own world: a temporary HOME (`user`), a static `note` type, and `env` for every process of the case.
   * `vars` are added to it (by their old names when the case tests those).
   */
  const world = (label, vars) => {
    const root = tmpDir(`legacy-${label}`);
    const user = path.join(root, 'user');
    const types = path.join(root, 'types');
    const note = path.join(types, 'note');
    fs.mkdirSync(note, { recursive: true });
    fs.mkdirSync(user);
    fs.writeFileSync(path.join(note, 'artifact-type.json'), JSON.stringify({ name: 'Note', description: 'A one-page note as a local HTML file.', when: 'The person wants a short note.' }));
    fs.writeFileSync(path.join(note, 'index.html'), '<!doctype html><meta charset="utf-8"><title>note</title><h1>A note</h1>\n');
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (/^OPEN_ARTIFACTS?_/.test(name) && !KEEP.has(name)) delete env[name];
    Object.assign(env, {
      HOME: user,
      USERPROFILE: user,
      OPEN_ARTIFACTS_USER_TYPES: types,
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'type-servers'),
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
      OPEN_ARTIFACTS_HOME_WORKSPACE: path.join(root, 'workspace'),
      ...vars(root, user),
    });
    const work = path.join(root, 'work');
    fs.mkdirSync(work);
    return { root, user, env, work, newHome: path.join(user, '.agents', 'open-artifacts'), oldHome: path.join(user, '.agents', 'open-artifact') };
  };

  /** A daemon of the world's own, on a port of its own; resolves once its home (`home`) has its `daemon.json`. */
  const startDaemon = async (w, home) => {
    const port = await freePort();
    const d = { log: '' };
    d.child = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(port)], { env: w.env, cwd: w.root, stdio: ['ignore', 'pipe', 'pipe'] });
    d.child.stdout.on('data', chunk => (d.log += chunk));
    d.child.stderr.on('data', chunk => (d.log += chunk));
    d.stop = async () => {
      if (d.child.exitCode !== null || d.child.signalCode !== null) return;
      const exited = new Promise(resolve => d.child.once('exit', resolve));
      d.child.kill('SIGTERM');
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 5000))]);
      if (d.child.exitCode === null && d.child.signalCode === null) d.child.kill('SIGKILL');
    };
    daemons.push(d);
    assert.ok(await until(() => fs.existsSync(path.join(home, 'daemon.json')), 30000), `the daemon did not start in ${home}:\n${d.log}`);
    return d;
  };

  const cli = (w, cwd, args) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd, env: w.env, encoding: 'utf8', timeout: 60000 });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const artifact = (w, cwd, args) => {
    const r = cli(w, cwd, ['artifact', JSON.stringify(args), '--session', 's1']);
    try {
      return JSON.parse(r.stdout);
    } catch {
      return assert.fail(`artifact ${JSON.stringify(args)}: ${r.stdout}${r.stderr}`);
    }
  };
  const make = (w, cwd, title) => {
    const made = artifact(w, cwd, { action: 'publish', type_url: 'open-artifacts://type/note', title, open: 'never' });
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    return made;
  };
  const titles = (w, cwd) => (artifact(w, cwd, { action: 'list' }).artifacts ?? []).map(a => a.title).sort();
  const config = (w, cwd, ...args) => {
    const r = cli(w, cwd, ['config', ...args]);
    assert.equal(r.code, 0, `config ${args.join(' ')}: ${r.stdout}${r.stderr}`);
    return r.stdout.trim();
  };

  after(async () => {
    for (const d of daemons) await d.stop();
  });

  it('(a) a library in the old home is moved to the new one, a link is left where it was, and its artifact is still listed', T, async () => {
    // A library made by a daemon, then put where every install before 0.23 kept it.
    const w = world('moved', () => ({}));
    const seed = path.join(w.root, 'seed');
    const first = await startDaemon({ ...w, env: { ...w.env, OPEN_ARTIFACTS_HOME: seed } }, seed);
    make({ ...w, env: { ...w.env, OPEN_ARTIFACTS_HOME: seed } }, w.work, 'Ferry timetable');
    await first.stop();
    fs.rmSync(path.join(seed, 'daemon.json'), { force: true });
    fs.mkdirSync(path.dirname(w.oldHome), { recursive: true });
    fs.renameSync(seed, w.oldHome);
    assert.equal(fs.existsSync(w.newHome), false);

    // A daemon of this version, with no home named: the old home is moved.
    const d = await startDaemon(w, w.newHome);
    assert.ok(fs.lstatSync(w.newHome).isDirectory() && !fs.lstatSync(w.newHome).isSymbolicLink(), 'the new home is a folder');
    assert.ok(fs.lstatSync(w.oldHome).isSymbolicLink(), 'the old home is a link now');
    assert.equal(fs.realpathSync(w.oldHome), fs.realpathSync(w.newHome));
    assert.match(fs.readFileSync(path.join(w.newHome, 'logs', 'daemon.log'), 'utf8'), /Moved the home .* now links to it/);
    assert.deepEqual(titles(w, w.work), ['Ferry timetable']);
    // A process started later finds the new home (the old one only links to it): the same daemon, nothing moved again.
    const status = JSON.parse(cli(w, w.work, ['daemon', 'status']).stdout);
    assert.equal(status.running, true);
    assert.equal(status.home, w.newHome);
    assert.ok(fs.lstatSync(w.oldHome).isSymbolicLink());
    await d.stop();
  });

  it('(b) the old variables, as an adapter of 0.22 sets them: their home and their Open Artifacts folder', T, async () => {
    const w = world('old-vars', (root) => ({
      OPEN_ARTIFACTS_HOME: path.join(root, 'old-named-home'),
      OPEN_ARTIFACTS_HOME_WORKSPACE: path.join(root, 'old-named-workspace'),
    }));
    // Every one of our variables by its old name only.
    for (const name of Object.keys(w.env)) {
      if (!name.startsWith('OPEN_ARTIFACTS_') || KEEP.has(name)) continue;
      w.env[`OPEN_ARTIFACT_${name.slice('OPEN_ARTIFACTS_'.length)}`] = w.env[name];
      delete w.env[name];
    }
    assert.equal(w.env.OPEN_ARTIFACT_HOME, path.join(w.root, 'old-named-home'));
    const home = path.join(w.root, 'old-named-home');
    const d = await startDaemon(w, home);
    const made = make(w, w.work, 'Tide tables');
    assert.ok(made.root.startsWith(path.join(w.root, 'old-named-workspace') + path.sep), made.root);
    assert.deepEqual(titles(w, w.work), ['Tide tables']);
    assert.equal(JSON.parse(cli(w, w.work, ['daemon', 'status']).stdout).home, home);
    assert.equal(fs.existsSync(path.join(w.user, '.agents')), false, 'no home under HOME');
    assert.equal(fs.existsSync(path.join(w.user, 'OpenArtifacts')), false, 'no Open Artifacts folder under HOME');
    await d.stop();
  });

  it("(c) a project's old settings file: its folder is used, config set --project writes to it, a new file comes first", T, async () => {
    const w = world('project', (root) => ({ OPEN_ARTIFACTS_HOME: path.join(root, 'home') }));
    const d = await startDaemon(w, path.join(w.root, 'home'));
    const repo = path.join(w.root, 'atlas');
    fs.mkdirSync(repo);
    const git = (...args) => {
      const r = spawnSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
      assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    };
    git('init', '-q');
    fs.writeFileSync(path.join(repo, 'README.md'), '# atlas\n');
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    const oldFile = path.join(repo, '.agents', 'open-artifact', 'settings.json');
    const newFile = path.join(repo, '.agents', 'open-artifacts', 'settings.json');
    fs.mkdirSync(path.dirname(oldFile), { recursive: true });
    fs.writeFileSync(oldFile, JSON.stringify({ artifactsLocation: 'workspace', artifactsDir: 'docs/made' }));
    const inner = path.join(repo, 'maps');
    fs.mkdirSync(inner);

    assert.equal(make(w, inner, 'Coast map').root, path.join(repo, 'docs', 'made', 'coast-map'));
    assert.deepEqual(JSON.parse(config(w, inner, 'list')).values.artifactsDir, { value: 'docs/made', source: 'project' });
    // The person's repository keeps its file where it is: the change goes into it, and no new file is made.
    config(w, inner, 'set', 'artifactsDir', 'docs/kept', '--project');
    assert.deepEqual(JSON.parse(fs.readFileSync(oldFile, 'utf8')), { artifactsLocation: 'workspace', artifactsDir: 'docs/kept' });
    assert.equal(fs.existsSync(newFile), false);
    assert.equal(make(w, inner, 'Coast map').root, path.join(repo, 'docs', 'kept', 'coast-map'));
    // A file by the new name comes before the old one.
    fs.mkdirSync(path.dirname(newFile), { recursive: true });
    fs.writeFileSync(newFile, JSON.stringify({ artifactsLocation: 'workspace', artifactsDir: 'docs/new' }));
    assert.equal(make(w, inner, 'Coast map').root, path.join(repo, 'docs', 'new', 'coast-map'));
    await d.stop();
  });

  it('(d) both homes are folders: the old one is used, nothing is moved, and the log and doctor say so', T, async () => {
    const w = world('both', () => ({}));
    fs.mkdirSync(w.oldHome, { recursive: true });
    fs.mkdirSync(w.newHome, { recursive: true });
    fs.writeFileSync(path.join(w.newHome, 'kept.txt'), 'made by hand\n');
    const d = await startDaemon(w, w.oldHome);
    assert.equal(fs.existsSync(path.join(w.newHome, 'daemon.json')), false);
    assert.ok(!fs.lstatSync(w.oldHome).isSymbolicLink() && !fs.lstatSync(w.newHome).isSymbolicLink(), 'nothing moved');
    assert.ok(fs.existsSync(path.join(w.newHome, 'kept.txt')));
    assert.match(fs.readFileSync(path.join(w.oldHome, 'logs', 'daemon.log'), 'utf8'), /Both .* exist: using /);
    make(w, w.work, 'Harbour plan');
    assert.deepEqual(titles(w, w.work), ['Harbour plan']);
    assert.equal(JSON.parse(cli(w, w.work, ['daemon', 'status']).stdout).home, w.oldHome);
    const r = cli(w, w.work, ['doctor', '--json']);
    const report = JSON.parse(r.stdout);
    const home = report.findings.find(f => f.id === 'home');
    assert.equal(home?.status, 'warn', JSON.stringify(home));
    assert.match(home.message, /Both /);
    assert.match(home.fix, /Keep one of them/);
    await d.stop();
  });
});
