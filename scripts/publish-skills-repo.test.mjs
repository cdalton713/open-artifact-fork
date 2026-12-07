// scripts/publish-skills-repo.mjs against a local bare repository: layout, tag, a second run, and a version mismatch.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { after, test } from 'node:test';

const SCRIPT = fileURLToPath(new URL('./publish-skills-repo.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'publish-skills-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

const git = (args, cwd) => {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
};
const identity = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const publish = (from, remote, ...extra) =>
  spawnSync(process.execPath, [SCRIPT, '--from', from, '--remote', remote, ...extra], {
    encoding: 'utf8',
    env: { ...process.env, ...identity, SKILLS_DEPLOY_KEY: '', SKILLS_REPO_TOKEN: '' },
  });
const bareRepo = (name) => {
  const bare = join(root, name);
  git(['init', '-q', '--bare', '-b', 'main', bare], root);
  return { bare, remote: pathToFileURL(bare).href };
};

function skill(name, version) {
  const dir = join(root, name);
  for (const sub of ['scripts', 'vendor', join('vendor', 'node_modules', 'x')]) mkdirSync(join(dir, sub), { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: open-artifacts\ndescription: test\n---\n');
  writeFileSync(join(dir, 'scripts', 'open-artifacts.mjs'), '// shim\n');
  writeFileSync(join(dir, 'vendor', 'open-artifacts.mjs'), `export const version = '${version}';\n`);
  writeFileSync(join(dir, 'vendor', 'runtime.json'), JSON.stringify({ version }));
  writeFileSync(join(dir, 'vendor', 'node_modules', 'x', 'index.js'), '// left out\n');
  return dir;
}

test('puts the skill under skills/open-artifacts with the README and license, tags it; a second run changes nothing', () => {
  const { bare, remote } = bareRepo('repo.git');
  const from = skill('one', '1.2.3');

  const first = publish(from, remote, '--version', 'v1.2.3');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /pushed tag v1\.2\.3/);
  assert.deepEqual(git(['ls-tree', '-r', '--name-only', 'v1.2.3'], bare).split('\n').sort(), [
    'LICENSE',
    'NOTICE',
    'README.md',
    'skills/open-artifacts/SKILL.md',
    'skills/open-artifacts/scripts/open-artifacts.mjs',
    'skills/open-artifacts/vendor/open-artifacts.mjs',
    'skills/open-artifacts/vendor/runtime.json',
  ]);
  assert.match(git(['show', 'v1.2.3:README.md'], bare), /npx skills add openartifactsai\/open-artifacts-skills/);

  const again = publish(from, remote, '--version', '1.2.3');
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /no file changes/);
  assert.match(again.stdout, /already there/);
  assert.equal(git(['rev-list', '--count', 'main'], bare), '1');

  const next = publish(skill('two', '1.3.0'), remote);
  assert.equal(next.status, 0, next.stderr);
  assert.equal(git(['show', 'v1.3.0:skills/open-artifacts/vendor/open-artifacts.mjs'], bare), "export const version = '1.3.0';");
  assert.equal(git(['rev-list', '--count', 'main'], bare), '2');
});

test('a release whose version is not the built daemon\'s is refused before anything is pushed', () => {
  const { bare, remote } = bareRepo('other.git');
  const run = publish(skill('three', '0.9.0'), remote, '--version', 'v1.0.0');
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /vendor\/runtime\.json says 0\.9\.0, the release is 1\.0\.0/);
  assert.equal(git(['tag'], bare), '');
});

test('--dry-run says what would change and pushes nothing', () => {
  const { bare, remote } = bareRepo('dry.git');
  const run = publish(skill('four', '2.0.0'), remote, '--dry-run');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /dry run: 7 changed path\(s\) for v2\.0\.0/);
  assert.equal(git(['tag'], bare), '');
});
