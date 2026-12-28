#!/usr/bin/env node
// End-to-end tests of the built artifact types. See e2e/README.md.
//
//   npm run e2e                               artifact-types/ (build first: npm run build)
//   npm run e2e -- --dir <path>               any copy of artifact-types/
//   npm run e2e -- --only design              some suites (file names in e2e/ without .test.mjs; a suite run in
//                                             parts brings its parts, design-2 and design-3)
//   npm run e2e -- --no-browser               skip the Chrome checks
//   npm run e2e -- --keep                     keep the temporary folders
//   npm run e2e -- --concurrency 4            suites at once (default: two for every three cores, one for
//                                             every 3 GB of memory, 2 to 12; E2E_CONCURRENCY)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { fileURLToPath } from 'node:url';
import { defaultConcurrency, keepTimes, longestFirst, readTimes, runAll } from './lib/schedule.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const suites = fs.readdirSync(here).filter(f => f.endsWith('.test.mjs')).map(f => f.slice(0, -'.test.mjs'.length)).sort();
// The suites' environment: run() below starts each suite with this process's own.
const env = process.env;
// Our variables by their names before 0.23 (OPEN_ARTIFACT_*), from an older plugin's session or a shell profile: every
// process under test still reads them, so one would point a suite at this computer's own home or daemon. A suite that
// tests them sets them itself.
for (const name of Object.keys(env)) if (name.startsWith('OPEN_ARTIFACT_')) delete env[name];
// The suites' `open-artifacts` commands stand for a person's own terminal. Run from inside an agent's session (these
// variables), the command line would refuse publish and the remote changes (packages/daemon/src/agent-session.ts).
const { agentVariables } = await import('../packages/daemon/src/agent-session.ts');
for (const variable of agentVariables([path.join(path.dirname(here), 'packages', 'daemon', 'harnesses')]).keys()) delete env[variable];
let only = null;
let concurrency = Number(env.E2E_CONCURRENCY) || defaultConcurrency(os.availableParallelism(), os.totalmem());

const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  const value = () => {
    const v = args[++i];
    if (!v) fail(`${arg} needs a value`);
    return v;
  };
  if (arg === '--dir') env.E2E_DIR = path.resolve(value());
  else if (arg === '--only') only = value().split(',').map(s => s.trim()).filter(Boolean);
  else if (arg === '--no-browser') env.E2E_BROWSER = '0';
  else if (arg === '--keep') env.E2E_KEEP = '1';
  else if (arg === '--concurrency') {
    concurrency = Number(value());
    if (!Number.isInteger(concurrency) || concurrency < 1) fail('--concurrency takes a whole number of suites');
  }
  else if (arg === '-h' || arg === '--help') {
    const lines = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
    console.log(lines.slice(1, lines.findIndex(l => l.startsWith('import'))).map(l => l.slice(3)).join('\n'));
    console.log(`\nSuites: ${suites.join(', ')}`);
    process.exit(0);
  } else fail(`unknown option ${arg} (--help)`);
}

const dir = env.E2E_DIR ?? path.join(path.dirname(here), 'artifact-types');
if (!fs.existsSync(path.join(dir, 'design', 'SKILL.md'))) fail(`${dir} holds no built types`);
const unknown = (only ?? []).filter(s => !suites.includes(s));
if (unknown.length) fail(`no suite ${unknown.join(', ')} (there are ${suites.join(', ')})`);

// The longest suites start first, so none of them starts last and runs on alone while the others are done: by the times
// this checkout's last runs kept, else by a first guess (lib/schedule.mjs).
const timesFile = path.join(path.dirname(here), 'node_modules', '.cache', 'open-artifacts-e2e', 'times.json');
// The parts of a suite run in parts (design-2.test.mjs for design) come with it.
const parts = only?.flatMap(s => suites.filter(p => p.startsWith(`${s}-`) && /^\d+$/.test(p.slice(s.length + 1))));
const chosen = longestFirst([...new Set([...(only ?? suites), ...(parts ?? [])])], readTimes(timesFile));
console.log(`# e2e: ${dir}${env.E2E_BROWSER === '0' ? ' (no browser)' : ''}, ${concurrency} suites at a time`);
// The Cloudflare suites serve `deploy/cloudflare/dist` with `wrangler dev`, several at a time: build it once here, so
// no suite rebuilds it under another's running wrangler (see buildWorkers in e2e/lib/cloudflare.mjs). When this build
// fails, each suite builds for itself and reports why.
const deploy = path.join(path.dirname(here), 'deploy', 'cloudflare');
if (chosen.some(s => s.startsWith('cloudflare')) && fs.existsSync(path.join(deploy, 'node_modules', '.bin', 'wrangler'))) {
  const built = spawnSync(process.execPath, ['build.mjs'], { cwd: deploy, encoding: 'utf8' });
  if (built.status === 0) env.E2E_CLOUDFLARE_BUILT = '1';
  else console.log(`# e2e: building deploy/cloudflare failed; each Cloudflare suite builds for itself:\n${`${built.stdout}${built.stderr}`.replace(/^/gm, '#   ')}`);
}
// A run starts a few thousand Node processes (command lines, daemons, type servers, the suites) out of the same few
// files: each finds them compiled, and their types stripped, by the first. Gone with the run, so nothing stale is kept.
if (!env.NODE_COMPILE_CACHE) {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'open-artifacts-e2e-compiled-'));
  env.NODE_COMPILE_CACHE = cache;
  process.on('exit', () => fs.rmSync(cache, { recursive: true, force: true, maxRetries: 3 }));
}
// The person's Open Artifacts folder, the agent apps running on this computer, GitHub and the web's release notes are
// kept from the suites by lib/target.mjs, which every suite imports, run here or by hand.
// Each suite is a run() of its own, so it can be timed, and one of a kind that is held back (lib/schedule.mjs) lets the
// next go first. Its events are kept and handed to the reporter when it ends: the suites' lines never mix.
const events = new PassThrough({ objectMode: true });
const out = events.compose(spec);
out.pipe(process.stdout);
// A suite that skips itself (deploy/cloudflare not installed, no Chrome, not built…) says why in one line among the
// rest, and the totals count none of its cases, not even as skipped: the end names each one again, with its reason.
const skipped = new Set();
const totals = {};
const took = {};
const times = {};
const began = Date.now();
await runAll(chosen, concurrency, suite => new Promise((resolve, reject) => {
  const started = Date.now();
  const kept = [];
  let failed = false;
  const stream = run({ files: [path.join(here, `${suite}.test.mjs`)], concurrency: 1 });
  stream.on('data', event => {
    const { type, data } = event;
    if (type === 'test:fail' && !data.todo) failed = true;
    if (type === 'test:pass' && data.nesting === 0 && data.skip) skipped.add(`${suite}: ${data.skip === true ? 'skipped' : data.skip}`);
    // The suite's own totals are added up, and said once at the end.
    const total = type === 'test:diagnostic' && data.nesting === 0 && /^(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) ([\d.]+)$/.exec(data.message);
    if (total) totals[total[1]] = (totals[total[1]] ?? 0) + Number(total[2]);
    else if (type !== 'test:summary') kept.push(event);
  });
  stream.on('error', reject);
  stream.on('end', () => {
    if (failed) process.exitCode = 1;
    took[suite] = Math.round((Date.now() - started) / 1000);
    // Only what a whole run took orders the next one: not a suite that failed half way, or skipped itself.
    if (!failed && !kept.some(({ type, data }) => type === 'test:pass' && data.nesting === 0 && data.skip)) times[suite] = took[suite];
    for (const event of kept) events.write(event);
    resolve();
  });
}));
const wall = Date.now() - began;
for (const [name, count] of Object.entries({ ...totals, duration_ms: wall })) events.write({ type: 'test:diagnostic', data: { nesting: 0, message: `${name} ${count}`, level: 'info' } });
events.end();
if (env.E2E_BROWSER !== '0') keepTimes(timesFile, times);
out.on('end', () => {
  const minutes = ms => (ms / 60000).toFixed(1);
  console.log(`# e2e: ${chosen.length} suites in ${minutes(wall)} min, ${minutes(totals.duration_ms ?? 0)} min one after another; the longest: ${Object.entries(took).toSorted(([, a], [, b]) => b - a).slice(0, 6).map(([suite, s]) => `${suite} ${s} s`).join(', ')}`);
  if (skipped.size) console.log(`# e2e: not run, skipped with the reason:\n${[...skipped].map(line => `#   ${line}`).join('\n')}`);
});

function fail(message) {
  console.error(`e2e: ${message}`);
  process.exit(2);
}
