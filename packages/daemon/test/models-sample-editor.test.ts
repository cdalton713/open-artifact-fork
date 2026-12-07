/**
 * A built-in editor's `sample` calls through the daemon (`runtime: 'editor'`, relayed by the type server's
 * `_api/sample*`), against a fake model endpoint: the same consent question a page's call gets, then the answer,
 * the usage line, and `sample.state` (what the editor reads to know whether a call would ask), none before and granted
 * after.
 */

import { tempDir, until } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { DaemonState, GrantAskEvent, SampleLibraryEvent, SampleStreamEvent, SampleUsedEvent } from '@openartifactsai/protocol';
import { startFakeModel, type FakeModelServer } from '@openartifactsai/model-gateway/testing';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { modelsFile, writeModels } from '../src/models/config.ts';

let daemon: Daemon;
let state: DaemonState;
let fake: FakeModelServer;
const workspace = tempDir('open-artifacts-editor-sample-ws-');
const owner = { harness: 'away-app', session: 'chat-editor-sample', workspace };
const events: SampleLibraryEvent[] = [];
const stop = new AbortController();

before(async () => {
  fake = await startFakeModel();
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
  writeModels({ default: 'oa', providers: { oa: { kind: 'openai', baseUrl: fake.baseUrls.openai, apiKey: 'sk-test-editor', models: { default: 'fake-default', quick: 'fake-quick' } } } }, modelsFile());
  const response = await fetch(`${state.url}/api/open-artifacts.events`, { headers: { authorization: `Bearer ${state.token}` }, signal: stop.signal });
  void (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const data = buffer.slice(0, end).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
          buffer = buffer.slice(end + 2);
          if (data) events.push(JSON.parse(data));
        }
      }
    } catch {
      /* stopped */
    }
  })();
});

after(async () => {
  stop.abort();
  await daemon.close();
  await fake.close();
});

const headers = (): Record<string, string> => ({ 'content-type': 'application/json', authorization: `Bearer ${daemon.typeToken('sheets')}` });

async function sampleState(id: string): Promise<string> {
  const response = await fetch(`${state.url}/api/open-artifacts.type.sample.state?id=${id}`, { headers: headers() });
  assert.equal(response.status, 200);
  return ((await response.json()) as { state: string }).state;
}

async function editorCall(id: string, input: string): Promise<SampleStreamEvent[]> {
  const response = await fetch(`${state.url}/api/open-artifacts.type.sample`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ id, view: 'editor-view', runtime: 'editor', images: false, input, modelTier: 'quick', options: { cache: false } }),
  });
  assert.equal(response.status, 200);
  return (await response.text())
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as SampleStreamEvent);
}

test('an editor’s call: asked like a page’s, answered, counted; sample.state none, then granted', async () => {
  const id = daemon.store.create({ root: join(workspace, 'Book'), type: 'sheets', owner, title: 'Budget' }).id;
  assert.equal(await sampleState(id), 'none');
  fake.script({ text: ['0.0', '%'] });
  const call = editorCall(id, 'A number format for percentages');
  const asked = await until(() => events.find((e): e is GrantAskEvent => e.type === 'grant/ask' && e.artifactId === id));
  assert.equal(asked.title, 'Budget');
  const answer = await fetch(`${state.url}/api/open-artifacts.grants.answer`, {
    method: 'POST',
    headers: { authorization: `Bearer ${state.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ask: asked.ask, allow: true, provider: 'oa' }),
  });
  assert.equal(answer.status, 200);
  const lines = await call;
  const done = lines.at(-1) as { t: string; text?: string };
  assert.equal(done.t, 'done', JSON.stringify(lines));
  assert.equal(done.text, '0.0%');
  const used = await until(() => events.find((e): e is SampleUsedEvent => e.type === 'sample/used' && e.artifactId === id && e.phase === 'end'));
  assert.equal(used.provider, 'oa');
  assert.equal(await sampleState(id), 'granted');
  // Granted: the next call asks nobody.
  fake.script({ text: ['#,##0'] });
  assert.equal((await editorCall(id, 'Thousands')).at(-1)!.t, 'done');
  assert.equal(events.filter((e) => e.type === 'grant/ask' && (e as GrantAskEvent).artifactId === id).length, 1);
});

test('sample.state of an unknown artifact is not found', async () => {
  const response = await fetch(`${state.url}/api/open-artifacts.type.sample.state?id=art_nope`, { headers: headers() });
  assert.equal(response.status, 404);
});
