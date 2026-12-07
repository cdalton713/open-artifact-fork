/**
 * Names from before the rename that the page runtime still answers to: the `window.openartifact` global, the Shell's
 * `open_artifact_*` URL parameters, `openArtifact` envelopes from an older Shell, and storage keys an older editor
 * left behind.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createShellProvider } from '../src/broker.ts';
import { LEGACY_RUNTIME_GLOBAL, installRuntime, useCapability, type CapabilityProvider } from '../src/client.ts';
import { shellArtifactId, shellOrigin } from '../src/shell.ts';
import type { OpenArtifactsRuntime } from '../src/capabilities.ts';

function memoryStorage(initial: Record<string, string>) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    get length() {
      return map.size;
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

/** Runs `fn` with `globals` defined on globalThis, then puts back what was there. */
async function withGlobals<T>(globals: Record<string, unknown>, fn: () => T | Promise<T>): Promise<T> {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [name, value] of Object.entries(globals)) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  try {
    return await fn();
  } finally {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
  }
}

const provider: CapabilityProvider = { get: () => null };

test('installRuntime moves older storage keys first, and installs window.openartifact as the same object', async () => {
  const local = memoryStorage({ 'open-artifact.docs.left-unsaved.a': 'draft', other: '1' });
  const session = memoryStorage({ 'open-artifact-shell.tab': 'x' });
  const win: Record<string, unknown> = {};
  await withGlobals({ window: win, localStorage: local, sessionStorage: session }, async () => {
    const runtime = installRuntime(provider);
    assert.equal(local.map.get('open-artifacts.docs.left-unsaved.a'), 'draft');
    assert.equal(local.map.has('open-artifact.docs.left-unsaved.a'), false);
    assert.equal(local.map.get('other'), '1');
    assert.equal(session.map.get('open-artifacts-shell.tab'), 'x');
    assert.equal(LEGACY_RUNTIME_GLOBAL, 'openartifact');
    assert.equal(win.openartifacts, runtime);
    assert.equal(win.openartifact, runtime);
    assert.equal(Object.getOwnPropertyDescriptor(win, 'openartifact')?.enumerable, false);
    assert.equal(installRuntime(provider), runtime, 'installed once');
  });
});

test('a runtime an older host installed as window.openartifact only is the one used', async () => {
  const older = { contract: '0.0.0', use: async (name: string) => (name === 'artifact' ? { older: true } : null) } as unknown as OpenArtifactsRuntime;
  const win: Record<string, unknown> = { openartifact: older };
  await withGlobals({ window: win }, async () => {
    assert.equal(installRuntime(provider), older);
    assert.equal(win.openartifacts, undefined, 'nothing installed over it');
    assert.deepEqual(await useCapability('artifact'), { older: true });
  });
});

test('a page framed by an older Shell finds it by open_artifact_shell and open_artifact_id', async () => {
  const win: Record<string, unknown> = { parent: {} };
  await withGlobals({ window: win }, () => {
    const older = 'http://127.0.0.1:9/a/?open_artifact_shell=http%3A%2F%2F127.0.0.1%3A7%2Fshell&open_artifact_id=art_0123456789ab';
    assert.equal(shellOrigin(older), 'http://127.0.0.1:7');
    assert.equal(shellArtifactId(older), 'art_0123456789ab');
    const both = 'http://127.0.0.1:9/a/?open_artifacts_shell=http%3A%2F%2F127.0.0.1%3A8&open_artifact_shell=http%3A%2F%2F127.0.0.1%3A7&open_artifacts_id=art_new&open_artifact_id=art_old';
    assert.equal(shellOrigin(both), 'http://127.0.0.1:8', 'the new name wins');
    assert.equal(shellArtifactId(both), 'art_new');
  });
});

test('the page broker posts both envelope keys and takes an answer an older Shell keyed openArtifact', async () => {
  const posted: Record<string, unknown>[] = [];
  const handlers: ((event: MessageEvent) => void)[] = [];
  const parent = { postMessage: (message: Record<string, unknown>) => posted.push(message) } as unknown as Window;
  await withGlobals(
    {
      location: { href: 'http://127.0.0.1:9/a/b/index.html' },
      window: { parent, addEventListener: (_: string, h: (event: MessageEvent) => void) => handlers.push(h) },
    },
    async () => {
      const shell = createShellProvider({ origin: 'http://shell.test', target: parent, fallback: { get: () => null }, wantTimeoutMs: 5000 });
      const pending = shell.get('room');
      assert.ok(posted.length > 0);
      for (const message of posted) assert.equal(message.openArtifact, message.openArtifacts);
      for (const h of handlers) h({ source: parent, origin: 'http://shell.test', data: { openArtifact: 'cap_grant', cap: 'room', ok: true, gen: 0 } } as MessageEvent);
      assert.ok(await pending, 'the grant keyed only openArtifact is read');
    },
  );
});
