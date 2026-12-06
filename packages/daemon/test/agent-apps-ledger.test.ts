/**
 * `installs.json` written by actions that run side by side: each change holds the lock while it reads, changes and
 * writes, so none loses another's record; a lock left by a process that is gone is taken over; the lock goes when the
 * change throws.
 */

import { world } from './agent-apps-helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { readLedger, updateLedger, withLedgerLock } from '../src/agent-apps/ledger.ts';
import { agentInstallsOf } from '../src/paths.ts';

const LEDGER = new URL('../src/agent-apps/ledger.ts', import.meta.url).href;

/** A process that records the app `id` in the ledger of `home`, after holding the lock a little longer than needed. */
function recordApp(home: string, id: string): Promise<number> {
  const script = `
    import { updateLedger } from ${JSON.stringify(LEDGER)};
    const ctx = { home: ${JSON.stringify(home)} };
    updateLedger(ctx, (ledger) => {
      const until = Date.now() + 15;
      while (Date.now() < until);
      ledger.apps[${JSON.stringify(id)}] = { version: '1.0.0', method: 'copy', path: '/x/${id}', at: new Date().toISOString() };
    });
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'ignore', 'inherit'] });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

test('actions side by side: every one’s record is kept', async () => {
  const w = world();
  const ids = Array.from({ length: 8 }, (_, i) => `app-${i}`);
  const codes = await Promise.all(ids.map((id) => recordApp(w.ctx.home, id)));
  assert.deepEqual(codes, ids.map(() => 0));
  assert.deepEqual(Object.keys(readLedger(w.ctx).apps).sort(), ids);
  assert.equal(existsSync(`${agentInstallsOf(w.ctx.home)}.lock`), false, 'the lock was left');
});

test('a lock left by a process that is gone is taken over; the lock goes when the change throws', () => {
  const w = world();
  const lock = `${agentInstallsOf(w.ctx.home)}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  // No process has this pid (it is above every system's pid limit).
  writeFileSync(lock, '2147483646');
  updateLedger(w.ctx, (ledger) => void (ledger.apps.cursor = { version: '1.0.0', method: 'copy', path: '/x', at: '' }));
  assert.equal(readLedger(w.ctx).apps.cursor?.version, '1.0.0');
  assert.equal(existsSync(lock), false);
  assert.throws(() => withLedgerLock(agentInstallsOf(w.ctx.home), () => {
    throw new Error('boom');
  }), /boom/);
  assert.equal(existsSync(lock), false, 'the lock stayed after a throw');
});
