/**
 * A reconnect with messages the host does not take: when the daemon restarts, the harness-kit client attaches the
 * session again and the daemon hands it what waited; what `wake` does not take goes back to the daemon's inbox
 * (`inbox.return`), so nothing is held only in the host's memory.
 *
 *  (a) A request from the page while the host turns it down waits in the inbox. The daemon restarts; the kit's
 *      re-attach takes it, `wake` turns it down again, and it goes back: the session's next tool call has it in
 *      `messages`, once.
 *  (b) The same after another restart, answered to `ArtifactComments wait`; a request that comes during the wait
 *      is taken by it at once.
 *  (c) It is on disk while it waits: a daemon restarted again before any call still has it for the next call.
 */

import { tempDir, TEST_HOME, until } from './helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness, type Harness } from '@openartifactsai/harness-kit';
import type { DaemonState } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

describe('a reconnect hands back what the host did not take', () => {
  let daemon: Daemon;
  let state: DaemonState;
  let host: Harness;
  let workspace: string;
  let shellDir: string;
  let port = 0;
  let id: string;
  let attaches = 0;
  const woken: string[] = [];
  const kitLog: string[] = [];

  const caller = () => ({ session: 'reattach-1', workspace });
  const texts = (result: Record<string, any> | undefined): string[] => (Array.isArray(result?.messages) ? result.messages : []);
  const daemonLog = (): string => fs.readFileSync(path.join(TEST_HOME, 'logs', 'daemon.log'), 'utf8');

  const start = async () => {
    daemon = await startDaemon({ port, quiet: true, shellDir, homeDir: path.join(shellDir, 'no-home') });
    port = daemon.port;
    state = (await until(() => readDaemon(), 5_000))!;
  };
  const stop = async () => {
    if (!daemon) return;
    const closed = new Promise<void>((resolve) => daemon.server.once('close', resolve));
    daemon.close();
    await Promise.all([closed, daemon.drained()]);
  };
  const restart = async () => {
    const beforeCount = attaches;
    await stop();
    await start();
    await until(() => host.connected && attaches > beforeCount, 15_000);
  };
  const ask = (text: string) => api<{ via?: string }>(state, 'artifacts.ask', { id, text });
  /** How often the kit has handed messages back. It says so once the daemon has answered, after the daemon's own log line. */
  const handedBack = (): number => kitLog.filter((line) => /were not taken; they wait in its inbox again/.test(line)).length;

  before(async () => {
    const root = tempDir('open-artifacts-reattach-');
    workspace = path.join(root, 'work');
    const types = path.join(root, 'types');
    const noBuiltin = path.join(root, 'no-builtin');
    shellDir = path.join(root, 'shell');
    for (const dir of [workspace, types, noBuiltin, shellDir]) fs.mkdirSync(dir, { recursive: true });
    const note = path.join(types, 'note');
    fs.mkdirSync(note);
    fs.writeFileSync(path.join(note, 'artifact-type.json'), JSON.stringify({ name: 'Note', description: 'A one-page note as a local HTML file.', when: 'The person wants a short note.' }));
    fs.writeFileSync(path.join(note, 'index.html'), '<!doctype html><meta charset="utf-8"><title>note</title><h1>A note</h1>\n');

    process.env.OPEN_ARTIFACTS_USER_TYPES = types;
    process.env.OPEN_ARTIFACTS_BUILTIN_TYPES = noBuiltin;
    process.env.OPEN_ARTIFACTS_TYPE_SERVER_HOME = path.join(root, 'type-servers');
    await start();

    host = await createHarness({
      harness: 'reattach-e2e',
      agentName: 'Reattach',
      home: TEST_HOME,
      autoStart: false,
      reconnect: { minMs: 50, maxMs: 200 },
      caps: { tools: 'native', wake: { resume: true } },
      // Turns every request down, as a host does for one its agent cannot take.
      wake: (params) => {
        woken.push(params.text);
        return 'failed';
      },
      log: (line) => void kitLog.push(line),
    });
    host.on('state', (next) => {
      if (next === 'connected') attaches++;
    });
    await host.ready();
    await host.attach({ ...caller(), title: 'Reattach chat', status: 'idle' });
    const made = (await host.call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/note', title: 'Note', folder: 'note', open: 'never' }, caller())) as Record<string, any>;
    assert.equal(made.error, undefined, JSON.stringify(made.error));
    id = String(made.url).split('/').at(-1)!;
  });

  after(async () => {
    host?.close();
    await stop();
  });

  it('(a) turned down on the re-attach, it goes back to the inbox and comes with the next tool call, once', async () => {
    const asked = await ask('Make the title blue');
    assert.equal(asked.via, 'inbox', JSON.stringify(asked));
    const beforeWoken = woken.length;
    await restart();
    await until(() => woken.length > beforeWoken && handedBack() === 1, 15_000);
    assert.match(daemonLog(), /put back in its inbox/);
    const first = (await host.call('Artifact', { action: 'list' }, caller())) as Record<string, any>;
    assert.equal(texts(first).filter((text) => text.includes('Make the title blue')).length, 1, JSON.stringify(first.messages));
    const second = (await host.call('Artifact', { action: 'list' }, caller())) as Record<string, any>;
    assert.equal(texts(second).some((text) => text.includes('Make the title blue')), false, 'taken once');
  });

  it('(b) after another restart it answers a wait, and a request during the wait is taken by it', async () => {
    await ask('Shorter subtitle, please');
    const beforeBack = handedBack();
    await restart();
    await until(() => handedBack() > beforeBack, 15_000);
    const waited = (await host.call('ArtifactComments', { action: 'wait', timeout_ms: 5000 }, caller())) as Record<string, any>;
    assert.ok(texts(waited).some((text) => text.includes('Shorter subtitle, please')), JSON.stringify(waited));
    assert.equal(waited.timedOut, undefined);
    const waiting = host.call('ArtifactComments', { action: 'wait', timeout_ms: 20_000 }, caller()) as Promise<Record<string, any>>;
    await new Promise((resolve) => setTimeout(resolve, 150));
    const during = await ask('One more thing');
    assert.equal(during.via, 'wait', JSON.stringify(during));
    assert.ok(texts(await waiting).some((text) => text.includes('One more thing')));
  });

  it('(c) put back, it is on disk: a daemon restarted before any call still has it', async () => {
    await ask('Keep this one');
    const beforeBack = handedBack();
    await restart();
    await until(() => handedBack() > beforeBack && woken.some((t) => t.includes('Keep this one')), 15_000);
    await restart();
    const next = (await host.call('Artifact', { action: 'list' }, caller())) as Record<string, any>;
    assert.equal(texts(next).filter((text) => text.includes('Keep this one')).length, 1, JSON.stringify(next.messages));
  });
});
