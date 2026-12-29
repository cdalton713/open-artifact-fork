/** A Mac offers one online JIT runner for a single commit. The offer is public routing data, never a token. */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const repository = 'openartifactsai/open-artifacts';
const release = '.github/workflows/desktop-release.yml';
const tag = /^desktop-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function runnerFor(offer, run, now = Date.now()) {
  const match = /^([a-f0-9]{40}):(\d{10}):(oa-sign-[a-f0-9]{32})$/.exec(offer);
  if (!match || run.head_sha !== match[1] || run.run_attempt !== 1 ||
      run.path !== release || run.head_repository?.full_name !== repository ||
      !['workflow_dispatch', 'push'].includes(run.event) ||
      !(tag.test(run.head_branch) || (run.event === 'workflow_dispatch' && run.head_branch === 'main'))) return;
  const age = now - Number(match[2]) * 1000;
  if (age >= 0 && age < 180_000) return match[3];
}

function api(path, method = 'GET') {
  for (let attempt = 0; ; attempt++) {
    try {
      const output = execFileSync('gh', ['api', '--method', method, 'repos/' + repository + '/actions/' + path],
        { encoding: 'utf8', timeout: 10_000, maxBuffer: 4_000_000 });
      return output.trim() ? JSON.parse(output) : null;
    } catch (error) {
      if (method !== 'GET' || attempt === 2) throw error;
    }
  }
}

// Check that the independent recovery job is actually running. A disabled workflow, stale offer,
// historical checkout or unavailable API must never leave a release queued against an offline Mac.
async function select(id, offer) {
  const run = api('runs/' + id);
  const label = runnerFor(offer, run);
  if (!label) return;
  for (let i = 0; i < 6; i++) {
    const { workflow_runs: guards } = api('workflows/mac-signer-guard.yml/runs?event=workflow_run&status=in_progress');
    const guard = guards.find(g => g.display_title === 'Guard Desktop release ' + id && g.run_attempt === 1);
    if (guard) {
      const { jobs } = api('runs/' + guard.id + '/jobs');
      if (jobs.some(j => j.name === 'Guard ' + offer && j.status === 'in_progress' &&
          j.steps.some(s => s.name === 'Recover a queued Mac job only before any runner starts it' &&
            s.status === 'in_progress'))) return runnerFor(offer, run);
    }
    if (i < 5) await sleep(3000);
  }
}

export function unclaimed(job, label) {
  return job?.name === 'build' && job.run_attempt === 1 && job.labels?.length === 1 &&
    job.labels[0] === label && !job.runner_id && !job.runner_name &&
    !(job.steps ?? []).some(s => s.started_at || s.conclusion === 'success');
}

// Actions has no per-job cancel endpoint. Cancel only a still-unassigned first attempt, then let
// GitHub rerun the interrupted jobs in the same run. A real build error must stay visible.
export async function guard(run, label, request = api, wait = sleep) {
  const path = 'runs/' + run.id;
  const current = () => request(path);
  const jobs = () => request(path + '/attempts/1/jobs').jobs;
  let queued = 0;
  for (let i = 0; i < 45; i++) {
    const state = current();
    if (state.run_attempt !== 1 || state.status === 'completed' || state.head_sha !== run.head_sha) return;
    const all = jobs();
    const job = all.find(j => j.name === 'build');
    if (job && (!unclaimed(job, label) || job.status === 'completed')) return;
    if (all.some(j => ['failure', 'cancelled', 'timed_out'].includes(j.conclusion))) return;
    if (job?.status === 'queued' && ++queued >= 10) {
      console.log('No Mac accepted the signing job for 90 seconds. Recovering run ' + run.id);
      request(path + '/cancel', 'POST');
      for (let n = 0; n < 60; n++) {
        await wait(3000);
        const stopped = current();
        if (stopped.run_attempt !== 1) return;
        if (stopped.status !== 'completed') continue;
        const finalJobs = jobs();
        const cancelled = finalJobs.find(j => j.id === job.id);
        if (stopped.conclusion !== 'cancelled' || cancelled?.conclusion !== 'cancelled' ||
            !unclaimed(cancelled, label) || finalJobs.some(j => ['failure', 'timed_out'].includes(j.conclusion))) {
          throw new Error('The job was claimed or a check failed during cancellation. Inspect the original run.');
        }
        request(path + '/rerun-failed-jobs', 'POST');
        console.log('Requested a hosted retry for the interrupted jobs.');
        return;
      }
      throw new Error('Cancellation did not complete. Inspect the original run.');
    }
    await wait(10_000);
  }
}

async function main() {
  const { GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_EVENT_NAME, GITHUB_EVENT_PATH,
    GITHUB_OUTPUT, OA_MAC_SIGNER } = process.env;
  if (GITHUB_REPOSITORY !== repository) return;
  if (process.argv[2] === 'select') {
    const label = await select(GITHUB_RUN_ID, OA_MAC_SIGNER).catch(() => undefined);
    console.log('macOS signing runner: ' + (label ?? 'macos-15'));
    if (label) appendFileSync(GITHUB_OUTPUT, 'runner=' + label + '\n');
  } else if (process.argv[2] === 'guard' && GITHUB_EVENT_NAME === 'workflow_run') {
    const { workflow_run: { id } } = JSON.parse(readFileSync(GITHUB_EVENT_PATH, 'utf8'));
    const run = api('runs/' + id);
    const label = runnerFor(OA_MAC_SIGNER, run);
    if (label) await guard(run, label);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
