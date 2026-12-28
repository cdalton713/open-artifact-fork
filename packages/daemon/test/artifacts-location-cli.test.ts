/**
 * Where a session's new artifacts go, from the command line: an in-process daemon with a temporary HOME and no
 * settings, real Git checkouts (`git init`, `git worktree add`), and the `open-artifacts` command line (in-process) run
 * in them as an agent's session would (`artifact '{…}'`) and as the person would (`config set`). `note` is a static user
 * type, so nothing has to be built.
 *
 *  (a) With nothing set, a session of an app without a profile (the command line itself): the artifact goes under the
 *      person's Open Artifacts folder, `~/OpenArtifacts/<project>/<slug>`, and the checkout stays clean.
 *  (b) A session of an app whose profile keeps artifacts in the workspace (`--harness claude-code`): the checkout's
 *      `artifacts/<slug>`, with a `.gitignore` the daemon wrote, so the checkout stays clean there too.
 *  (c) `location`, for one artifact, either way; a `folder` still wins.
 *  (d) `open-artifacts config set artifactsLocation home`: the person's own choice comes before the app's default, and
 *      `config unset` gives the default back. An agent's session may not change it.
 *  (e) The project's settings file (`.agents/open-artifacts/settings.json`): its folder for everyone, from a folder
 *      deep in the checkout; keys that are not a project's are ignored; the person's `--local` entry comes before it.
 *  (f) A linked worktree is the same project: the same folder under the Open Artifacts folder, and its sessions list
 *      the project's artifacts; a session in another checkout does not.
 *  (g) Two projects with the same folder name get two folders under the Open Artifacts folder.
 *  (h) `open-artifacts doctor` says where an app's sessions keep new artifacts in a checkout and who chose it, warns
 *      when home was chosen for an app that keeps its agent to the working folder, and names a project file's unused keys.
 *
 * The library page's part (a card names its project, and the list narrows to one) is `e2e/artifacts-location.test.mjs`.
 */

import { tempDir, TEST_HOME } from './helpers.ts';
import { runTestCli, type CliRunResult } from './cli-helper.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { DoctorFinding, DoctorReport } from '../src/doctor.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const skip = spawnSync('git', ['--version']).status === 0 ? false : 'git is not installed';

interface Who {
  harness?: string;
  session?: string;
}

/** A temporary folder by the name Git gives it: on Windows the temporary folder may be named in its short form (`RUNNER~1`). */
const gitDir = (prefix: string): string => fs.realpathSync.native(tempDir(prefix));
const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));

describe('where new artifacts go: the Open Artifacts folder, the workspace, and the settings that choose', { skip }, () => {
  let daemon: Daemon;
  let userHome: string;
  let openArtifacts: string;
  const settings = path.join(TEST_HOME, 'settings.json');

  const git = (cwd: string, ...args: string[]): string => {
    const r = spawnSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  /** A checkout with one commit, in a folder called `name`. */
  const checkout = (name: string): string => {
    const dir = path.join(gitDir('open-artifacts-location-'), name);
    fs.mkdirSync(dir);
    git(dir, 'init', '-q');
    fs.writeFileSync(path.join(dir, 'README.md'), `# ${name}\n`);
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'first');
    return dir;
  };
  /** What `git status` shows as changed or untracked. */
  const dirty = (dir: string): string => git(dir, 'status', '--porcelain').trim();

  /** The command line, run in `cwd`. `env` adds variables (an agent app's, to run it as an agent would). */
  const cli = (cwd: string, args: string[], env: Record<string, string> = {}): Promise<CliRunResult> => runTestCli(args, { cwd, env });
  /** An `Artifact` call from a session working in `cwd`; `harness` is the app (none: the command line's own `cli`). */
  const artifact = async (cwd: string, args: Record<string, unknown>, { harness, session = 's1' }: Who = {}): Promise<Record<string, any>> => {
    const r = await cli(cwd, ['artifact', JSON.stringify(args), '--session', session, ...(harness ? ['--harness', harness] : [])]);
    try {
      return JSON.parse(r.stdout) as Record<string, any>;
    } catch {
      return assert.fail(`artifact ${JSON.stringify(args)}: ${r.stdout}${r.stderr}`);
    }
  };
  const make = async (cwd: string, title: string, who: Who = {}, extra: Record<string, unknown> = {}): Promise<Record<string, any>> => {
    const made = await artifact(cwd, { action: 'publish', type_url: 'open-artifacts://type/note', title, open: 'never', ...extra }, who);
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    return made;
  };
  const titles = async (cwd: string, who: Who = {}): Promise<string[]> =>
    (((await artifact(cwd, { action: 'list' }, who)).artifacts ?? []) as Array<{ title: string }>).map((a) => a.title).sort();
  const config = async (cwd: string, ...args: string[]): Promise<string> => {
    const r = await cli(cwd, ['config', ...args]);
    assert.equal(r.code, 0, `config ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };

  before(async () => {
    userHome = gitDir('open-artifacts-location-user-');
    openArtifacts = path.join(userHome, 'OpenArtifacts');
    // The defaults are what is tested: `~` is a folder of the test, and nothing names the Open Artifacts folder, the app
    // or the session.
    process.env.HOME = userHome;
    process.env.USERPROFILE = userHome;
    for (const name of ['OPEN_ARTIFACTS_HOME_WORKSPACE', 'OPEN_ARTIFACTS_WORKSPACE_FOLDERS_ONLY', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_PORT']) {
      delete process.env[name];
    }
    // The apps' own settings are looked for under that `~` too.
    for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) delete process.env[name];
    const note = path.join(process.env.OPEN_ARTIFACTS_USER_TYPES!, 'note');
    fs.mkdirSync(note, { recursive: true });
    fs.writeFileSync(path.join(note, 'artifact-type.json'), JSON.stringify({ name: 'Note', description: 'A one-page note as a local HTML file.', when: 'The person wants a short note.' }));
    fs.writeFileSync(path.join(note, 'index.html'), '<!doctype html><title>Note</title><h1>Weekend in the hills</h1>\n');

    const shellDir = path.join(tempDir('open-artifacts-location-shell-'), 'shell');
    fs.mkdirSync(shellDir);
    daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: path.join(shellDir, 'no-home') });
  });

  after(async () => {
    daemon?.close();
    await daemon?.drained();
  });

  it("(a) nothing set, an app without a profile: under the person's Open Artifacts folder, and the checkout stays clean", async () => {
    const repo = checkout('shop');
    const inner = path.join(repo, 'packages', 'app');
    fs.mkdirSync(inner, { recursive: true });
    const made = await make(inner, 'Launch plan');
    assert.equal(made.root, path.join(openArtifacts, 'shop', 'launch-plan'));
    assert.ok(fs.existsSync(path.join(made.root, '.artifact.json')));
    assert.match((made.notes ?? []).join('\n'), /outside your working folder/);
    assert.deepEqual(readJson(path.join(openArtifacts, 'shop', '.open-artifacts-project.json')), { project: repo });
    assert.equal(dirty(repo), '');
    assert.equal(fs.existsSync(path.join(repo, 'artifacts')), false);
    assert.equal(await config(inner, 'get', 'artifactsLocation'), 'home');
    // The session finds it again, from any folder of the project.
    assert.deepEqual(await titles(repo), ['Launch plan']);
  });

  it("(b) an app whose profile keeps artifacts in the workspace: the checkout's artifacts/, kept out of git", async () => {
    const repo = checkout('site');
    const who = { harness: 'claude-code' };
    const made = await make(repo, 'Home page', who);
    assert.equal(made.root, path.join(repo, 'artifacts', 'home-page'));
    assert.doesNotMatch((made.notes ?? []).join('\n'), /outside your working folder/);
    assert.match(fs.readFileSync(path.join(repo, 'artifacts', '.gitignore'), 'utf8'), /^\*$/m);
    assert.equal(dirty(repo), '', 'the artifacts folder ignores itself');
    assert.equal(fs.existsSync(path.join(openArtifacts, 'site')), false);
    assert.equal(await config(repo, 'get', 'artifactsLocation', '--harness', 'claude-code'), 'workspace');
    // A folder the person already keeps (and tracks) is theirs: nothing is added to it.
    const kept = checkout('kept');
    fs.mkdirSync(path.join(kept, 'artifacts'));
    await make(kept, 'Board', who);
    assert.equal(fs.existsSync(path.join(kept, 'artifacts', '.gitignore')), false);
    assert.match(dirty(kept), /artifacts\//);
  });

  it('(c) location, for one artifact, either way; an exact folder still wins', async () => {
    const repo = checkout('docs-site');
    const inRepo = await make(repo, 'Deck', {}, { location: 'workspace' });
    assert.equal(inRepo.root, path.join(repo, 'artifacts', 'deck'));
    assert.equal(fs.existsSync(path.join(repo, 'artifacts', '.gitignore')), false, 'asked for: not hidden from git');
    const atHome = await make(repo, 'Deck', { harness: 'claude-code' }, { location: 'home' });
    assert.equal(atHome.root, path.join(openArtifacts, 'docs-site', 'deck'));
    const exact = await make(repo, 'Deck', { harness: 'claude-code' }, { location: 'home', folder: 'design/deck' });
    assert.equal(exact.root, path.join(repo, 'design', 'deck'));
    const wrong = await artifact(repo, { action: 'publish', type_url: 'open-artifacts://type/note', title: 'x', location: 'desktop' });
    assert.equal(wrong.error?.code, 'invalid_argument');
  });

  it("(d) config set artifactsLocation: the person's choice comes before the app's default, and only the person sets it", async () => {
    const repo = checkout('api');
    const who = { harness: 'claude-code' };
    const refused = await cli(repo, ['config', 'set', 'artifactsLocation', 'home'], { CLAUDECODE: '1' });
    assert.notEqual(refused.code, 0);
    assert.equal(fs.existsSync(settings), false, 'nothing was saved');

    assert.match(await config(repo, 'set', 'artifactsLocation', 'home'), /artifactsLocation = home in your settings/);
    assert.deepEqual(JSON.parse(await config(repo, 'list', '--harness', 'claude-code')).values.artifactsLocation, { value: 'home', source: 'user' });
    assert.equal((await make(repo, 'Spec', who)).root, path.join(openArtifacts, 'api', 'spec'));
    assert.equal(dirty(repo), '');

    await config(repo, 'set', 'artifactsLocation', 'workspace');
    assert.equal((await make(repo, 'Spec', {})).root, path.join(repo, 'artifacts', 'spec'));
    assert.equal(fs.existsSync(path.join(repo, 'artifacts', '.gitignore')), false, 'the person chose the checkout: git shows it');

    await config(repo, 'unset', 'artifactsLocation');
    assert.deepEqual(readJson(settings), {});
    assert.equal((await make(repo, 'Spec two', {})).root, path.join(openArtifacts, 'api', 'spec-two'));
  });

  it("(e) the project's settings file: its folder for everyone; other keys are ignored; the person's --local entry comes first", async () => {
    const repo = checkout('handbook');
    const inner = path.join(repo, 'chapters', 'one');
    fs.mkdirSync(inner, { recursive: true });
    assert.match(await config(inner, 'set', 'artifactsLocation', 'workspace', '--project'), /this project's settings/);
    await config(inner, 'set', 'artifactsDir', 'docs/artifacts', '--project');
    const file = path.join(repo, '.agents', 'open-artifacts', 'settings.json');
    assert.deepEqual(readJson(file), { artifactsLocation: 'workspace', artifactsDir: 'docs/artifacts' });
    // What a repository may not decide for the person: trust, the Open Artifacts folder, publishing.
    fs.writeFileSync(file, JSON.stringify({ artifactsLocation: 'workspace', artifactsDir: 'docs/artifacts', trustedProjects: [repo], homeWorkspace: path.join(repo, 'elsewhere'), cloud: { publish: 'auto' } }));

    const made = await make(inner, 'Chapter map');
    assert.equal(made.root, path.join(repo, 'docs', 'artifacts', 'chapter-map'));
    assert.equal(fs.existsSync(path.join(repo, 'docs', 'artifacts', '.gitignore')), false, 'the project keeps them: git shows them');
    const listed = JSON.parse(await config(inner, 'list'));
    assert.deepEqual(listed.values.artifactsLocation, { value: 'workspace', source: 'project' });
    assert.deepEqual(listed.values.artifactsDir, { value: 'docs/artifacts', source: 'project' });
    assert.deepEqual(listed.project.ignored.sort(), ['cloud', 'homeWorkspace', 'trustedProjects']);
    assert.equal(listed.values.homeWorkspace.source, 'default');
    assert.equal(fs.existsSync(path.join(repo, 'elsewhere')), false);

    // The person differs for this project, without touching the repository's file.
    const before = fs.readFileSync(file, 'utf8');
    assert.match(await config(inner, 'set', 'artifactsLocation', 'home', '--local'), /your settings for the project/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.equal((await make(inner, 'Chapter two')).root, path.join(openArtifacts, 'handbook', 'chapter-two'));
    assert.equal(JSON.parse(await config(inner, 'list')).values.artifactsLocation.source, 'local');
    await config(inner, 'unset', 'artifactsLocation', '--local');
    assert.deepEqual(readJson(settings), {});
    assert.equal((await make(inner, 'Chapter three')).root, path.join(repo, 'docs', 'artifacts', 'chapter-three'));
  });

  it("(f) a linked worktree is the same project: the same folder, and its sessions list the project's artifacts", async () => {
    const repo = checkout('engine');
    const tree = path.join(gitDir('open-artifacts-location-worktree-'), 'engine-fix');
    git(repo, 'worktree', 'add', '-q', '-b', 'fix', tree);
    const fromMain = await make(repo, 'Design notes', { session: 'main-1' });
    const fromTree = await make(tree, 'Fix plan', { session: 'tree-1' });
    assert.equal(fromMain.root, path.join(openArtifacts, 'engine', 'design-notes'));
    assert.equal(fromTree.root, path.join(openArtifacts, 'engine', 'fix-plan'));
    assert.equal(dirty(repo), '');
    assert.equal(dirty(tree), '');
    // Each session sees both; a third one in the worktree, which made neither, does too.
    assert.deepEqual(await titles(repo, { session: 'main-1' }), ['Design notes', 'Fix plan']);
    assert.deepEqual(await titles(tree, { session: 'tree-2' }), ['Design notes', 'Fix plan']);
    // Another checkout's session sees none of them.
    const other = checkout('unrelated');
    assert.deepEqual(await titles(other, { session: 'other-1' }), []);
  });

  it('(g) two projects with the same folder name get two folders', async () => {
    const first = checkout('app');
    const second = checkout('app');
    const one = await make(first, 'Notes', { session: 'app-1' });
    const two = await make(second, 'Notes', { session: 'app-2' });
    assert.equal(one.root, path.join(openArtifacts, 'app', 'notes'));
    assert.match(path.basename(path.dirname(two.root)), /^app-[0-9a-f]{4}$/);
    assert.equal(path.basename(two.root), 'notes');
    // The same project again goes to the same folder.
    assert.equal(path.dirname((await make(second, 'More notes', { session: 'app-2' })).root), path.dirname(two.root));
    assert.deepEqual(await titles(first, { session: 'app-3' }), ['Notes']);
    assert.deepEqual(await titles(second, { session: 'app-3' }), ['More notes', 'Notes']);
  });

  it("(h) doctor: the location in effect and who chose it, the setting an app needs, and a project file's unused keys", async () => {
    const repo = checkout('portal');
    const doctor = async (...args: string[]): Promise<{ report: DoctorReport; find: (id: string) => DoctorFinding }> => {
      // The apps' own settings are looked for under the temporary HOME: there are none.
      const r = await cli(repo, ['doctor', '--json', ...args]);
      const report = JSON.parse(r.stdout) as DoctorReport;
      return { report, find: (id) => report.findings.find((f) => f.id === id) ?? assert.fail(`no ${id}: ${r.stdout}`) };
    };
    let d = await doctor('--harness', 'claude-code');
    assert.equal(d.find('artifacts-location').status, 'ok');
    assert.ok(d.find('artifacts-location').message.includes(`${path.join(repo, 'artifacts')}/<slug> (artifactsLocation workspace: the default of claude-code)`));
    assert.match(d.find('home-workspace').message, /not made yet|Open Artifacts folder/);
    assert.equal(d.find('project-settings').message, `Project ${repo}: no settings file of its own`);

    await config(repo, 'set', 'artifactsLocation', 'home', '--local');
    d = await doctor('--harness', 'claude-code');
    const warned = d.find('artifacts-location');
    assert.equal(warned.status, 'warn');
    assert.match(warned.message, /artifactsLocation home: your setting for this project/);
    assert.ok(warned.fix!.includes(`claude --add-dir ${openArtifacts}`), warned.fix);
    // Claude Code's own settings allow the folder: no warning.
    fs.mkdirSync(path.join(userHome, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(userHome, '.claude', 'settings.json'), JSON.stringify({ permissions: { additionalDirectories: ['~/OpenArtifacts'] } }));
    assert.equal((await doctor('--harness', 'claude-code')).find('artifacts-location').status, 'ok');
    fs.rmSync(path.join(userHome, '.claude'), { recursive: true });
    // An app nothing stops needs nothing.
    assert.equal((await doctor('--harness', 'pi')).find('artifacts-location').status, 'ok');
    await config(repo, 'unset', 'artifactsLocation', '--local');

    fs.mkdirSync(path.join(repo, '.agents', 'open-artifacts'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.agents', 'open-artifacts', 'settings.json'), JSON.stringify({ artifactsLocation: 'workspace', trustedProjects: [repo] }));
    d = await doctor('--workspace', repo);
    assert.equal(d.find('project-settings').status, 'warn');
    assert.match(d.find('project-settings').message, /artifactsLocation workspace; not used: trustedProjects/);
    assert.equal(d.report.counts.fail, 0, JSON.stringify(d.report.findings.filter((f) => f.status === 'fail')));
  });
});
