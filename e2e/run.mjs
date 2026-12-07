#!/usr/bin/env node
// End-to-end tests of the built artifact types. See e2e/README.md.
//
//   npm run e2e                               artifact-types/ (build first: npm run build)
//   npm run e2e -- --dir <path>               any copy of artifact-types/
//   npm run e2e -- --only design              some suites (file names in e2e/ without .test.mjs; a suite run in
//                                             parts brings its parts, design-2 and design-3)
//   npm run e2e -- --no-browser               skip the Chrome checks
//   npm run e2e -- --keep                     keep the temporary folders
//   npm run e2e -- --concurrency 4            suites at once (default: half the cores, 2 to 8; E2E_CONCURRENCY)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const suites = fs.readdirSync(here).filter(f => f.endsWith('.test.mjs')).map(f => f.slice(0, -'.test.mjs'.length)).sort();
// The suites' environment: run() below starts each suite with this process's own.
const env = process.env;
// Our variables by their names before 0.23 (OPEN_ARTIFACT_*), from an older plugin's session or a shell profile: every
// process under test still reads them, so one would point a suite at this computer's own home or daemon. A suite that
// tests them sets them itself.
for (const name of Object.keys(env)) if (name.startsWith('OPEN_ARTIFACT_')) delete env[name];
// The person's Open Artifacts folder (`homeWorkspace`), where a session's artifacts go when nothing says otherwise:
// a temporary one, so no suite writes into the real ~/OpenArtifacts.
env.OPEN_ARTIFACTS_HOME_WORKSPACE ??= fs.mkdtempSync(path.join(os.tmpdir(), 'open-artifacts-e2e-home-workspace-'));
// The suites' `open-artifacts` commands stand for a person's own terminal. Run from inside an agent's session (these
// variables), the command line would refuse publish and the remote changes (packages/daemon/src/agent-session.ts).
const { agentVariables } = await import('../packages/daemon/src/agent-session.ts');
for (const variable of agentVariables([path.join(path.dirname(here), 'packages', 'daemon', 'harnesses')]).keys()) delete env[variable];
let only = null;
let concurrency = Number(env.E2E_CONCURRENCY) || Math.max(2, Math.min(8, Math.floor(os.availableParallelism() / 2)));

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

// The longest suites start first, so none of them starts last and runs on alone while the others are done. Each took
// a minute or more on a full run; the rest follow by name.
const SLOW = ['design', 'design-2', 'design-3', 'host-exports', 'slides', 'cloudflare-idle', 'sheets', 'whiteboard', 'data', 'docs', 'type-packages', 'design-system', 'motion', 'cloudflare-link', 'host-refresh'];
const rank = s => (SLOW.includes(s) ? SLOW.indexOf(s) : SLOW.length);
// The parts of a suite run in parts (design-2.test.mjs for design) come with it.
const parts = only?.flatMap(s => suites.filter(p => p.startsWith(`${s}-`) && /^\d+$/.test(p.slice(s.length + 1))));
const chosen = [...new Set([...(only ?? suites), ...(parts ?? [])])].toSorted((a, b) => rank(a) - rank(b) || a.localeCompare(b));
const files = chosen.map(s => path.join(here, `${s}.test.mjs`));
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
// A daemon under test must not offer, wake or start a session of an agent app that happens to run on this computer:
// a profile's `nudge` and `start` look for the app under this folder, which has none (every suite's process gets it).
if (!process.env.OPEN_ARTIFACTS_APP_HOME) {
  const appHome = fs.mkdtempSync(path.join(os.tmpdir(), 'open-artifacts-e2e-app-home-'));
  process.env.OPEN_ARTIFACTS_APP_HOME = appHome;
  process.on('exit', () => fs.rmSync(appHome, { recursive: true, force: true }));
}
// Nor start one in Paseo or Orca, apps that host several agents: their command lines are not looked for (a suite
// that needs one points the variable at a stand-in).
process.env.OPEN_ARTIFACTS_PASEO ??= 'off';
process.env.OPEN_ARTIFACTS_ORCA ??= 'off';
// run(), not `node --test`: that sorts the files by name, and these run in the order above.
const stream = run({ files, concurrency });
stream.on('test:fail', ({ todo }) => {
  if (!todo) process.exitCode = 1;
});
// A suite that skips itself (deploy/cloudflare not installed, no Chrome, not built…) says why in one line among the
// rest, and the totals count none of its cases, not even as skipped: the end names each one again, with its reason.
const skipped = new Set();
stream.on('test:pass', ({ nesting, skip, file, name }) => {
  if (nesting === 0 && skip) skipped.add(`${file ? path.basename(file, '.test.mjs') : name}: ${skip === true ? 'skipped' : skip}`);
});
const out = stream.compose(spec);
out.pipe(process.stdout);
out.on('end', () => {
  if (skipped.size) console.log(`# e2e: not run, skipped with the reason:\n${[...skipped].map(line => `#   ${line}`).join('\n')}`);
});

function fail(message) {
  console.error(`e2e: ${message}`);
  process.exit(2);
}
