#!/usr/bin/env node
/** Read Actions metadata only. Desktop verifies npm packaging. npm releases independently. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export function requiredTags(publisher, version) {
  if (publisher === 'npm') return ['v' + version];
  if (publisher === 'desktop') return ['v' + version, 'desktop-v' + version];
  throw new Error('Expected npm or desktop');
}

/** A manual dispatch or a pull request at the same SHA cannot stand in for a push. */
export async function pendingChecks({ sha, version, publisher }, api) {
  const { workflow_runs: runs } = await api(`runs?head_sha=${sha}&event=push&per_page=100`);
  const pending = [];
  const required = [{ file: 'ci.yml', ref: 'main' }, { file: 'ci-windows.yml', ref: 'main' }];
  if (publisher === 'desktop') required.push({
    file: 'publish-npm.yml', ref: 'v' + version, job: 'build', step: 'Upload the release candidate',
  });
  for (const { file, ref, job: candidate, step } of required) {
    const run = runs.filter(r => r.event === 'push' && r.head_sha === sha && r.head_branch === ref &&
      r.path === `.github/workflows/${file}`).sort((a, b) => b.id - a.id)[0];
    if (run?.status === 'completed' && run.conclusion !== 'success') {
      throw new Error(`${file} on ${ref}: ${run.conclusion} (${run.html_url}). Retry failed checks before publishing.`);
    }
    if (!step && run?.status === 'completed') continue;
    if (step && ['in_progress', 'waiting', 'completed'].includes(run?.status)) {
      const { jobs } = await api(`runs/${run.id}/jobs?filter=latest`);
      const job = jobs.find(j => j.name === candidate && j.head_sha === sha && j.run_attempt === run.run_attempt);
      if (job?.steps.some(s => s.name === step && s.conclusion === 'success') &&
          (job.status === 'in_progress' || job.conclusion === 'success')) continue;
      if (run.status === 'completed') throw new Error(`Missing successful "${step}" in ${run.html_url}`);
    }
    pending.push(`${file} on ${ref} (${run?.status ?? 'missing'})`);
  }
  return pending;
}

async function main(publisher) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const sha = git('rev-parse', 'HEAD');
  const { version } = JSON.parse(readFileSync('packages/daemon/package.json', 'utf8'));
  if (publisher === 'npm' && process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== 'v' + version) {
    throw new Error(`npm tag differs from v${version}`);
  }
  git('merge-base', '--is-ancestor', sha, 'origin/main');
  for (const tag of requiredTags(publisher, version)) {
    if (git('rev-parse', `refs/tags/${tag}^{commit}`) !== sha) throw new Error(`${tag} differs from ${sha}`);
  }
  const api = async (path, retries = 3) => {
    const response = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/actions/${path}`, {
      headers: { Authorization: `Bearer ${process.env.GH_TOKEN}` },
      signal: AbortSignal.timeout(20_000),
    }).catch(error => {
      if (!retries) throw error;
      return null;
    });
    if (retries && (!response || response.status >= 500)) {
      console.warn(`Actions API: ${response?.status ?? 'network error'}, retrying ${path}`);
      await sleep(5_000);
      return api(path, retries - 1);
    }
    if (!response.ok) throw new Error(`Actions API: ${response.status} for ${path}`);
    return response.json();
  };
  const deadline = Date.now() + 60 * 60_000;
  while (true) {
    const pending = await pendingChecks({ publisher, sha, version }, api);
    if (!pending.length) break;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${pending.join(', ')}`);
    console.log(`Waiting for ${sha}: ${pending.join(', ')}`);
    await sleep(20_000);
  }
  console.log(`All required checks passed for ${version} at ${sha}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2]);
}
