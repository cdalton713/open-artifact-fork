// Running an installed type's scripts/cli.mjs the way an agent does: `node cli.mjs <command> …`.
//
// The first time a suite uses a command it is that: a process of its own. The same command again goes to one process that
// keeps the installed cli.mjs loaded (cli-host.mjs) and runs it there, when it is one of WARM: a suite opens a folder for
// every case, and starting Node and reading 5 MB of code each time took longer than the case.
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quietEnv } from './no-browser.mjs';

/**
 * The environment the CLI sees: none of node:test's own variables, no daemon (OPEN_ARTIFACTS_*, or OPEN_ARTIFACT_*, their
 * names before 0.23, which the CLI still reads), no design systems from this machine, and the state folder and HOME the
 * suite gave it. What keeps pages off the person's screen stays (no-browser.mjs).
 */
function childEnv(base, extra = {}) {
  const env = { ...process.env, ...base, ...extra };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  delete env.OPEN_ARTIFACTS_DESIGN_SYSTEMS;
  delete env.OPEN_ARTIFACTS_ASSETS;
  for (const key of Object.keys(env)) if (/^OPEN_ARTIFACTS?_/.test(key) && !(key in base) && !(key in extra) && !(key in quietEnv)) delete env[key];
  return env;
}

/** Run `node <script> …args`; resolves {code, stdout, stderr, json} (json: stdout parsed, or undefined). */
export function run(script, args, { cwd = path.dirname(script), input, timeout = 60000, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => (stdout += d));
    child.stderr.on('data', d => (stderr += d));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${path.basename(script)} ${args.join(' ')}: no answer after ${timeout} ms\n${stderr}`));
    }, timeout);
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timer);
      let json;
      try {
        json = JSON.parse(stdout);
      } catch {}
      resolve({ code, stdout, stderr, json });
    });
    child.stdin.end(input ?? '');
  });
}

/**
 * Start `node <script> …args` and leave it running (`serve`, `wait`): resolves {child, line, exited, stdout(),
 * stderr()} once it printed its first line on stdout (`firstLine: false`: at once). Its pipes are still read (a server
 * writing to a closed pipe would die of EPIPE) but no longer hold the test file open, nor does the child: stop it with
 * child.kill() and await `exited` (removeTmp ends it otherwise).
 */
export function start(script, args, { cwd = path.dirname(script), env, timeout = 30000, firstLine = true } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const exited = new Promise(done => child.once('exit', (code, signal) => done({ code, signal })));
    let stdout = '';
    let stderr = '';
    let settled = false;
    const release = () => {
      clearTimeout(timer);
      child.stdout.unref?.();
      child.stderr.unref?.();
      child.unref();
    };
    const done = line => {
      if (settled) return;
      settled = true;
      release();
      resolve({ child, line, exited, stdout: () => stdout, stderr: () => stderr });
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      release();
      child.kill('SIGKILL');
      reject(new Error(`${path.basename(script)} ${args.join(' ')}: printed nothing in ${timeout} ms\n${stdout}${stderr}`));
    }, timeout);
    child.stderr.on('data', d => (stderr += d));
    child.stdout.on('data', d => {
      stdout += d;
      const end = stdout.indexOf('\n');
      if (firstLine && end >= 0) done(stdout.slice(0, end));
    });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      release();
      reject(error);
    });
    if (!firstLine) child.once('spawn', () => done(null));
    exited.then(({ code, signal }) => {
      if (settled) return;
      settled = true;
      release();
      reject(new Error(`${path.basename(script)} ${args.join(' ')} exited (${code ?? signal}) before it printed a line:\n${stdout}${stderr}`));
    });
  });
}

/** The commands that may run in the kept process: they read their arguments, answer and end, and hold nothing open. */
const WARM = new Set(['open', 'create', 'export', 'stop', 'status', 'check', 'context', 'comments', 'upload', 'list', 'read-db', 'write-db', 'read', 'update', 'batch', 'info']);
const HOST = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cli-host.mjs');

/** One kept process for `script`: `run(args, {env, cwd, timeout})` answers as `run` above does, one command after another. */
function warmCli(script) {
  let child = null;
  let last = Promise.resolve();
  /** The process, started when it is first asked for. It never holds the test file open, nor outlives it. */
  const up = (env) => new Promise((resolve, reject) => {
    if (child) return resolve(child);
    const started = fork(HOST, [script], { env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], execArgv: [] });
    started.once('error', reject);
    started.once('exit', (code) => {
      if (child === started) child = null;
      reject(new Error(`the kept command line of ${script} ended (${code})`));
    });
    started.once('message', () => {
      child = started;
      started.unref();
      started.channel?.unref();
      resolve(started);
    });
  });
  const ask = async (args, { env, cwd, timeout = 60000 }) => {
    const host = await up(env);
    return new Promise((resolve, reject) => {
      const done = (settle, value) => {
        clearTimeout(timer);
        host.off('message', answered);
        host.off('exit', ended);
        settle(value);
      };
      const answered = ({ code, stdout, stderr }) => {
        let json;
        try {
          json = JSON.parse(stdout);
        } catch {}
        done(resolve, { code, stdout, stderr, json });
      };
      const ended = (code) => done(reject, new Error(`${path.basename(script)} ${args.join(' ')} ended the process it ran in (${code})`));
      const timer = setTimeout(() => {
        host.kill('SIGKILL');
        done(reject, new Error(`${path.basename(script)} ${args.join(' ')}: no answer after ${timeout} ms`));
      }, timeout);
      host.on('message', answered);
      host.once('exit', ended);
      host.send({ args, env, cwd });
    });
  };
  return {
    run(args, options) {
      const answer = last.then(() => ask(args, options));
      last = answer.catch(() => {});
      return answer;
    },
  };
}

/** The CLI of an installed type folder, with the suite's own environment (`env`: OPEN_ARTIFACTS_TYPE_SERVER_HOME, HOME). */
export function cli(typeDir, base = {}) {
  const script = path.join(typeDir, 'scripts', 'cli.mjs');
  const cwd = path.dirname(typeDir);
  const opts = o => ({ cwd, ...o, env: childEnv(base, o?.env) });
  const warm = warmCli(script);
  const met = new Set(); // the commands that have run as a process of their own
  const ask = async (args, o) => {
    const options = opts(o);
    if (met.has(args[0]) && options.input === undefined) return warm.run(args, options);
    const answer = await run(script, args, options);
    if (WARM.has(args[0])) met.add(args[0]);
    return answer;
  };
  return {
    script,
    env: extra => childEnv(base, extra),
    run: ask,
    start: (args, o) => start(script, args, opts(o)),
    /** Run a command that must succeed and print JSON; returns the JSON. */
    async json(args, o) {
      const r = await ask(args, o);
      assert.equal(r.code, 0, `cli.mjs ${args.join(' ')} exited ${r.code}\n${r.stderr || r.stdout}`);
      assert.ok(r.json !== undefined, `cli.mjs ${args.join(' ')} printed no JSON:\n${r.stdout.slice(0, 500)}`);
      return r.json;
    },
  };
}
