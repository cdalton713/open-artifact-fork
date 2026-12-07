/**
 * The type server's entry adopts the variables' names from before 0.23 (`OPEN_ARTIFACT_*`): an older daemon, skill or
 * script passes only those.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

const MODULE = new URL('../src/legacy-env.ts', import.meta.url).href;

/** The `OPEN_ARTIFACTS_*` variables a process sees after importing the module, started with `env`. */
function adopted(env: Record<string, string>): Record<string, string> {
  const base: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(base)) if (/^OPEN_ARTIFACTS?_/.test(key)) delete base[key];
  const script = `await import(${JSON.stringify(MODULE)}); console.log(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('OPEN_ARTIFACTS_')))));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...base, ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout) as Record<string, string>;
}

test('an old name counts under the new one; a new one that is set, even empty, wins', () => {
  assert.deepEqual(adopted({ OPEN_ARTIFACT_PORT: '4999', OPEN_ARTIFACT_SECRET: 's' }), { OPEN_ARTIFACTS_PORT: '4999', OPEN_ARTIFACTS_SECRET: 's' });
  assert.deepEqual(adopted({ OPEN_ARTIFACT_PORT: '4999', OPEN_ARTIFACTS_PORT: '4800' }), { OPEN_ARTIFACTS_PORT: '4800' });
  assert.deepEqual(adopted({ OPEN_ARTIFACT_HOME: '/old', OPEN_ARTIFACTS_HOME: '' }), { OPEN_ARTIFACTS_HOME: '' });
  assert.deepEqual(adopted({}), {});
});
