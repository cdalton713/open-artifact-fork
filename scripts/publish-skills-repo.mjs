#!/usr/bin/env node
/**
 * Publishes the built skill (`skills/open-artifacts/`, its vendored daemon included) to the repository the Skills CLI
 * installs it from (default `openartifactsai/open-artifacts-skills`):
 *
 *   npx skills add openartifactsai/open-artifacts-skills -g
 *
 * The repository holds `README.md` (from `skills/README.md`), `LICENSE`, `NOTICE` and the skill at
 * `skills/open-artifacts/`. The skill is not at the root: for a root SKILL.md the Skills CLI's snapshot install keeps
 * that one file and drops `vendor/`. Each release commits the build and tags it `v<version>`.
 *
 *   node scripts/publish-skills-repo.mjs [--version x.y.z] [--build] [--dry-run] [--repo owner/name] [--branch main]
 *                                        [--from <skill dir>] [--remote <git url>]
 *
 * The version (`--version`, a leading `v` allowed; default the built daemon's) must be the one in the skill's
 * `vendor/runtime.json`: a tag that names another version would install a daemon that says it is something else.
 * Every file of the repository but `.git` is replaced. A tag that is already there is left as it is.
 *
 * Authentication (first match wins):
 *   1. `SKILLS_DEPLOY_KEY`: an SSH private key installed as a write-enabled deploy key on the repository.
 *   2. `SKILLS_REPO_TOKEN`: a GitHub token with Contents: Read and write on the repository.
 *   3. Local git or GitHub CLI credentials.
 * `--remote` (any git URL, used by the tests) takes the place of the GitHub address.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSkillVendorComplete } from './vendor-types.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const log = (line) => console.log(`publish-skills-repo: ${line}`);

const targetRepo = arg('repo') || process.env.SKILLS_REPO || 'openartifactsai/open-artifacts-skills';
const branch = arg('branch') || 'main';
const dryRun = args.includes('--dry-run');
const defaultSkill = join(repoRoot, 'skills', 'open-artifacts');
const skillDir = resolve(arg('from') || defaultSkill);
const deployKey = process.env.SKILLS_DEPLOY_KEY || '';
const token = process.env.SKILLS_REPO_TOKEN || '';
const remoteUrl =
  arg('remote') ||
  (deployKey
    ? `git@github.com:${targetRepo}.git`
    : token
      ? `https://x-access-token:${token}@github.com/${targetRepo}.git`
      : `https://github.com/${targetRepo}.git`);

if (args.includes('--build') || !existsSync(join(skillDir, 'vendor', 'runtime.json'))) {
  if (arg('from')) throw new Error(`no built skill in ${skillDir}`);
  log('building skills/open-artifacts...');
  const run = spawnSync(process.execPath, [join(repoRoot, 'scripts', 'build-skill.mjs')], { stdio: 'inherit' });
  if (run.status !== 0) throw new Error('build-skill.mjs failed');
}
for (const file of ['SKILL.md', 'scripts/open-artifacts.mjs', 'vendor/open-artifacts.mjs', 'vendor/runtime.json']) {
  if (!existsSync(join(skillDir, file))) throw new Error(`missing skill file: ${join(skillDir, file)}`);
}
if (skillDir === defaultSkill) assertSkillVendorComplete(skillDir, { repo: repoRoot, label: 'publish-skills-repo' });

const built = JSON.parse(readFileSync(join(skillDir, 'vendor', 'runtime.json'), 'utf8')).version;
const version = (arg('version') || built || '').replace(/^v/, '');
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`not a version: ${version || '(none)'}`);
if (built !== version) {
  throw new Error(`the built skill's vendor/runtime.json says ${built}, the release is ${version}: rebuild the skill first`);
}
const tag = `v${version}`;

const scratch = mkdtempSync(join(tmpdir(), 'open-artifacts-skills-'));
const work = join(scratch, 'repo');
const env = { ...process.env };
const hide = (text) => (token ? String(text).replaceAll(token, '***') : String(text));
const git = (gitArgs, cwd, { allowFailure = false } = {}) => {
  const run = spawnSync('git', gitArgs, { cwd, env, encoding: 'utf8' });
  if (run.status !== 0 && !allowFailure) {
    throw new Error(`git ${hide(gitArgs.join(' '))} failed (exit ${run.status}): ${hide((run.stderr || run.stdout || '').trim())}`);
  }
  return run;
};
const skip = (source) => !['node_modules', '.DS_Store'].includes(basename(source));

try {
  if (deployKey && !arg('remote')) {
    const key = join(scratch, 'deploy_key');
    writeFileSync(key, deployKey.endsWith('\n') ? deployKey : `${deployKey}\n`, { mode: 0o600 });
    env.GIT_SSH_COMMAND = `ssh -i "${key}" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="${join(scratch, 'known_hosts')}"`;
  }

  log(`preparing ${arg('remote') ? remoteUrl : targetRepo} (${branch}) for ${tag}...`);
  const heads = git(['ls-remote', '--heads', remoteUrl, branch], scratch, { allowFailure: true });
  if (heads.status === 0 && heads.stdout.trim()) {
    git(['clone', '--depth', '1', '--branch', branch, remoteUrl, work], scratch);
  } else {
    git(['init', '-b', branch, work], scratch);
    git(['remote', 'add', 'origin', remoteUrl], work);
  }

  for (const entry of readdirSync(work)) if (entry !== '.git') rmSync(join(work, entry), { recursive: true, force: true });
  for (const file of ['README.md', 'LICENSE', 'NOTICE']) {
    const from = file === 'README.md' ? join(repoRoot, 'skills', 'README.md') : join(repoRoot, file);
    cpSync(from, join(work, file));
  }
  mkdirSync(join(work, 'skills'));
  cpSync(skillDir, join(work, 'skills', 'open-artifacts'), { recursive: true, filter: skip });

  git(['add', '-A'], work);
  const status = git(['status', '--porcelain'], work).stdout.trim();
  const changed = status ? status.split('\n').length : 0;
  if (dryRun) {
    if (status) console.log(status);
    log(`dry run: ${changed} changed path(s) for ${tag}, nothing pushed`);
  } else {
    if (!git(['config', 'user.name'], work, { allowFailure: true }).stdout.trim()) {
      git(['config', 'user.name', 'github-actions[bot]'], work);
      git(['config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com'], work);
    }
    if (changed > 0) {
      git(['commit', '-q', '-m', `Release ${tag}`], work);
      git(['push', 'origin', branch], work);
      log(`pushed Release ${tag} (${changed} path(s)) to ${branch}`);
    } else {
      log(`no file changes for ${tag}`);
    }
    if (git(['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], work, { allowFailure: true }).stdout.trim()) {
      log(`tag ${tag} is already there`);
    } else {
      git(['tag', '-a', tag, '-m', `Release ${tag}`], work);
      git(['push', 'origin', tag], work);
      log(`pushed tag ${tag}`);
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
