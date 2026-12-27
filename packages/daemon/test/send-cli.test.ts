/**
 * `open-artifacts send …` as its own process (`bin/open-artifacts.ts`) against this process's daemon: targets added,
 * changed, listed, tested and removed; an artifact sent, with what each place asks for, its progress and what comes
 * back; exit code 1 when it fails; a secret taken from a variable or standard input and never as an argument; and the
 * person's part refused inside an agent's session. The place is a program (`fixtures/send-program.mjs`): no network.
 */

import { tempDir } from './helpers.ts';
import { runTestCli } from './cli-helper.ts';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TOOL_SCHEMAS, type SendListResponse, type SendRun } from '@openartifactsai/protocol';
import { sendCommand, sendTargetsText, type SendCommandIo } from '../src/cli-send.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { files } from '../src/paths.ts';
import { PNG, startLetterType } from './send-letter-type.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/send-program.mjs', import.meta.url));
const KEY = 'program-key-0123456789-TAIL';

let daemon: Daemon;
let types: Server;
let letter = '';
const folder = tempDir('open-artifacts-send-cli-out-');
const dump = join(folder, 'given.json');
/** Every output of every command, to look for the key in. */
const outputs: string[] = [];

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

async function cli(args: string[], options: { stdin?: string; env?: Record<string, string>; cwd?: string } = {}): Promise<Run> {
  const result = await runTestCli(args, options);
  outputs.push(result.stdout, result.stderr);
  return result;
}
const good = async (args: string[], options?: Parameters<typeof cli>[1]): Promise<Run> => {
  const run = await cli(args, options);
  assert.equal(run.code, 0, `${args.join(' ')}\n${run.stdout}\n${run.stderr}`);
  return run;
};
const kept = (): Record<string, any> => JSON.parse(readFileSync(files.send(), 'utf8')).targets;

before(async () => {
  types = await startLetterType();
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  const root = join(tempDir('open-artifacts-send-cli-'), 'letter');
  mkdirSync(root);
  letter = daemon.store.create({ root, type: 'letter', title: 'A letter' }).id;
});

after(() => {
  daemon.close();
  types.close();
});

test('targets: added with a key from standard input or a variable, changed, tested, listed, removed', async () => {
  assert.match((await good(['send', 'targets'])).stdout, /Nothing is set up to send to yet/);
  const added = await good(['send', 'targets', 'add', 'blog', '--set', `folder=${folder}`, '--set', `dump=${dump}`, '--secret-stdin', '--label', 'My blog', '--', process.execPath, FIXTURE], { stdin: `${KEY}\n` });
  assert.match(added.stdout, /^blog: My blog, command .*send-program\.mjs, folder .*, key …TAIL$/m);
  assert.deepEqual(kept().blog.secrets, { key: KEY });
  const wechat = await good(['send', 'targets', 'add', 'mp', '--provider', 'wechat', '--set', 'appId=wx1', '--secret-env', 'NO_SUCH_SECRET_SET']);
  assert.match(wechat.stdout, /^mp: WeChat Official Account, .*key from \$NO_SUCH_SECRET_SET \(not set\).*not ready/m);
  assert.deepEqual(kept().mp.secrets, { appSecret: '${NO_SUCH_SECRET_SET}' });

  // A change keeps the rest: the program, its other settings, its key.
  await good(['send', 'targets', 'set', 'blog', '--set', 'titleMax=40']);
  assert.deepEqual([kept().blog.command, kept().blog.label, kept().blog.settings, kept().blog.secrets], [[process.execPath, FIXTURE], 'My blog', { folder, dump, titleMax: '40' }, { key: KEY }]);
  assert.match((await good(['send', 'targets', 'test', 'blog'])).stdout, /It works/);
  assert.equal((await cli(['send', 'targets', 'test', 'mp'])).code, 1);
  const list = JSON.parse((await good(['send', 'targets', 'list', '--json'])).stdout) as SendListResponse;
  assert.deepEqual(list.targets.map((target) => [target.name, target.ready]), [['blog', true], ['mp', false]]);
  assert.doesNotMatch((await good(['send', 'targets', 'remove', 'mp'])).stdout, /^mp:/m);
  assert.equal('mp' in kept(), false);
});

test('a secret is never an argument, and is not repeated when someone gives it as one', async () => {
  const before = readFileSync(files.send(), 'utf8');
  const secret = 'typed-secret-0123456789';
  for (const args of [
    ['--provider', 'wechat', '--set', 'appId=wx1', '--set', `appSecret=${secret}`],
    ['--provider', 'wechat', '--set', 'appId=wx1', '--secret', secret],
    ['--provider', 'wechat', '--set', 'appId=wx1', `--secret=${secret}`],
    ['--provider', 'wechat', '--set', 'appId=wx1', '--secret-env', secret],
    ['--provider', 'wechat', '--set', 'appId=wx1', secret],
    ['--set', `key=${secret}`, '--', process.execPath, FIXTURE],
  ]) {
    const run = await cli(['send', 'targets', 'add', 'other', ...args]);
    assert.equal(run.code, 1, args.join(' '));
    assert.equal(`${run.stdout}${run.stderr}`.includes(secret), false, run.stderr);
  }
  assert.equal(readFileSync(files.send(), 'utf8'), before);
});

test('send: what the place asks for, then the letter with a title and fields, its progress and its end', async () => {
  const facts = await good(['send', letter]);
  assert.match(facts.stdout, /^A letter$/m);
  assert.match(facts.stdout, /--field section=…  Section \(text, up to 40 characters\)/);
  const cwd = tempDir('open-artifacts-send-cwd-');
  writeFileSync(join(cwd, 'cover.png'), PNG);
  const sent = await good(['send', letter, '--to', 'blog', '--title', 'Hello', '--field', 'section=News = good', '--field', 'draft=true', '--field', 'cover=cover.png'], { cwd });
  assert.match(sent.stdout, /^Made a new one at My blog\./);
  assert.match(sent.stdout, /^  Left out: video\.$/m);
  const { request } = JSON.parse(readFileSync(dump, 'utf8'));
  assert.deepEqual([request.doc.title, request.fields.section, request.fields.draft, request.previous], ['Hello', 'News = good', true, null]);
  assert.ok(request.fields.cover, 'a picture is found from where the command runs');

  const again = JSON.parse((await good(['send', letter, '--to', 'blog', '--json'])).stdout) as SendRun;
  assert.deepEqual([again.state, again.result!.state], ['done', 'updated']);
  assert.equal((JSON.parse((await good(['send', letter, '--to', 'blog', '--new', '--json'])).stdout) as SendRun).result!.state, 'created');
  assert.match((await good(['send', letter])).stdout, /Last sent .*the next send replaces it; --new makes another/);
});

test('a send that fails says why and what to do, and ends with 1', async () => {
  for (const args of [['send', letter, '--to', 'nowhere'], ['send', 'art_000000000000', '--to', 'blog'], ['send', letter, '--to', 'blog', '--field', 'draft=perhaps'], ['send', letter, '--to', 'blog', '--new', '--update'], ['send', letter, '--to', 'blog', '--colour', 'red'], ['send', 'targets', 'dance', 'x']]) {
    const run = await cli(args);
    assert.equal(run.code, 1, args.join(' '));
    assert.notEqual(run.stderr, '');
  }
  await good(['send', 'targets', 'set', 'blog', '--set', 'fixture=refuse']);
  const refused = await cli(['send', letter, '--to', 'blog']);
  assert.equal(refused.code, 1);
  assert.notEqual(refused.stdout, '');
  await good(['send', 'targets', 'set', 'blog', '--set', 'fixture=']);
});

test("inside an agent's session: the targets are the person's; a send too, until they allow it", async () => {
  const env = { CLAUDECODE: '1' };
  for (const args of [['add', 'x', '--provider', 'wechat'], ['set', 'blog', '--label', 'x'], ['test', 'blog'], ['signin', 'blog'], ['signout', 'blog'], ['remove', 'blog'], ['set', 'blog', '--agent-may-send', 'on']]) {
    const run = await cli(['send', 'targets', ...args], { env });
    assert.equal(run.code, 1, args.join(' '));
    assert.match(run.stderr, /Only the person can do this/);
  }
  const refused = await cli(['send', letter, '--to', 'blog'], { env });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /Sending an artifact to another service/);
  // The person lets agents send to this one, and takes it back; the rest of the target stays as it was.
  const before = kept().blog;
  assert.match((await good(['send', 'targets', 'set', 'blog', '--agent-may-send', 'on'])).stdout, /An agent may send there when you ask it to\..*--agent-may-send off$/m);
  assert.deepEqual(kept().blog, { ...before, agentMaySend: true });
  assert.equal((await cli(['send', letter, '--to', 'blog'], { env })).code, 0);
  await good(['send', 'targets', 'set', 'blog', '--label', 'My blog']);
  assert.equal(kept().blog.agentMaySend, true);
  assert.match((await good(['send', 'targets', 'set', 'blog', '--agent-may-send', 'off'])).stdout, /Only you send there\..*--agent-may-send on$/m);
  assert.deepEqual(kept().blog, before);
  assert.equal((await cli(['send', letter, '--to', 'blog'], { env })).code, 1);
  assert.equal((await cli(['send', 'targets', 'set', 'blog', '--agent-may-send', 'maybe'])).code, 1);
  assert.equal((await cli(['send', letter], { env })).code, 0, 'where it can go may be read');
  // A draft in the person's own account needs no more than their request: the command goes on to the service itself.
  await good(['send', 'targets', 'add', 'mp', '--provider', 'wechat', '--set', 'appId=wx1', '--set', 'apiBase=http://127.0.0.1:9', '--secret-stdin'], { stdin: 'wechat-secret-0123456789' });
  const draft = await cli(['send', letter, '--to', 'mp', '--json'], { env });
  assert.doesNotMatch(draft.stderr, /person's decision/);
  assert.ok((JSON.parse(draft.stdout) as SendRun).error, draft.stdout);
  await good(['send', 'targets', 'remove', 'mp']);
  await good(['config', 'set', 'agentAccess', 'sharing']);
  assert.equal((await cli(['send', letter, '--to', 'blog'], { env })).code, 0);
  assert.equal((await cli(['send', 'targets', 'remove', 'blog'], { env })).code, 1);
  await good(['config', 'set', 'agentAccess', 'protected']);
});

test('signing in: the address is shown when no browser opens, and the command waits for the person', async () => {
  const states = ['out', 'out', 'in'];
  const out: string[] = [];
  const io: SendCommandIo = {
    args: ['signin', 'gdocs'],
    out: (value) => out.push(String(value)),
    say: () => undefined,
    personOnly: () => undefined,
    call: async <T,>(name: string): Promise<T> =>
      (name === 'send.signin' ? { url: 'https://accounts.example/auth?x=1' } : { targets: [{ name: 'gdocs', signIn: { state: states.shift(), account: 'someone@example.com', callback: '' } }], providers: [] }) as T,
    stdin: async () => '',
    browse: () => false,
    fail: (message) => {
      throw new Error(message);
    },
    pollMs: 1,
  };
  await sendCommand('targets', io);
  assert.deepEqual(out, ['Open this address in a browser on this computer to sign in:\nhttps://accounts.example/auth?x=1', 'Signed in as someone@example.com.']);
});

test('the key is in no output; the tool says `send` in a few words', () => {
  assert.equal(outputs.join('\n').includes(KEY), false);
  assert.match(sendTargetsText({ targets: [], providers: [] }), /Settings → Send targets/);
  assert.match(JSON.stringify(TOOL_SCHEMAS), /send a doc's/);
});
