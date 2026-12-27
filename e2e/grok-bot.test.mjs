// The Grok Bot plugin, as a person gives it to a Bot and the Bot uses it: the ZIP of the plugin the skill build writes
// (`skills/open-artifacts/vendor/agent-plugins/grok-bot/`, the same files as `dist/plugins/grok-bot/`), and the command
// line its SKILL.md gives, run as Grok Bot runs a command on the person's computer: by a shell, in the home folder, with
// the variables its shells have. npx is the real one; the `@openartifactsai/cli` it gets is this build's, `npm pack`ed, on
// a fake npm registry on 127.0.0.1. No test reaches the network, and Grok Bot itself is not run.
//
//  (a) The ZIP: no checker problem, SKILL.md's front matter, and the one command line it gives: npx, this version, the
//      app and the variable of its chat; no path of this computer.
//  (b) The first command, as SKILL.md writes it: npx downloads this version and runs it, the types answer, and the
//      daemon it starts outlives the command (the next command finds the same one and downloads nothing).
//  (c) `quickstart` gives the same command line in its steps, with Grok Bot's rules.
//  (d) An artifact made from the home folder goes in the person's Open Artifacts folder, never loose in the home folder,
//      and belongs to the chat (`grok-bot:<CURSOR_CONVERSATION_ID>`); long JSON is taken from a file (`--file`). A chat
//      whose id is not known still makes one.
//  (e) What only the person may do is refused, with and without Grok Bot's own variable.
//
// Needs `npm run build` and `node scripts/build-skill.mjs`; skipped, and says why, otherwise. No browser. Not on Windows,
// where the command lines of a skill are for another shell.
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { readFrontmatter } from '../packages/daemon/src/doubao-package.ts';
import { agentVariables } from '../packages/daemon/src/agent-session.ts';
import { GROK_BOT_LIMITS, GROK_BOT_ZIP_NAME, grokBotZipProblems, writeGrokBotZip } from '../packages/daemon/src/grok-bot-package.ts';
import { unpackEntrySync, zipEntries } from '../packages/server-sdk/src/zip.ts';
import { alive, until } from './lib/http.mjs';
import { freePort, packRuntime, startRegistry } from './lib/npm-registry.mjs';
import { removeTmp, repoRoot, tmpDir } from './lib/target.mjs';

const T = { timeout: 300000 };
const SKILL = path.join(repoRoot, 'skills', 'open-artifacts');
const BUILT = path.join(SKILL, 'vendor', 'agent-plugins', 'grok-bot');

/** Why this suite cannot run here, or false. */
function skipReason() {
  if (process.platform === 'win32') return 'the skill\u2019s commands are for a POSIX shell';
  const missing = ['vendor/open-artifacts.mjs', 'vendor/runtime.json', 'vendor/shell', 'vendor/agent-plugins/grok-bot/plugin.json'].filter(f => !fs.existsSync(path.join(SKILL, f)));
  return missing.length ? `the skill folder is not built (npm run build, node scripts/build-skill.mjs): no ${missing.join(', ')}` : false;
}
const skip = skipReason();
if (skip) console.log(`# grok-bot: skipped: ${skip}`);
const version = skip ? '0.0.0' : JSON.parse(fs.readFileSync(path.join(SKILL, 'vendor', 'runtime.json'), 'utf8')).version;
const COMMAND = `npx -y @openartifactsai/cli@${version} --harness grok-bot --session-env CURSOR_CONVERSATION_ID`;

describe('Grok Bot plugin: the ZIP, and its command line through npx', { skip }, () => {
  const ctx = {};

  /** One command line in the shell, in the home folder, as a Bot's Shell runs it on the person's computer. */
  const shell = (line, extra = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn('/bin/sh', ['-c', line], { cwd: ctx.userHome, env: { ...ctx.env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', d => (stdout += d));
      child.stderr.on('data', d => (stderr += d));
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`${line}: no answer\n${stderr}`));
      }, 240000);
      child.on('close', code => {
        clearTimeout(timer);
        let json;
        try {
          json = JSON.parse(stdout);
        } catch {}
        resolve({ code, stdout, stderr, json });
      });
    });
  const quoted = value => `'${JSON.stringify(value).replaceAll("'", `'\\''`)}'`;
  /** An `artifact` call; its JSON answer. */
  const artifact = async (args, extra) => {
    const r = await shell(`${COMMAND} artifact ${quoted(args)}`, extra);
    assert.ok(r.json, `artifact ${JSON.stringify(args)}: ${r.stdout}${r.stderr}`);
    assert.equal(r.json.error, undefined, JSON.stringify(r.json.error));
    return r.json;
  };
  const daemon = () => JSON.parse(fs.readFileSync(path.join(ctx.home, 'daemon.json'), 'utf8'));
  const tarballs = () => ctx.registry.requests.filter(url => url.endsWith('.tgz')).length;

  before(async () => {
    const root = tmpDir('grok-bot');
    ctx.userHome = path.join(root, 'user home');
    ctx.home = path.join(root, 'oa-home');
    ctx.workspace = path.join(root, 'OpenArtifacts');
    fs.mkdirSync(ctx.userHome, { recursive: true });
    // A static user type, so making an artifact needs no type server.
    const types = path.join(root, 'types');
    fs.mkdirSync(path.join(types, 'note'), { recursive: true });
    fs.writeFileSync(path.join(types, 'note', 'artifact-type.json'), JSON.stringify({ name: 'Note', description: 'A one-page note as a local HTML file.', when: 'The person wants a short note.' }));
    fs.writeFileSync(path.join(types, 'note', 'index.html'), '<!doctype html><meta charset="utf-8"><title>note</title><h1>A note</h1>\n');

    ctx.zip = path.join(root, GROK_BOT_ZIP_NAME);
    await writeGrokBotZip(BUILT, ctx.zip);
    ctx.registry = await startRegistry(packRuntime(tmpDir('grok-bot-npm')));
    const prefix = path.join(root, 'npm-prefix');
    fs.mkdirSync(path.join(prefix, 'lib'), { recursive: true });
    const env = { ...process.env };
    for (const name of Object.keys(env)) if (/^(OPEN_ARTIFACTS?_|CURSOR_|CLAUDE|CODEX)/.test(name) || /^npm_/i.test(name) || name.startsWith('NODE_')) delete env[name];
    for (const variable of agentVariables([path.join(repoRoot, 'packages', 'daemon', 'harnesses')]).keys()) delete env[variable];
    ctx.env = {
      ...env,
      HOME: ctx.userHome,
      PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
      npm_config_registry: ctx.registry.url,
      npm_config_cache: path.join(root, 'npm-cache'),
      npm_config_update_notifier: 'false',
      // A copy installed for the whole computer would be run instead of the one npx downloads here.
      npm_config_prefix: prefix,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_HOME_WORKSPACE: ctx.workspace,
      OPEN_ARTIFACTS_MACHINE_POLICY: path.join(root, 'no-policy.json'),
      OPEN_ARTIFACTS_USER_TYPES: types,
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(root, 'type-servers'),
      OPEN_ARTIFACTS_PORT: String(await freePort()),
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
      // What Grok Bot's app sets in the shells it starts on the person's computer.
      SAND_LOCAL_EXEC_GENERATION: '1',
      CURSOR_AGENT: '1',
      CURSOR_CONVERSATION_ID: 'chat-e2e-1',
    };
  });

  after(async () => {
    try {
      const { pid } = daemon();
      if (pid && alive(pid)) {
        process.kill(pid, 'SIGTERM');
        await until(() => !alive(pid), 10000);
      }
    } catch {}
    await ctx.registry?.close();
    removeTmp();
  });

  it('(a) the ZIP is one a Bot can be given, and its skill gives one command line', T, () => {
    const zip = fs.readFileSync(ctx.zip);
    assert.deepEqual(grokBotZipProblems(zip), []);
    const { entries } = zipEntries(zip);
    assert.deepEqual(entries.map(e => e.name), ['LICENSE', 'NOTICE', 'plugin.json', 'skills/open-artifacts/SKILL.md', 'skills/open-artifacts/reference/new-template.md', 'skills/open-artifacts/reference/new-type.md']);
    const read = name => unpackEntrySync(zip, entries.find(e => e.name === name), GROK_BOT_LIMITS.unpackedBytes).toString('utf8');
    assert.equal(JSON.parse(read('plugin.json')).version, version);
    const skill = read('skills/open-artifacts/SKILL.md');
    const front = readFrontmatter(skill);
    assert.equal(front.values.get('name'), 'open-artifacts');
    assert.equal(front.values.get('metadata').get('generated-by'), `open-artifacts ${version}`);
    ctx.first = `${COMMAND} artifact '{"action":"list","scope":"types"}'`;
    assert.ok(skill.includes(ctx.first), 'the command (b) runs');
    assert.ok(!skill.includes('scripts/open-artifacts.mjs'), 'no path of this computer');
    // The ZIP the plugins build wrote, when there is one, passes too.
    const dist = path.join(repoRoot, 'dist', 'plugins', GROK_BOT_ZIP_NAME);
    if (fs.existsSync(dist)) assert.deepEqual(grokBotZipProblems(fs.readFileSync(dist)), [], dist);
  });

  it('(b) the first command: npx downloads this version, and the daemon it starts outlives it', T, async () => {
    const r = await shell(ctx.first);
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.ok((r.json.types ?? []).some(t => t.id === 'note'), r.stdout);
    assert.equal(tarballs(), 1);
    const { pid, version: running } = daemon();
    assert.deepEqual([running, alive(pid)], [version, true]);
    const again = await shell(ctx.first);
    assert.equal(again.code, 0, again.stderr);
    assert.deepEqual([daemon().pid, tarballs()], [pid, 1], 'the same daemon, nothing downloaded');
  });

  it('(c) quickstart gives the same command line, with Grok Bot\u2019s rules', T, async () => {
    const { steps, rules } = await artifact({ action: 'quickstart', type: 'note', title: 'Bot note' });
    assert.ok(steps.includes(`${COMMAND} `), steps);
    assert.ok(!steps.includes('open-artifacts.mjs'), steps);
    assert.match(rules, /Run every Open Artifacts command on the person's computer/);
  });

  it('(d) an artifact made from the home folder: in the Open Artifacts folder, and the chat\u2019s', T, async () => {
    const file = path.join(ctx.userHome, 'call.json');
    fs.writeFileSync(file, JSON.stringify({ action: 'publish', type_url: 'open-artifacts://type/note', title: 'Bot note', open: 'never' }));
    const made = (await shell(`${COMMAND} artifact --file "$HOME/call.json"`)).json;
    assert.ok(made?.root.startsWith(ctx.workspace + path.sep), `in the Open Artifacts folder: ${JSON.stringify(made)}`);
    assert.equal(path.dirname(path.relative(ctx.workspace, made.root)), 'user-home', 'in the folder named after the home folder');
    assert.deepEqual(fs.readdirSync(ctx.userHome).filter(name => !name.startsWith('.') && name !== 'Library'), ['call.json'], 'nothing else in the home folder');
    // What the rules join at the end of the first write: the artifact's address, not its page's.
    const shown = await shell(`${COMMAND} open ${made.url} --browser`);
    assert.equal(shown.code, 0, shown.stderr);
    assert.equal(shown.json.view_url, made.view_url);
    const mine = (await artifact({ action: 'list' })).artifacts.find(a => a.url === made.url);
    assert.deepEqual([mine?.owner, mine?.mine], ['grok-bot:chat-e2e-1', true]);
    const other = (await artifact({ action: 'list' }, { CURSOR_CONVERSATION_ID: 'chat-e2e-2' })).artifacts.find(a => a.url === made.url);
    assert.deepEqual([other?.owner, other?.mine], ['grok-bot:chat-e2e-1', false], 'another chat sees whose it is');
    const nameless = await artifact({ action: 'publish', type_url: 'open-artifacts://type/note', title: 'No chat id', open: 'never' }, { CURSOR_CONVERSATION_ID: '' });
    assert.ok(nameless.root.startsWith(ctx.workspace + path.sep));
  });

  it('(e) what only the person may do is refused, with and without the app\u2019s variable', T, async () => {
    for (const [extra, variable] of [[{}, 'SAND_LOCAL_EXEC_GENERATION'], [{ SAND_LOCAL_EXEC_GENERATION: '' }, '--harness']]) {
      const r = await shell(`${COMMAND} remote add work https://artifacts.example.com`, extra);
      assert.notEqual(r.code, 0);
      assert.ok(r.stderr.includes(`runs inside an agent session (grok-bot: ${variable} is set)`), r.stderr);
    }
  });
});
