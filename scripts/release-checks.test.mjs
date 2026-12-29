import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pendingChecks } from './release-checks.mjs';

const sha = 'b'.repeat(40);
const version = '1.2.3';

function fixture(publisher = 'npm', release = version) {
  const npm = publisher === 'npm';
  const peerStep = npm ? 'Download the verified native candidates' : 'Package prebuilt plugins';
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
  const job = { name: 'publish', head_sha: sha, run_attempt: 2, status: 'in_progress', steps: [step] };
  const api = async path => {
    if (path === `runs?head_sha=${sha}&event=push&per_page=100`) return { workflow_runs: runs };
    assert.equal(path, 'runs/3/jobs?filter=latest');
    return { jobs: [job] };
  };
  return { check: () => pendingChecks({ sha, version: release, publisher }, api), runs, ubuntu, windows, peer, job, step };
}

for (const publisher of ['npm', 'desktop']) {
  test(`${publisher} waits for the other build, without waiting for the other publication`, async () => {
    const { step, check, job, peer } = fixture(publisher);
    assert.deepEqual(await check(), []);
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

  test(`${publisher} only accepts both main pushes and the matching tag push at the same commit`, async () => {
    for (const field of ['head_sha', 'head_branch', 'event', 'path']) {
      for (const index of [0, 1, 2]) {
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
      for (const index of [0, 1, 2]) {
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

test('the candidate steps precede both barriers and every public write', () => {
  for (const [publisher, file, candidate, publish] of [
    ['npm', 'publish-npm', 'Package prebuilt plugins', 'node scripts/publish-npm.mjs ${{'],
    ['desktop', 'desktop-release', 'Download the verified native candidates', 'node apps/desktop/scripts/release.ts publish'],
  ]) {
    const workflow = readFileSync(new URL(`../.github/workflows/${file}.yml`, import.meta.url), 'utf8');
    const job = workflow.slice(workflow.indexOf('\n  publish:\n'));
    const ready = job.indexOf('- name: ' + candidate);
    const gate = job.indexOf('node scripts/release-checks.mjs ' + publisher);
    assert.ok(ready > 0 && gate > ready && job.indexOf(publish) > gate);
    if (publisher === 'desktop') assert.match(job, /needs: \[plan, test, build, build-windows\]/);
  }
});
