/**
 * Test setup, imported first by every test file: a temporary `OPEN_ARTIFACT_HOME`, no
 * user or installed types, a short wake merge window and no idle exit.
 */

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { agentVariables } from '../src/agent-session.ts';

/** A fresh temporary folder. */
/** The folders {@link tempDir} made: removed when the test process ends, so runs do not pile them up. */
const made: string[] = [];
process.once('exit', () => {
  for (const dir of made) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // still in use, or gone already
    }
  }
});

export function tempDir(prefix = 'open-artifact-test-'): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  made.push(dir);
  return dir;
}

/** The temporary Open Artifact home of this test process. */
export const TEST_HOME = tempDir('open-artifact-home-');

process.env.OPEN_ARTIFACT_HOME = TEST_HOME;
// The person's Open Artifact folder (`homeWorkspace`), where a session's artifacts go by default: never the real one.
process.env.OPEN_ARTIFACT_HOME_WORKSPACE = tempDir('open-artifact-home-workspace-');
process.env.OPEN_ARTIFACT_USER_TYPES = tempDir('open-artifact-user-types-');
process.env.OPEN_ARTIFACT_INSTALLED_TYPES = tempDir('open-artifact-installed-types-');
process.env.OPEN_ARTIFACT_WAKE_MERGE_MS = '40';
process.env.OPEN_ARTIFACT_IDLE_MS = '0';
process.env.OPEN_ARTIFACT_BROWSER = 'none';
process.env.OPEN_ARTIFACT_DESKTOP_LAUNCH = 'off';
// Paseo's and Orca's command lines: a daemon under test never offers or starts a session in an app running here.
process.env.OPEN_ARTIFACT_PASEO = 'off';
process.env.OPEN_ARTIFACT_ORCA = 'off';
// Runtime updates (runtime.ts) never reach the network or this computer's policy: a registry nothing listens on
// (tests that update start their own), no machine policy file, no user .npmrc.
process.env.OPEN_ARTIFACT_REGISTRY = 'http://127.0.0.1:9/';
process.env.OPEN_ARTIFACT_MACHINE_POLICY = join(TEST_HOME, 'no-machine-policy.json');
process.env.NPM_CONFIG_USERCONFIG = join(TEST_HOME, 'no-npmrc');
delete process.env.OPEN_ARTIFACT_RUNTIME_UPDATE;
delete process.env.OPEN_ARTIFACT_DAEMON_BIN;
delete process.env.OPEN_ARTIFACT_EXTRA_TYPES;
delete process.env.OPEN_ARTIFACT_BUILTIN_TYPES;
delete process.env.OPEN_ARTIFACT_SHELL_DIR;
delete process.env.OPEN_ARTIFACT_HOME_DIR;
// These tests may themselves run inside an agent's session (CLAUDECODE, CODEX_THREAD_ID, …): the command lines they
// start stand for a person's own terminal, where the publishing guard (`agent-session.ts`) lets everything through.
for (const variable of agentVariables([resolve(import.meta.dirname, '..', 'harnesses')]).keys()) delete process.env[variable];

/** Polls `check` until it returns a truthy value or the time runs out. */
export async function until<T>(check: () => T | Promise<T>, timeoutMs = 3000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((done) => setTimeout(done, 20));
  }
}

/**
 * Awaits `work` while holding a handle of this process, for a promise whose own timer holds none: the daemon unrefs its
 * inbox waits and wake merge windows so it can exit when idle (and `AbortSignal.timeout` unrefs its timer too). Node
 * 24's test runner waits for a test's promise; Node 22's ends the process as soon as the event loop is empty, and the
 * test is reported cancelled instead of awaited.
 */
export async function held<T>(work: Promise<T>): Promise<T> {
  const timer = setInterval(() => undefined, 50);
  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}
