/**
 * The operating system's own key store, through the program the system comes with (no native module): the macOS login
 * keychain (`security`), the Secret Service of a Linux desktop (`secret-tool`, from libsecret) and Windows data
 * protection for the person's account (PowerShell), which encrypts and keeps nothing: there the file holds the
 * ciphertext.
 *
 * A secret goes to the program on standard input, never as an argument (`ps` shows those), and a failure never repeats
 * what the program printed. Each run has a time limit: a store that waits for somebody (locked, no desktop) fails.
 *
 * This keeps a key out of the files a program copies or a backup takes along. It does not keep it from a program that
 * runs as the person and asks the store for it.
 */

import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { KeyStoreName } from '@openartifactsai/protocol';

/** A key store. A reference is what `put` answered, without the key's last four characters. */
export interface SecretStore {
  readonly name: KeyStoreName;
  /** It keeps the secrets under the ids it is given, so one no file names any more has to be removed. */
  readonly keeps: boolean;
  /** Keeps `secret` under `id` and answers its reference. `label` is what the system's own list calls it. */
  put(id: string, secret: string, label: string): Promise<string>;
  get(reference: string): Promise<string>;
  /** Forgets what is kept under `id`; one that is not there is as good as forgotten. */
  remove(id: string): Promise<void>;
}

/** Why the store could not do it, in words a person can read: never what a program printed. */
export class SecretStoreError extends Error {
  override readonly name = 'SecretStoreError';
  /** It is about this one secret: the next one may do. */
  readonly ofSecret: boolean;

  constructor(message: string, options: { ofSecret?: boolean } = {}) {
    super(message);
    this.ofSecret = options.ofSecret === true;
  }
}

/** Runs a program with `input` on its standard input. */
export type RunProgram = (command: string, args: string[], input: string) => Promise<{ code: number | null; stdout: string; stderr: string }>;

/** How long one run may take, ms. Starting PowerShell alone can take several seconds. */
const RUN_MS = 20_000;
const OUTPUT_MAX = 64 << 10;
/** The name the keys have in the system's list. */
const SERVICE = 'Open Artifacts';
/** In front of an encoded secret: it says how it is written, and never lets it start with a dash. */
const ENCODED = 'k1.';

const encode = (secret: string): string => ENCODED + Buffer.from(secret, 'utf8').toString('base64url');

function decode(text: string): string {
  const value = text.trim();
  if (!value.startsWith(ENCODED)) throw new SecretStoreError('it answered something that is not a key kept here');
  return Buffer.from(value.slice(ENCODED.length), 'base64url').toString('utf8');
}

/** {@link RunProgram} for real, ended after `timeoutMs`. */
export function programRunner(timeoutMs = RUN_MS): RunProgram {
  return (command, args, input) =>
    new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      const out = { stdout: '', stderr: '' };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new SecretStoreError(`it did not answer within ${Math.round(timeoutMs / 1000)} seconds`));
      }, timeoutMs);
      for (const name of ['stdout', 'stderr'] as const) {
        child[name].setEncoding('utf8').on('data', (text: string) => {
          if (out[name].length < OUTPUT_MAX) out[name] += text;
        });
      }
      child.on('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(new SecretStoreError(error.code === 'ENOENT' ? 'its program is not on this computer' : `its program could not be started (${error.code ?? 'unknown'})`));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, ...out });
      });
      // A program that ends without reading its input closes the pipe: its exit code says the rest.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
}

/** The macOS login keychain. `keychain`: another keychain file, for tests ({@link systemSecretStore}). */
export function keychainStore(run: RunProgram = programRunner(), keychain?: string): SecretStore {
  const program = '/usr/bin/security';
  const where = keychain ? [keychain] : [];
  const quoted = (word: string): string => `"${word.replace(/["\\]/g, '\\$&')}"`;
  /** `security` reads a command of up to 4096 bytes, and cuts a longer one short. */
  const LINE_MAX = 4000;
  const failed = (code: number | null, stderr: string): SecretStoreError =>
    new SecretStoreError(
      /interaction is not allowed/i.test(stderr) ? 'the keychain is locked, or this session may not use it' : /could not be found/i.test(stderr) ? 'the keychain does not have it' : `security ended with code ${code}`,
    );
  const read = async (id: string): Promise<string> => {
    const { code, stdout, stderr } = await run(program, ['find-generic-password', '-a', id, '-s', SERVICE, '-w', ...where], '');
    if (code !== 0) throw failed(code, stderr);
    return decode(stdout);
  };
  return {
    name: 'keychain',
    keeps: true,
    async put(id, secret, label) {
      const line = ['add-generic-password', '-U', '-a', id, '-s', quoted(SERVICE), '-l', quoted(label), '-w', encode(secret), ...where.map(quoted)].join(' ');
      if (Buffer.byteLength(line) > LINE_MAX) throw new SecretStoreError('the key is too long for it', { ofSecret: true });
      // Interactive: the command, and the secret in it, comes on standard input.
      const { code, stderr } = await run(program, ['-i'], `${line}\n`);
      if (code !== 0) throw failed(code, stderr);
      return `oskey:${id}`;
    },
    get: (reference) => read(idOf(reference)),
    async remove(id) {
      const { code, stderr } = await run(program, ['delete-generic-password', '-a', id, '-s', SERVICE, ...where], '');
      if (code !== 0 && !/could not be found/i.test(stderr)) throw failed(code, stderr);
    },
  };
}

/** The Secret Service (GNOME Keyring, KWallet), through `secret-tool`. */
export function secretServiceStore(program: string, run: RunProgram = programRunner()): SecretStore {
  const attributes = (id: string): string[] => ['service', 'open-artifacts', 'id', id];
  const failed = (code: number | null, stderr: string): SecretStoreError =>
    new SecretStoreError(/D-?Bus|org\.freedesktop\.secrets|autolaunch/i.test(stderr) ? 'no Secret Service answers in this session' : `secret-tool ended with code ${code}`);
  return {
    name: 'secret-service',
    keeps: true,
    async put(id, secret, label) {
      const { code, stderr } = await run(program, ['store', `--label=${label}`, ...attributes(id)], encode(secret));
      if (code !== 0) throw failed(code, stderr);
      return `oskey:${id}`;
    },
    async get(reference) {
      const { code, stdout, stderr } = await run(program, ['lookup', ...attributes(idOf(reference))], '');
      // A secret that is not there: code 1 and not a word.
      if (code === 1 && !stderr.trim()) throw new SecretStoreError('it does not have the key');
      if (code !== 0) throw failed(code, stderr);
      return decode(stdout);
    },
    async remove(id) {
      const { code, stderr } = await run(program, ['clear', ...attributes(id)], '');
      if (code !== 0 && stderr.trim()) throw failed(code, stderr);
    },
  };
}

/** Windows data protection (DPAPI) for the person's account: the reference is the encrypted secret itself. */
export function dataProtectionStore(program: string, run: RunProgram = programRunner()): SecretStore {
  const convert = async (method: 'Protect' | 'Unprotect', base64: string): Promise<string> => {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      'Add-Type -AssemblyName System.Security',
      '$given = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
      `$made = [System.Security.Cryptography.ProtectedData]::${method}($given, $null, 'CurrentUser')`,
      '[Console]::Out.Write([Convert]::ToBase64String($made))',
    ].join('; ');
    const { code, stdout } = await run(program, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], `${base64}\n`);
    if (code !== 0 || !stdout.trim()) {
      throw new SecretStoreError(method === 'Protect' ? `PowerShell could not encrypt it (code ${code})` : 'it was encrypted by another account or computer, or is damaged');
    }
    return stdout.trim();
  };
  return {
    name: 'dpapi',
    keeps: false,
    put: async (_id, secret) => `dpapi:${await convert('Protect', Buffer.from(encode(secret)).toString('base64'))}`,
    get: async (reference) => decode(Buffer.from(await convert('Unprotect', idOf(reference)), 'base64').toString('utf8')),
    remove: async () => {},
  };
}

/** What follows a reference's scheme: an id, or a ciphertext. */
const idOf = (reference: string): string => reference.slice(reference.indexOf(':') + 1);

/** A program on the `PATH`, or null. */
function onPath(name: string, env: NodeJS.ProcessEnv): string | null {
  for (const dir of ['/usr/bin', ...(env.PATH ?? '').split(delimiter)]) {
    if (!dir) continue;
    try {
      accessSync(join(dir, name), constants.X_OK);
      return join(dir, name);
    } catch {
      /* the next one */
    }
  }
  return null;
}

/**
 * This computer's key store, or why there is none. Nothing is run here. `OPEN_ARTIFACTS_KEYCHAIN` names another keychain
 * file on macOS: for tests, which never touch the person's own.
 */
export function systemSecretStore(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): SecretStore | { missing: string } {
  if (platform === 'darwin') return keychainStore(programRunner(), env.OPEN_ARTIFACTS_KEYCHAIN || undefined);
  if (platform === 'win32') return dataProtectionStore(join(env.SystemRoot || env.windir || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  const program = platform === 'linux' ? onPath('secret-tool', env) : null;
  if (program) return secretServiceStore(program);
  return { missing: platform === 'linux' ? 'secret-tool (libsecret) is not installed' : 'this system has none that Open Artifacts knows' };
}
