/**
 * A dashboard page's scripts run with `dash` and `openartifacts` in scope, and with `openartifact`, the name before the
 * rename, which scripts written then use.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PageCapabilities } from '../src/page/capabilities.ts';
import { runPageScript, type DashApi } from '../src/page/runtime.ts';

describe('page script globals', () => {
  it('gives a script openartifacts, and openartifact as the same object', () => {
    const capabilities = { marker: 'caps' } as unknown as PageCapabilities;
    const dash = {} as DashApi;
    const seen: unknown[] = [];
    const failures: unknown[] = [];
    (globalThis as { __seen?: unknown[] }).__seen = seen;
    try {
      runPageScript({ file: 'page.html', text: 'globalThis.__seen.push(openartifacts, openartifact, dash);' }, dash, capabilities, (_file, error) => failures.push(error));
    } finally {
      delete (globalThis as { __seen?: unknown[] }).__seen;
    }
    assert.deepEqual(failures, []);
    assert.equal(seen[0], capabilities);
    assert.equal(seen[1], capabilities);
    assert.equal(seen[2], dash);
  });
});
