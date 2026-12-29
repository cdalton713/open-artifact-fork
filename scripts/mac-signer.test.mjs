import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { guard, runnerFor, unclaimed } from './mac-signer.mjs';

const now = 1_800_000_000_000;
const sha = 'b'.repeat(40);
const label = 'oa-sign-' + 'c'.repeat(32);
const offer = [sha, now / 1000, label].join(':');
const run = {
  id: 42, path: '.github/workflows/desktop-release.yml', head_sha: sha, event: 'workflow_dispatch',
  head_branch: 'main', head_repository: { full_name: 'openartifactsai/open-artifacts' }, run_attempt: 1,
};

test('the guest hook rejects unrelated jobs and malformed tags even on macOS Bash 3.2', {
  skip: process.platform === 'win32' && 'The guest runs macOS /bin/bash',
}, () => {
  const hook = readFileSync(new URL('./mac-runner/check-job.sh', import.meta.url), 'utf8')
    .replace('$(/bin/cat /Users/signer/.release-sha)', sha);
  const workflow = run.head_repository.full_name + '/' + run.path;
  const check = (ref, event, overrides = {}) => spawnSync('/bin/bash', ['-c', hook], {
    env: {
      GITHUB_REPOSITORY: run.head_repository.full_name, GITHUB_SHA: sha, GITHUB_WORKFLOW_SHA: sha,
      GITHUB_EVENT_NAME: event, GITHUB_REF: ref, GITHUB_WORKFLOW_REF: workflow + '@' + ref,
      GITHUB_JOB: 'build', GITHUB_RUN_ATTEMPT: '1', ...overrides,
    },
  }).status;
  const main = 'refs/heads/main';
  const dispatch = 'workflow_dispatch';
  const stable = 'refs/tags/desktop-v1.2.3';
  assert.equal(check(main, dispatch), 0);
  assert.equal(check(stable, 'push'), 0);
  assert.equal(check(stable, dispatch), 0);
  for (const ref of ['refs/tags/desktop-v1.02.3', 'refs/tags/desktop-v1.2.3-rc', 'refs/tags/other', 'refs/heads/dev']) {
    assert.equal(check(ref, 'push'), 1, ref);
    assert.equal(check(ref, dispatch), 1, ref);
  }
  for (const overrides of [{ GITHUB_EVENT_NAME: 'pull_request' }, { GITHUB_JOB: 'test' }, { GITHUB_RUN_ATTEMPT: '2' },
    { GITHUB_REPOSITORY: 'another/repo' }, { GITHUB_WORKFLOW_REF: 'another' }, { GITHUB_WORKFLOW_SHA: 'other' },
    { GITHUB_SHA: 'stale', GITHUB_WORKFLOW_SHA: 'stale' }]) assert.equal(check(main, dispatch, overrides), 1);
});

test('only a fresh one-job offer for the exact trusted Desktop ref selects the Mac', () => {
  assert.equal(runnerFor(offer, run, now), label);
  assert.equal(runnerFor(offer, { ...run, event: 'push', head_branch: 'desktop-v1.2.3' }, now + 179_999), label);
  for (const bad of [undefined, '', 'self-hosted', offer + ':extra', offer + '\nrunner=other',
    offer.replace(label, 'macos-15'), offer.replace(sha, 'c'.repeat(40))]) {
    assert.equal(runnerFor(bad, run, now), undefined);
  }
  for (const fields of [{ run_attempt: 2 }, { head_branch: 'dev' }, { head_branch: 'desktop-v1.02.3' },
    { path: 'other.yml' }, { event: 'push' }, { event: 'pull_request' }, { head_repository: { full_name: 'fork' } }]) {
    assert.equal(runnerFor(offer, { ...run, ...fields }, now), undefined);
  }
  assert.equal(runnerFor(offer, run, now + 180_000), undefined);
  assert.equal(runnerFor(offer, run, now - 1), undefined);
});

const queued = {
  id: 10, name: 'build', run_attempt: 1, labels: [label], runner_id: 0,
  runner_name: '', status: 'queued', steps: [],
};

function simulate(job, { final = {}, other, state } = {}) {
  const writes = [];
  const request = (path, method) => {
    if (method === 'POST') return writes.push(path);
    const cancelled = writes.length > 0;
    if (path === 'runs/42') return cancelled
      ? { ...run, status: 'completed', conclusion: 'cancelled' }
      : { ...run, status: 'in_progress', ...state };
    assert.equal(path, 'runs/42/attempts/1/jobs');
    const current = cancelled ? { ...job, status: 'completed', conclusion: 'cancelled', ...final } : job;
    return { jobs: other ? [current, other] : [current] };
  };
  return { writes, result: guard(run, label, request, async () => {}) };
}

test('only a persistently unclaimed job is cancelled and retried on GitHub in the same run', async () => {
  const { writes, result } = simulate(queued);
  await result;
  assert.deepEqual(writes, ['runs/42/cancel', 'runs/42/rerun-failed-jobs']);
});

test('never override a real failure, user cancellation, another retry or an assigned job', async () => {
  for (const fields of [{ name: 'test' }, { run_attempt: 2 }, { labels: ['macos-15'] },
    { runner_id: 34 }, { runner_name: label }, { steps: [{ started_at: '2026-01-01' }] }]) {
    assert.equal(unclaimed({ ...queued, ...fields }, label), false);
    const { writes, result } = simulate({ ...queued, ...fields });
    await result;
    assert.deepEqual(writes, []);
  }
  for (const opts of [{ other: { conclusion: 'failure' } }, { state: { run_attempt: 2 } },
    { state: { status: 'completed', conclusion: 'cancelled' } }]) {
    const { writes, result } = simulate(queued, opts);
    await result;
    assert.deepEqual(writes, []);
  }
  const { writes, result } = simulate(queued, { final: { runner_id: 1 } });
  await assert.rejects(result, /claimed/);
  assert.deepEqual(writes, ['runs/42/cancel']);
});

test('only signing changes runners, the credential boundary and both hosted macOS tests stay in place', () => {
  const workflow = readFileSync(new URL('../.github/workflows/desktop-release.yml', import.meta.url), 'utf8');
  const [before, native] = workflow.split('\n  build:\n');
  const [mac, rest] = native.split('\n  build-windows:\n');
  assert.match(mac, /github\.run_attempt == '1' && needs\.plan\.outputs\.mac_runner \|\| 'macos-15'/);
  assert.match(mac, /environment: macos-release/);
  assert.doesNotMatch(before + rest, /secrets\.OA_|needs\.plan\.outputs\.mac_runner/);
  assert.equal(before.match(/os: macos-15/g)?.length, 2);
  const steps = ['*verify', '&typecheck', 'macos-ci-keychain.ts prepare', 'npm run package:release',
    'npm run test:packaged', 'macos-ci-keychain.ts cleanup', 'actions/upload-artifact@'];
  for (const [i, step] of steps.entries()) assert.ok(mac.indexOf(step) > (i ? mac.indexOf(steps[i - 1]) : -1));
});
