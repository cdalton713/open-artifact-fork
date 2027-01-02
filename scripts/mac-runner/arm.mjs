#!/usr/bin/env node
/** Install a reviewed copy outside the checkout. Only the disposable guest executes the Actions job. */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const home = join(homedir(), '.open-artifacts-release/runner');
const lume = join(home, 'bin/lume.app/Contents/MacOS/lume');
const storage = join(home, 'vms');
const base = 'oa-sign-base';
const repo = 'openartifactsai/open-artifacts';
const variable = 'OA_MAC_SIGNER';
const sha = process.argv[2];
const probe = process.argv[3] === '--probe';
const name = 'oa-sign-' + randomBytes(16).toString('hex');
const ssh = ['-F', '/dev/null', '-i', join(home, 'signer-key'), '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes',
  '-o', 'StrictHostKeyChecking=yes', '-o', 'HostKeyAlias=oa-sign-base', '-o', 'ForwardAgent=no',
  '-o', 'UserKnownHostsFile=' + join(home, 'known_hosts'), '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=20'];

function command(file, args, input) {
  return execFileSync(file, args, {
    cwd: home, input, stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8', timeout: 90_000,
  }).trim();
}

function github(path, data, method = data ? 'POST' : 'GET') {
  const args = ['api', '--hostname', 'github.com', '--method', method, 'repos/' + repo + '/' + path];
  if (data) args.push('--input', '-');
  const out = command('gh', args, data && JSON.stringify(data));
  return out && JSON.parse(out);
}

function vm(...args) {
  return command(lume, [...args, '--storage', storage]);
}

let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { interrupted = true; });

async function boot() {
  command(lume, ['clone', base, name, '--source-storage', storage, '--dest-storage', storage]);
  vm('run', name, '--no-display', '--no-clipboard-device', '--no-audio-device', '--vnc', 'disabled',
    '--network', 'nat', '--detach', '--log-file', join(home, 'last-boot.log'));
  for (let i = 0; i < 60 && !interrupted; i++) {
    await sleep(2000);
    const [guest] = JSON.parse(vm('get', name, '-f', 'json'));
    if (guest.name !== name || guest.networkMode !== 'nat' || guest.vncUrl || guest.sharedDirectories?.length) {
      throw new Error('Unexpected VM configuration.');
    }
    const ip = guest.ipAddress;
    if (!/^192\.168\.\d{1,3}\.\d{1,3}$/.test(ip)) continue;
    const target = 'signer@' + ip;
    try {
      command('/usr/bin/ssh', [...ssh, target, '/usr/local/bin/oa-sign-preflight']);
      return target;
    } catch { /* Wait for the guest's desktop session and firewall. */ }
  }
  throw new Error('The isolated guest did not become ready.');
}

function withdraw(value) {
  const path = 'actions/variables/' + variable;
  if (github(path).value === value) github(path, null, 'DELETE');
}

function removeExpiredOffer() {
  let existing;
  try { existing = github('actions/variables/' + variable).value; } catch (error) {
    if (error.stderr?.includes('HTTP 404')) return;
    throw error;
  }
  const match = /^[a-f0-9]{40}:(\d{10}):oa-sign-[a-f0-9]{32}$/.exec(existing);
  if (!match || Date.now() / 1000 - Number(match[1]) < 180) throw new Error('Another signing offer is active.');
  withdraw(existing);
}

async function arm() {
  if (!/^[0-9a-f]{40}$/.test(sha) || github('git/ref/heads/main').object.sha !== sha) {
    throw new Error('Pass the full SHA currently at the tip of the trusted main branch.');
  }
  if (!probe) removeExpiredOffer();
  let runner, listener, offer;
  try {
    console.log('Starting isolated guest ' + name);
    const target = await boot();
    // Pass the one-job registration over a pinned SSH connection. gh and its token stay on the host.
    const registration = github('actions/runners/generate-jitconfig', {
      name, labels: [name], runner_group_id: 1, work_folder: '_work',
    });
    runner = registration.runner;
    if (!runner?.id || runner.name !== name || !registration.encoded_jit_config ||
        runner.labels?.length !== 1 || runner.labels[0].name !== name) throw new Error('Invalid JIT response.');
    listener = spawn('/usr/bin/ssh', [...ssh, target, '/usr/local/bin/oa-sign-listen'], {
      cwd: home, stdio: ['pipe', 'ignore', 'ignore'],
    });
    listener.stdin.on('error', () => { interrupted = true; });
    listener.stdin.end(sha + '\n' + registration.encoded_jit_config + '\n');
    const start = Date.now();
    let claimed = false;
    while (!interrupted && listener.exitCode === null && !listener.signalCode) {
      await sleep(claimed ? 10_000 : 3000);
      if (claimed) {
        if (Date.now() - start > 135 * 60_000) throw new Error('Exceeded the signing deadline.');
        continue;
      }
      if (Date.now() - start > 250_000) throw new Error('No job arrived before the offer expired.');
      let live;
      try { live = github('actions/runners/' + runner.id); } catch {
        // A transient API failure must not terminate a signing job the guest may already have accepted.
        continue;
      }
      if (live.name !== name || live.labels.length !== 1 || live.labels[0].name !== name) {
        throw new Error('Unexpected runner identity.');
      }
      if (live.busy) {
        claimed = true;
        console.log('Job accepted. Withdrawing the offer.');
        if (offer) {
          try { withdraw(offer); offer = undefined; } catch { /* Retry during cleanup. */ }
        }
      } else if (!offer && live.status === 'online') {
        if (probe) {
          console.log('Confirmed one online, idle, single-label runner. No offer created.');
          return;
        }
        offer = [sha, Math.floor(Date.now() / 1000), name].join(':');
        // Creation is exclusive. Do not replace another operator's offer.
        github('actions/variables', { name: variable, value: offer });
        console.log('READY for ' + sha + ' for 180 seconds. Start Desktop release now.');
      } else if (offer && live.status !== 'online') {
        throw new Error('The runner went offline before the job started.');
      }
    }
    if (!claimed || interrupted) throw new Error('The guest stopped before completing the session.');
  } finally {
    if (offer) {
      try { withdraw(offer); } catch { console.warn('Check for a stale ' + variable + ' variable. It expires automatically.'); }
    }
    if (listener?.exitCode === null) listener.kill();
    try { vm('stop', name, '--force'); } catch { /* It may already have stopped. */ }
    if (runner?.id) {
      try {
        if (github('actions/runners').runners.some(r => r.id === runner.id && r.name === name)) {
          github('actions/runners/' + runner.id, null, 'DELETE');
        }
      } catch { console.warn('Verify removal of the one-job runner ' + name); }
    }
    vm('delete', name, '--force');
    console.log('Destroyed ' + name);
  }
}

process.umask(0o077);
try { await arm(); } catch (error) {
  // Command errors can contain registration data. Never print output, arguments or environment here.
  console.error(error.cmd ? 'Local setup failed during ' + error.cmd.split(' ').slice(0, 2).join(' ') : error.message);
  process.exitCode = 1;
}
