/**
 * `open-artifacts --harness <name> [--session-env <VAR>] <command> …`: the app and the session written before the
 * command, for an app whose agent puts every command after one command line (Grok Bot's skill). They count for the whole
 * command, and a command that names its app this way is that app's agent: what only the person may do is refused.
 */

import { TEST_HOME, tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { agentVariables } from '../src/agent-session.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const BIN = fileURLToPath(new URL('../src/bin/open-artifacts.ts', import.meta.url));
const SHIPPED = [fileURLToPath(new URL('../harnesses', import.meta.url))];
const GROK_BOT = ['--harness', 'grok-bot', '--session-env', 'CURSOR_CONVERSATION_ID'];

let daemon: Daemon;
before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
});
after(() => daemon.close());

/** Runs the command line in a folder of its own, with none of the variables agent apps set but `env`'s. */
function run(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; out: string; err: string }> {
  const clean = { ...process.env };
  for (const name of [...agentVariables(SHIPPED).keys(), 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'CURSOR_CONVERSATION_ID']) delete clean[name];
  return new Promise((done) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: tempDir('open-artifacts-leading-'), env: { ...clean, OPEN_ARTIFACTS_HOME: TEST_HOME, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('close', (code) => done({ code, out, err }));
  });
}

/** Makes an artifact with `flags` before the command, and answers its owner. */
async function ownerWith(flags: string[], title: string, env: Record<string, string> = {}) {
  const made = await run([...flags, 'artifact', JSON.stringify({ action: 'publish', type_url: 'open-artifacts://type/design', title, open: 'never' })], env);
  assert.equal(made.code, 0, made.err || made.out);
  const owner = daemon.store.list().find((record) => record.title === title)?.owner;
  return owner ? [owner.harness, owner.session] : null;
}

test('the app and the session before the command, in either order, are the caller', async () => {
  assert.deepEqual(await ownerWith(GROK_BOT, 'Bot deck', { CURSOR_CONVERSATION_ID: 'chat-1' }), ['grok-bot', 'chat-1']);
  assert.deepEqual(await ownerWith(['--session-env', 'CURSOR_CONVERSATION_ID', '--harness', 'grok-bot'], 'Bot board', { CURSOR_CONVERSATION_ID: 'chat-2' }), ['grok-bot', 'chat-2']);
  // A session named in the environment wins, as it does everywhere.
  assert.deepEqual(await ownerWith(GROK_BOT, 'Bot doc', { CURSOR_CONVERSATION_ID: 'chat-3', OPEN_ARTIFACTS_SESSION: 'named' }), ['grok-bot', 'named']);
});

test('no variable, or a name that is none: the artifact is made, with no session', async () => {
  assert.ok(!(await ownerWith(GROK_BOT, 'No session'))?.[1]);
  assert.ok(!(await ownerWith(['--harness', 'grok-bot', '--session-env', 'not a variable'], 'Odd name', { CURSOR_CONVERSATION_ID: 'chat-4' }))?.[1]);
});

test('what only the person may do is refused, also where the app’s own variables are missing', async () => {
  const refused = await run([...GROK_BOT, 'remote', 'add', 'work', 'https://artifacts.example.com']);
  assert.notEqual(refused.code, 0);
  assert.match(refused.err, /is the person's decision, and this command runs inside an agent session \(grok-bot: --harness is set\)/);
  const marked = await run([...GROK_BOT, 'remote', 'add', 'work', 'https://artifacts.example.com'], { SAND_LOCAL_EXEC_GENERATION: '1' });
  assert.match(marked.err, /\(grok-bot: SAND_LOCAL_EXEC_GENERATION is set\)/);
});

test('quickstart gives the app’s own command line in its steps, not a path of this computer', async () => {
  const answer = await run([...GROK_BOT, 'artifact', '{"action":"quickstart","type":"design","title":"Poster"}'], { CURSOR_CONVERSATION_ID: 'chat-5' });
  assert.equal(answer.code, 0, answer.err || answer.out);
  const { steps, rules } = JSON.parse(answer.out) as { steps: string; rules: string };
  assert.match(steps, /npx -y @openartifactsai\/cli@\d+\.\d+\.\d+\S* --harness grok-bot --session-env CURSOR_CONVERSATION_ID /);
  assert.ok(!steps.includes('open-artifacts.mjs'), steps);
  assert.match(rules, /The rules of Grok Bot, the app you work in/);
});
