import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pendingChecks, requiredTags } from './release-checks.mjs';

const sha = 'b'.repeat(40);
const version = '1.2.3';

function fixture(publisher = 'npm', release = version) {
  const npm = publisher === 'npm';
  const [peerJob, peerStep] = npm ? ['publish', 'Download the verified native candidates'] : ['build', 'Upload the release candidate'];
  const run = (id, file, ref) => ({
    id, head_branch: ref, path: `.github/workflows/${file}.yml`, event: 'push', head_sha: sha,
    status: 'completed', conclusion: 'success', run_attempt: 2,
  });
  const ubuntu = run(1, 'ci', 'main');
  const windows = run(2, 'ci-windows', 'main');
  const peer = npm ? run(3, 'desktop-release', 'desktop-v1.2.3') : run(3, 'publish-npm', 'v1.2.3');
  peer.status = 'in_progress';
  peer.conclusion = null;
  const runs = [ubuntu, windows, peer];
  const step = { name: peerStep, conclusion: 'success' };
  const job = { name: peerJob, head_sha: sha, run_attempt: 2, status: 'in_progress', steps: [step] };
  const api = async path => {
    if (path === `runs?head_sha=${sha}&event=push&per_page=100`) return { workflow_runs: runs };
    assert.equal(path, 'runs/3/jobs?filter=latest');
    return { jobs: [job] };
  };
  return { check: () => pendingChecks({ sha, version: release, publisher }, api), runs, ubuntu, windows, peer, job, step };
}

test('only Desktop requires both tags', () => {
  assert.deepEqual(requiredTags('npm', version), ['v1.2.3']);
  assert.deepEqual(requiredTags('desktop', version), ['v1.2.3', 'desktop-v1.2.3']);
  assert.throws(() => requiredTags('unknown', version));
});

test('stable npm ignores missing, queued, failed and cancelled Desktop runs', async () => {
  const { runs, peer, check } = fixture('npm');
  for (const status of ['queued', 'in_progress', 'failure', 'cancelled']) {
    peer.status = ['failure', 'cancelled'].includes(status) ? 'completed' : status;
    peer.conclusion = status;
    assert.deepEqual(await check(), []);
  }
  runs.pop();
  assert.deepEqual(await check(), []);
});

test('Desktop waits for npm packaging without waiting for publication', async () => {
  const { step, check, job, peer } = fixture('desktop');
  assert.deepEqual(await check(), []);
  peer.status = 'waiting';
  assert.deepEqual(await check(), []);
  peer.status = 'in_progress';
  step.conclusion = null;
  assert.equal((await check()).length, 1);
  step.conclusion = 'skipped';
  assert.equal((await check()).length, 1);
  step.conclusion = 'success';
  job.run_attempt--;
  assert.equal((await check()).length, 1);
  job.run_attempt++;
  job.head_sha = 'a'.repeat(40);
  assert.equal((await check()).length, 1);
  Object.assign(peer, { status: 'completed', conclusion: 'success' });
  await assert.rejects(check(), /Missing successful/);
});

for (const publisher of ['npm', 'desktop']) {
  const prerequisites = publisher === 'npm' ? [0, 1] : [0, 1, 2];
  test(`${publisher} only accepts required push runs at the same commit`, async () => {
    for (const field of ['head_sha', 'head_branch', 'event', 'path']) {
      for (const index of prerequisites) {
        const { runs, check } = fixture(publisher);
        runs[index][field] = 'other';
        assert.equal((await check()).length, 1);
      }
    }
    const { runs, check, windows } = fixture(publisher);
    runs.push({ ...windows, id: 4, status: 'queued', conclusion: null });
    assert.match((await check())[0], /ci-windows.*queued/);
  });

  test(`${publisher} stops on a failed or cancelled prerequisite`, async () => {
    for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out']) {
      for (const index of prerequisites) {
        const { runs, check } = fixture(publisher);
        Object.assign(runs[index], { status: 'completed', conclusion });
        await assert.rejects(check(), new RegExp(conclusion));
      }
    }
  });
}

test('an npm prerelease still needs CI but has no stable Desktop tag', async () => {
  const { runs, check } = fixture('npm', '1.2.3-rc.0');
  runs.pop();
  assert.deepEqual(await check(), []);
  runs.pop();
  assert.equal((await check()).length, 1);
});

const workflowOf = file => readFileSync(new URL(`../.github/workflows/${file}.yml`, import.meta.url), 'utf8');

/** One job of a workflow, as text: from its name to the next one's. */
function jobOf(workflow, name) {
  const from = workflow.slice(workflow.indexOf(`\n  ${name}:\n`) + 1);
  assert.ok(from.startsWith(`  ${name}:`), `no job ${name}`);
  const next = from.slice(1).search(/\n  [a-z-]+:\n/);
  return next < 0 ? from : from.slice(0, next + 1);
}

test('the candidate steps precede both barriers and every public write', () => {
  for (const [publisher, file, candidate, publish] of [
    ['npm', 'publish-npm', 'Take the release candidate', 'node scripts/publish-npm.mjs ${{'],
    ['desktop', 'desktop-release', 'Download the verified native candidates', 'node apps/desktop/scripts/release.ts publish'],
  ]) {
    const job = jobOf(workflowOf(file), 'publish');
    const ready = job.indexOf('- name: ' + candidate);
    const gate = job.indexOf('node scripts/release-checks.mjs ' + publisher);
    assert.ok(ready > 0 && gate > ready && job.indexOf(publish) > gate);
    assert.match(job, publisher === 'desktop' ? /needs: \[plan, test, build, build-windows\]/ : /needs: build\n/);
  }
  assert.ok(jobOf(workflowOf('publish-npm'), 'build').includes('- name: Upload the release candidate\n'));
});

test('nothing installed from npm runs where something can be published', () => {
  const workflow = workflowOf('publish-npm');
  assert.match(workflow, /\npermissions: \{\}\n/);
  const build = jobOf(workflow, 'build');
  const publish = jobOf(workflow, 'publish');
  assert.match(build, /permissions:\n      contents: read\n    [a-z]/);
  assert.doesNotMatch(build, /secrets\.|github\.token|id-token|: write/);
  assert.match(build, /npm ci --ignore-scripts/);
  for (const job of [publish, jobOf(workflowOf('desktop-release'), 'publish')]) assert.doesNotMatch(job, /npm (ci|i|install|exec|run)\b|npx /);
  assert.match(publish, /environment: npm-release/);
  // What `build` handed over is checked before anything of it is unpacked or used.
  assert.ok(publish.indexOf('sha256sum --check --strict') > 0 && publish.indexOf('sha256sum --check --strict') < publish.indexOf('tar -xf'));
});

test('the deltas are made where nothing can be published, before the candidate is packed, and never stop a release', () => {
  const workflow = workflowOf('publish-npm');
  const build = jobOf(workflow, 'build');
  const step = build.slice(build.indexOf('- name: Build the deltas\n'));
  assert.match(step, /^- name: Build the deltas\n +continue-on-error: true\n +timeout-minutes: \d+\n +run: node scripts\/build-deltas\.mjs\n/);
  // Their sizes go into the package.json build-npm.mjs staged, and the candidate carries both.
  const at = (text) => {
    const found = build.indexOf(text);
    assert.ok(found > 0, text);
    return found;
  };
  assert.ok(at('node scripts/build-npm.mjs') < at('node scripts/build-deltas.mjs') && at('node scripts/build-deltas.mjs') < at('tar -cf - dist/npm dist/npm-deltas '));
  // tar fails on a folder that is not there.
  assert.ok(at('mkdir -p dist/npm-deltas') < at('tar -cf -'));
  assert.doesNotMatch(jobOf(workflow, 'publish'), /build-deltas/);
});
