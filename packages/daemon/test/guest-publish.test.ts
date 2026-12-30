/**
 * A guest of the local network changes a page (`type.touch` with `guestPublish`, asked before the write): what the person
 * had allowed that page is taken back, only a permission for the page itself covers it since, and the questions and the
 * agent's reads say that someone else wrote in it.
 */
import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { GUEST_CONTENT_NOTICE, artifactIdOf, type DaemonState, type GrantAskEvent, type ToolCallResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';
import { GrantStore } from '../src/models/grants.ts';

let daemon: Daemon;
let state: DaemonState;
const caller = { harness: 'dsh', session: 'guest-1', workspace: tempDir('open-artifacts-ws-') };

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('open-artifacts-shell-'), homeDir: tempDir('open-artifacts-no-home-') });
  state = (await readDaemon())!;
});

after(() => daemon.close());

const tool = (args: Record<string, unknown>): Promise<ToolCallResult> => api<ToolCallResult>(state, 'tools.call', { name: 'Artifact', arguments: args, caller });
async function createPage(title: string): Promise<{ id: string; url: string }> {
  const made = await tool({ action: 'publish', type_url: 'open-artifacts://type/page', title, open: 'never', capabilities: { sample: {} }, files: { 'index.html': `<!doctype html><title>${title}</title>` } });
  assert.equal(made.error, undefined, JSON.stringify(made.error));
  return { id: artifactIdOf(String(made.url))!, url: String(made.url) };
}
const typeApi = (path: string, body?: unknown): Promise<Response> =>
  fetch(`${state.url}/api/open-artifacts.type.${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${daemon.typeToken('page')}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const guestPublishes = async (id: string): Promise<void> => assert.equal((await typeApi('touch', { id, author: 'guest:Edda', paths: [], guestPublish: true })).status, 200);
const stateOf = async (id: string): Promise<string> => ((await (await typeApi(`sample.state?id=${id}`)).json()) as { state: string }).state;

test('what was allowed is taken back, what was refused stays refused', () => {
  const grants = new GrantStore(join(tempDir(), 'grants.json'));
  assert.equal(grants.guestEdited('art_a'), false, 'nothing was allowed');
  grants.allow('artifact', { artifactId: 'art_a', typeId: 'page' }, 'key', false);
  grants.setMcp('art_a', 'mail', { at: '2026-01-01T00:00:00.000Z' } as never);
  grants.setMedia('art_a', (m) => {
    m.allow = { image: { source: 'studio', at: '2026-01-01T00:00:00.000Z' } };
    m.sources = { image: 'studio' };
  });
  grants.setDevices('art_a', ['camera'], 'granted');
  grants.setDevices('art_a', ['microphone'], 'denied');
  grants.allow('artifact', { artifactId: 'art_b', typeId: 'page' }, 'key', false);
  assert.equal(grants.guestEdited('art_a'), true);
  assert.deepEqual(grants.read().artifacts?.art_a, { media: { sources: { image: 'studio' } }, devices: { microphone: 'denied' } });
  assert.equal(grants.lookup('art_b', 'page', false).state, 'granted', 'another page keeps its own');
  assert.equal(grants.guestEdited('art_a'), false, 'a second time there is nothing left');
  grants.revoke({ scope: 'artifact', artifactId: 'art_c', deny: true });
  assert.equal(grants.guestEdited('art_c'), false);
  assert.equal(grants.lookup('art_c', 'page', false).state, 'denied');
});

test('a permission for every page does not cover a page a guest changed; one for the page itself does', async () => {
  const [changed, other] = [await createPage('Changed'), await createPage('Other')];
  daemon.models.grants.allow('type', { artifactId: other.id, typeId: 'page' }, 'key', false);
  daemon.models.grants.allow('all', { artifactId: other.id, typeId: 'page' }, 'key', false);
  assert.equal(await stateOf(changed.id), 'granted');
  const updatedAt = daemon.store.require(changed.id).updatedAt;
  await guestPublishes(changed.id);
  assert.equal(await stateOf(changed.id), 'none');
  assert.equal(await stateOf(other.id), 'granted');
  assert.equal(daemon.store.require(changed.id).updatedAt, updatedAt, 'the write itself says when the page changed');
  daemon.models.grants.allow('artifact', { artifactId: changed.id, typeId: 'page' }, 'key', false);
  assert.equal(await stateOf(changed.id), 'granted');
  await guestPublishes(changed.id);
  assert.equal(await stateOf(changed.id), 'none', 'each time a guest changes it');
});

test('a call then asks the person, for this page only, saying that someone changed it', async () => {
  const page = await createPage('Asks');
  daemon.models.grants.allow('all', { artifactId: page.id, typeId: 'page' }, 'key', false);
  await guestPublishes(page.id);
  const call = new AbortController();
  const res = await fetch(`${state.url}/api/open-artifacts.type.sample`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${daemon.typeToken('page')}` },
    body: JSON.stringify({ id: page.id, view: 'v1', input: 'hi', options: {} }),
    signal: call.signal,
  });
  const reader = res.body!.getReader();
  let text = '';
  while (!text.includes('"consent"')) {
    const { value, done } = await reader.read();
    assert.equal(done, false, text);
    text += Buffer.from(value!).toString('utf8');
  }
  const ask = daemon.models.consent.pending().find((a: GrantAskEvent) => a.artifactId === page.id)!;
  assert.deepEqual(ask.scopes, ['artifact']);
  assert.match(String(ask.typeNotice), /on your network has changed it/);
  // The page changes again while the question is open: it was about the page as it was.
  await guestPublishes(page.id);
  assert.equal(daemon.models.consent.pending().some((a: GrantAskEvent) => a.artifactId === page.id), false);
  while (!text.includes('"error"')) {
    const { value, done } = await reader.read();
    assert.equal(done, false, text);
    text += Buffer.from(value!).toString('utf8');
  }
  assert.match(text, /not_granted/);
  call.abort();
});

test("the agent's reads of the page say that someone else wrote in it, and a copy is no different", async () => {
  const page = await createPage('Read');
  assert.equal((await tool({ action: 'read', url: page.url })).third_party_notice, undefined);
  await guestPublishes(page.id);
  assert.equal((await tool({ action: 'read', url: page.url })).third_party_notice, GUEST_CONTENT_NOTICE);
  const copy = await api<{ id: string }>(state, 'artifacts.duplicate', { id: page.id });
  assert.ok(daemon.store.require(copy.id).guestEditedAt);
});
