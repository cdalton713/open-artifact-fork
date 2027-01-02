#!/usr/bin/env node
/**
 * Publishes the packages staged in dist/npm/ (scripts/build-npm.mjs), dependencies first, skipping each version npm
 * already has, so a release publishes only the packages whose version went up and a failed run can run again. Then the
 * deltas staged in dist/npm-deltas/ (scripts/build-deltas.mjs), versions of `@openartifactsai/cli-delta` under the
 * dist-tag `delta`. An update takes the whole package where its delta is missing, so those never fail a release: what
 * goes wrong with one is a warning.
 *
 * On GitHub Actions (.github/workflows/publish-npm.yml) npm signs in by trusted publishing (OIDC), with provenance;
 * on a computer it asks you to sign in on npmjs.com for each package (`--auth-type=web`).
 *
 *   node scripts/publish-npm.mjs              publish
 *   node scripts/publish-npm.mjs --dry-run    show what would be published
 *
 *   node scripts/publish-npm.mjs --sync-mirror [--dry-run]
 *                                             ask npmmirror (registry.npmmirror.com, the registry many in China use) to
 *                                             copy each package now, rather than at its next scheduled sync: best effort,
 *                                             one PUT per package, never failing the run (the workflow's step after
 *                                             Publish)
 *
 * A pre-release version (0.23.0-rc.0) goes out under the `next` dist-tag, so `latest` stays on the last release (npm
 * 11 refuses a pre-release with no tag). A package npm doesn't have yet is the exception: npm points `latest` at its
 * first version whatever the tag, until a release moves it. (For `@openartifactsai/cli-delta` none ever does. Nothing reads
 * that tag.)
 *
 *   node scripts/publish-npm.mjs --claim [<name>…]
 *                                             make the workflow the trusted publisher of each package npm doesn't have
 *                                             yet, so the workflow can publish its next versions: publishes the staged
 *                                             version from here (npm trusts only a package it has, and refuses
 *                                             placeholder versions), then trusts the workflow; a name given again
 *                                             finishes one whose trust step failed (npm asks you to sign in each step).
 *                                             For `@openartifactsai/cli-delta` it makes and publishes the delta between the
 *                                             two newest releases on npm: a version, once published, never changes, so it
 *                                             must not be one of a build that is not released
 *   node scripts/publish-npm.mjs --trust [<name>…]
 *                                             make the workflow each package's trusted publisher on npmjs.com (once per
 *                                             package, after its first publish; npm asks you to sign in for each)
 *
 * The old names (Open Artifact 0.22 and earlier; scripts/legacy-runtime.mjs), once, from a computer:
 *
 *   node scripts/publish-npm.mjs --legacy [--dry-run]
 *                                             publish the bridge packages staged in dist/npm-legacy/
 *                                             (`node scripts/build-npm.mjs --legacy`): only at the bridge version, and
 *                                             only once the new packages they run on are on npm
 *   node scripts/publish-npm.mjs --deprecate-legacy [--dry-run]
 *                                             mark the old names deprecated, each naming its new package (every version;
 *                                             `@open-artifact/cli` only below the bridge, which 0.22 runtimes update to)
 *
 * Both are steps for a computer, not the workflow: npm trusts the workflow of the new repository for the new names
 * only, and `npm deprecate` takes a signed-in maintainer (trusted publishing covers `npm publish` alone).
 *
 * `--out <dir>`: the packages are staged in <dir> instead of dist/npm/, and the deltas beside it (the tests).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DELTA_PACKAGE, DELTA_TAG } from '../packages/daemon/src/runtime-content.ts';
import { compareVersions } from './bump-version.mjs';
import { BRIDGE_VERSION, deprecations } from './legacy-runtime.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const legacy = process.argv.includes('--legacy');
// Taken out of the arguments: what is left without `--` are names of packages.
const [, stagedIn] = process.argv.includes('--out') ? process.argv.splice(process.argv.indexOf('--out'), 2) : [];
const OUT = stagedIn ? resolve(stagedIn) : join(ROOT, 'dist', legacy ? 'npm-legacy' : 'npm');
const dryRun = process.argv.includes('--dry-run');
const ci = !!process.env.GITHUB_ACTIONS;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const buildNpm = (...args) => execFileSync(process.execPath, [join(ROOT, 'scripts', 'build-npm.mjs'), ...args], { encoding: 'utf8' }).split('\n').filter(Boolean);

/** npmmirror's sync request for a package: `PUT <this>/<url-encoded name>/syncs`. */
const MIRROR_SYNC = 'https://registry-direct.npmmirror.com/-/package';

if (process.argv.includes('--sync-mirror')) {
  // Best effort: npmmirror copies a package on its own schedule anyway; asking now only shortens the wait, so a refusal,
  // a timeout or no network is a warning and the run still passes.
  const names = buildNpm('--names');
  const warn = (line) => console.log(ci ? `::warning::${line}` : line);
  let asked = 0;
  for (const name of names) {
    const url = `${MIRROR_SYNC}/${encodeURIComponent(name)}/syncs`;
    if (dryRun) {
      console.log(`npmmirror sync: PUT ${url} (dry run)`);
      continue;
    }
    try {
      const response = await fetch(url, { method: 'PUT', signal: AbortSignal.timeout(20_000) });
      if (response.ok) {
        asked++;
        console.log(`npmmirror sync: ${name} asked`);
      } else warn(`npmmirror sync: ${name} answered ${response.status}`);
    } catch (error) {
      warn(`npmmirror sync: ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log(`npmmirror sync: ${dryRun ? `${names.length} to ask` : `${asked} of ${names.length} asked`}`);
  process.exit(0);
}

if (process.argv.includes('--deprecate-legacy')) {
  const plan = deprecations(buildNpm('--names'));
  const failed = [];
  for (const { name, range, message } of plan) {
    console.log(`npm deprecate: ${name}@${range} "${message}"${dryRun ? ' (dry run)' : ''}`);
    if (dryRun) continue;
    // A name npm never had (a library added after 0.22) has nothing to deprecate.
    if (!exists(name)) {
      console.log(`npm deprecate: ${name} is not on npm; nothing to do`);
      continue;
    }
    if (spawnSync(npm, ['deprecate', `${name}@${range}`, message, '--auth-type=web'], { stdio: 'inherit' }).status !== 0) failed.push(name);
  }
  if (failed.length) {
    console.error(`npm deprecate: not done for ${failed.join(' ')}; run again`);
    process.exit(1);
  }
  console.log(`npm deprecate: ${plan.length} package${plan.length === 1 ? '' : 's'} ${dryRun ? 'to deprecate' : 'deprecated'}`);
  process.exit(0);
}

const order = buildNpm('--order', ...(legacy ? ['--legacy'] : []), '--out', OUT);
if (!order.length) {
  console.error(`npm publish: dist/${legacy ? 'npm-legacy' : 'npm'}/ is empty; run node scripts/build-npm.mjs${legacy ? ' --legacy' : ''} first`);
  process.exit(1);
}

/** Whether npm has `name@version` already. */
function published(name, version) {
  const run = spawnSync(npm, ['view', `${name}@${version}`, 'version'], { encoding: 'utf8' });
  return run.status === 0 && run.stdout.trim() === version;
}

/** Whether npm has any version of `name`. */
function exists(name) {
  return spawnSync(npm, ['view', name, 'name'], { encoding: 'utf8' }).status === 0;
}

/** The dist-tag a version goes out under: `next` for a pre-release (0.23.0-rc.0), npm's `latest` otherwise. */
const tagArgs = (version) => (version.includes('-') ? ['--tag', 'next'] : []);

/** The repository and workflow npm trusts to publish. */
const TRUSTED = { repo: 'openartifactsai/open-artifacts', file: 'publish-npm.yml' };

const packages = order.map((folder) => ({ folder, ...JSON.parse(readFileSync(join(OUT, folder, 'package.json'), 'utf8')) }));

function trust(name) {
  console.log(`npm trust: ${name}`);
  const args = ['trust', 'github', name, '--file', TRUSTED.file, '--repo', TRUSTED.repo, '--allow-publish', '--yes', '--auth-type=web'];
  return spawnSync(npm, args, { stdio: 'inherit' }).status === 0;
}

/**
 * Publishes the staged version of a package npm doesn't have yet, from this computer: npm sets a trusted publisher only
 * on a package it has (`npm trust` on a new name answers 404) and refuses placeholder versions such as 0.0.0-stage.
 */
function first({ folder, name, version }) {
  console.log(`npm claim: ${name}@${version} (first publish)`);
  return spawnSync(npm, ['publish', '--ignore-scripts', ...tagArgs(version), '--auth-type=web'], { cwd: join(OUT, folder), stdio: 'inherit' }).status === 0;
}

/**
 * The first version of the deltas' package: the delta between the two newest releases on npm, made now. A staged one is
 * to a build that npm does not have, and may never have in these bytes.
 */
function firstDelta() {
  const made = spawnSync(process.execPath, [join(ROOT, 'scripts', 'build-deltas.mjs'), '--published', '--npm', OUT], { stdio: 'inherit' });
  return made.status === 0 && publishDelta(`${OUT}-deltas-claim`);
}

/** Publishes one delta's folder, never as `latest`. */
function publishDelta(dir) {
  const args = ['publish', '--ignore-scripts', '--tag', DELTA_TAG, ...(dryRun ? ['--dry-run'] : []), ...(ci ? [] : ['--auth-type=web'])];
  return spawnSync(npm, args, { cwd: dir, stdio: 'inherit' }).status === 0;
}

if (process.argv.includes('--claim')) {
  const failed = [];
  const again = process.argv.slice(process.argv.indexOf('--claim') + 1);
  for (const pkg of packages) {
    const { name } = pkg;
    if (exists(name) && !again.includes(name)) continue;
    if (dryRun) console.log(`npm claim: ${name}@${pkg.version}${pkg.version.includes('-') ? ' (next)' : ''} (dry run)`);
    else if (!(exists(name) || first(pkg)) || !trust(name)) failed.push(name);
  }
  if (!exists(DELTA_PACKAGE) || again.includes(DELTA_PACKAGE)) {
    if (dryRun) console.log(`npm claim: ${DELTA_PACKAGE}, the delta between the two newest releases on npm (${DELTA_TAG}) (dry run)`);
    else if (!(exists(DELTA_PACKAGE) || firstDelta()) || !trust(DELTA_PACKAGE)) failed.push(DELTA_PACKAGE);
  }
  if (failed.length) {
    console.error(`npm claim: not done for ${failed.join(' ')}; run again`);
    process.exit(1);
  }
  console.log('npm claim: done');
  process.exit(0);
}

if (process.argv.includes('--trust')) {
  const only = process.argv.slice(process.argv.indexOf('--trust') + 1).filter((arg) => !arg.startsWith('--'));
  const failed = [];
  for (const name of [...packages.map((pkg) => pkg.name), DELTA_PACKAGE]) {
    if (only.length && !only.includes(name)) continue;
    if (!trust(name)) failed.push(name);
  }
  if (failed.length) {
    console.error(`npm trust: not set for ${failed.join(' ')} (one already set fails too); run again with those names`);
    process.exit(1);
  }
  console.log('npm trust: done');
  process.exit(0);
}

if (legacy) {
  // The bridges are published once, from a computer (see above), after the new packages they point at.
  if (ci) {
    console.error('npm publish --legacy: publish the bridge packages from a computer; the workflow is trusted for the new names only');
    process.exit(1);
  }
  const problems = [];
  for (const { name, version, dependencies } of packages) {
    if (version !== BRIDGE_VERSION) problems.push(`${name} is ${version}; the bridge packages are published at ${BRIDGE_VERSION} only`);
    for (const [dep, wanted] of Object.entries(dependencies ?? {})) {
      if (!published(dep, wanted)) problems.push(`${name} needs ${dep}@${wanted}, which npm does not have yet: publish the new packages first`);
    }
  }
  if (problems.length) {
    for (const line of problems) console.error(`npm publish --legacy: ${line}`);
    if (!dryRun) process.exit(1);
  }
}

let count = 0;
for (const { folder, name, version } of packages) {
  if (published(name, version)) {
    console.log(`npm publish: ${name}@${version} is already on npm`);
    continue;
  }
  console.log(`npm publish: ${name}@${version}${version.includes('-') ? ' (next)' : ''}${dryRun ? ' (dry run)' : ''}`);
  const args = ['publish', '--ignore-scripts', ...tagArgs(version), ...(dryRun ? ['--dry-run'] : []), ...(ci ? [] : ['--auth-type=web'])];
  const run = spawnSync(npm, args, { cwd: join(OUT, folder), stdio: 'inherit' });
  if (run.status !== 0) {
    console.error(`npm publish: ${name}@${version} failed; nothing after it was published`);
    process.exit(run.status ?? 1);
  }
  count++;
}
console.log(`npm publish: ${count} package${count === 1 ? '' : 's'} ${dryRun ? 'to publish' : 'published'}`);

// ---- the deltas, once everything they are about is on npm ----

const warn = (line) => console.log(ci ? `::warning::${line}` : line);
const DELTAS = `${OUT}-deltas`;
const deltas = (!legacy && existsSync(DELTAS) ? readdirSync(DELTAS) : [])
  .filter((from) => existsSync(join(DELTAS, from, 'package.json')))
  .sort(compareVersions)
  .reverse()
  .map((from) => ({ dir: join(DELTAS, from), ...JSON.parse(readFileSync(join(DELTAS, from, 'package.json'), 'utf8')) }));
if (deltas.length && !exists(DELTA_PACKAGE)) {
  // npm trusts the workflow for a package it has, so the first version comes from a maintainer's computer.
  warn(`npm publish: ${DELTA_PACKAGE} is not on npm yet, so ${deltas.length} deltas are not published and updates download the whole package; claim it once with node scripts/publish-npm.mjs --claim`);
} else if (deltas.length) {
  let sent = 0;
  for (const { dir, name, version } of deltas) {
    if (published(name, version)) console.log(`npm publish: ${name}@${version} is already on npm`);
    else {
      console.log(`npm publish: ${name}@${version} (${DELTA_TAG})${dryRun ? ' (dry run)' : ''}`);
      if (publishDelta(dir)) sent++;
      else warn(`npm publish: ${name}@${version} failed; updates from ${version.split('-from.')[1]} download the whole package`);
    }
  }
  console.log(`npm publish: ${sent} delta${sent === 1 ? '' : 's'} ${dryRun ? 'to publish' : 'published'}`);
}
