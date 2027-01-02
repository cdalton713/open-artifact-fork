/**
 * The operating system's key stores: what each program is asked and what of a failure is said, against programs that
 * are not run; and for real, on a throwaway keychain (macOS) and with data protection (Windows). The person's own
 * keychain is never opened here.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { isKeyReference, parseKeyReference } from '@openartifactsai/protocol';
import { dataProtectionStore, keychainStore, programRunner, secretServiceStore, SecretStoreError, systemSecretStore, type RunProgram, type SecretStore } from '../src/secret-store.ts';

const SECRET = 'sk-test-secret-key-7f3a9c21';
const ID = '0123456789abcdef0123456789abcdef';

interface Run {
  command: string;
  args: string[];
  input: string;
}

/** A program that notes how it is run and answers what the test says. */
function program(answer: (run: Run) => { code?: number; stdout?: string; stderr?: string }): { run: RunProgram; runs: Run[] } {
  const runs: Run[] = [];
  return {
    runs,
    run: async (command, args, input) => {
      runs.push({ command, args, input });
      return { code: 0, stdout: '', stderr: '', ...answer({ command, args, input }) };
    },
  };
}

const says = (message: RegExp) => (error: unknown): boolean => error instanceof SecretStoreError && message.test(error.message) && !error.message.includes(SECRET);

/** The secret as the store writes it, taken from what `put` sent. */
const encoded = (text: string): string => /k1\.[A-Za-z0-9_-]+/.exec(text)![0];

test('macOS: the secret goes in on standard input and is in no argument; a long one is refused before it is cut short', async () => {
  let kept = '';
  const { run, runs } = program(({ args, input }) => {
    if (args[0] === '-i') kept = encoded(input);
    return { stdout: args[0] === 'find-generic-password' ? `${kept}\n` : '' };
  });
  const store = keychainStore(run, '/tmp/a "test".keychain');
  assert.equal(await store.put(ID, SECRET, 'Open Artifacts: model source "x"'), `oskey:${ID}`);
  assert.equal(await store.get(`oskey:${ID}`), SECRET);
  await store.remove(ID);
  assert.ok(runs.every(({ command }) => command === '/usr/bin/security'));
  for (const { args } of runs) for (const arg of args) assert.ok(!arg.includes(SECRET) && !arg.includes(kept), 'an argument is seen in ps');
  assert.equal(runs[0]!.input.split('\n').length, 2, 'one command');
  assert.match(runs[0]!.input, /-l "Open Artifacts: model source \\"x\\""/);
  assert.match(runs[0]!.input, /"\/tmp\/a \\"test\\"\.keychain"\n$/);
  assert.deepEqual([runs[1]!.args.at(-1), runs[2]!.args.at(-1)], Array(2).fill('/tmp/a "test".keychain'), 'the other keychain, each time');
  const count = runs.length;
  await assert.rejects(store.put(ID, 'x'.repeat(4000), 'x'), (error) => says(/too long/)(error) && (error as SecretStoreError).ofSecret);
  assert.equal(runs.length, count);
});

test('macOS: a failure is said in our words, never the program’s; what is not there is forgotten already', async () => {
  const at = (code: number, stderr: string): SecretStore => keychainStore(program(() => ({ code, stderr })).run);
  await assert.rejects(at(36, `security: ${SECRET}: User interaction is not allowed.`).put(ID, SECRET, 'x'), says(/locked/));
  await assert.rejects(at(1, `bad ${SECRET}`).put(ID, SECRET, 'x'), says(/^security ended with code 1$/));
  await assert.rejects(at(44, 'The specified item could not be found in the keychain.').get(`oskey:${ID}`), says(/does not have it/));
  await at(44, 'The specified item could not be found in the keychain.').remove(ID);
  await assert.rejects(keychainStore(program(() => ({ stdout: 'something else' })).run).get(`oskey:${ID}`), says(/not a key kept here/));
});

test('Linux: secret-tool gets the secret on standard input; a session without a Secret Service is said to have none', async () => {
  let kept = '';
  const { run, runs } = program(({ args, input }) => {
    if (args[0] === 'store') kept = input;
    return { stdout: args[0] === 'lookup' ? kept : '' };
  });
  const store = secretServiceStore('/usr/bin/secret-tool', run);
  assert.equal(await store.put(ID, SECRET, 'Open Artifacts: x'), `oskey:${ID}`);
  assert.equal(await store.get(`oskey:${ID}`), SECRET);
  await store.remove(ID);
  assert.deepEqual(runs.map((r) => r.args[0]), ['store', 'lookup', 'clear']);
  for (const { args } of runs) {
    assert.deepEqual(args.slice(-4), ['service', 'open-artifacts', 'id', ID]);
    for (const arg of args) assert.ok(!arg.includes(SECRET) && !arg.includes(kept));
  }
  const failing = (code: number, stderr = '') => secretServiceStore('/usr/bin/secret-tool', program(() => ({ code, stderr })).run);
  await assert.rejects(failing(1, 'Cannot autolaunch D-Bus without X11 $DISPLAY').put(ID, SECRET, 'x'), says(/no Secret Service answers/));
  await assert.rejects(failing(1).get(`oskey:${ID}`), says(/does not have the key/));
  await failing(1).remove(ID);
});

test('Windows: the ciphertext is the reference and nothing is kept; no argument has the secret', async () => {
  // Turned around, for a cipher.
  const turned = (base64: string): string => Buffer.from(Buffer.from(base64.trim(), 'base64').reverse()).toString('base64');
  const { run, runs } = program(({ input }) => ({ stdout: turned(input) }));
  const store = dataProtectionStore('powershell.exe', run);
  assert.equal(store.keeps, false);
  const reference = await store.put(ID, SECRET, 'x');
  assert.ok(isKeyReference(reference) && parseKeyReference(`${reference}#9c21`)?.hint === '9c21');
  assert.ok(!reference.includes(SECRET) && !Buffer.from(reference.slice(6), 'base64').toString().includes(SECRET));
  assert.equal(await store.get(reference), SECRET);
  assert.match(runs[0]!.args.join(' '), /-NonInteractive .*::Protect\(.*'CurrentUser'/);
  assert.match(runs[1]!.args.join(' '), /::Unprotect\(/);
  for (const { args } of runs) assert.ok(!args.join(' ').includes(runs[0]!.input.trim()));
  await assert.rejects(dataProtectionStore('powershell.exe', program(() => ({ code: 1, stderr: SECRET })).run).get(reference), says(/another account or computer/));
});

test('a program that does not answer is ended, and one that is not there says so', async () => {
  const started = Date.now();
  await assert.rejects(programRunner(300)(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], ''), says(/did not answer/));
  assert.ok(Date.now() - started < 15_000);
  await assert.rejects(programRunner()(join(tempDir(), 'no-such-program'), [], SECRET), says(/not on this computer/));
  const echoed = await programRunner()(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], SECRET);
  assert.deepEqual([echoed.code, echoed.stdout], [0, SECRET]);
});

test('each system has its store, or a reason why not', () => {
  const name = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv = {}) => {
    const store = systemSecretStore(platform, env);
    return 'missing' in store ? store.missing : store.name;
  };
  assert.deepEqual([name('darwin'), name('win32')], ['keychain', 'dpapi']);
  assert.match(name('freebsd'), /none/);
  assert.match(name('linux', { PATH: tempDir() }), /^(secret-service|secret-tool \(libsecret\) is not installed)$/);
});

/** What every real store has to do with keys of all sorts. */
async function keepsKeys(store: SecretStore): Promise<void> {
  for (const [i, secret] of [SECRET, `with "quotes", spaces, \\ and 密钥\n`, 'a'.repeat(2000)].entries()) {
    const id = `${i}${ID.slice(1)}`;
    const reference = await store.put(id, secret, `Open Artifacts: test ${i}`);
    assert.ok(isKeyReference(reference) && !reference.includes(secret));
    assert.equal(await store.get(reference), secret);
    await store.remove(id);
    if (store.keeps) await assert.rejects(store.get(reference), SecretStoreError);
  }
}

describe('a real keychain, made for this test', { skip: process.platform !== 'darwin' && 'macOS only' }, () => {
  const home = tempDir('open-artifacts-keychain-');
  const keychain = join(home, 'test.keychain-db');
  // A home of its own: `security` writes its settings there, never to the person's.
  const security = (...args: string[]) => execFileSync('/usr/bin/security', args, { env: { ...process.env, HOME: home }, timeout: 20_000, stdio: 'pipe' });
  before(() => {
    security('create-keychain', '-p', 'only-a-test', keychain);
    security('set-keychain-settings', keychain);
    security('unlock-keychain', '-p', 'only-a-test', keychain);
  });
  after(() => {
    if (existsSync(keychain)) security('delete-keychain', keychain);
  });

  test('keeps a key, gives it back and forgets it', async () => {
    const store = systemSecretStore('darwin', { OPEN_ARTIFACTS_KEYCHAIN: keychain });
    assert.ok(!('missing' in store));
    await keepsKeys(store);
  });
});

test('data protection of this Windows account encrypts a key and gives it back', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  const store = systemSecretStore('win32');
  assert.ok(!('missing' in store));
  await keepsKeys(store);
  await assert.rejects(store.get('dpapi:AAAA'), SecretStoreError);
});
