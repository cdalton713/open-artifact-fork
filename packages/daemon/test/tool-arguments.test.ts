/**
 * A call however the agent wrote it: arguments beside `action` or in `args` (the lean tools declare the everyday ones
 * alone), `help`, and refusals that say what the action takes.
 */
import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { DaemonState, ToolCallResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

let daemon: Daemon;
let state: DaemonState;
const workspace = tempDir('open-artifacts-arguments-');

before(async () => {
  daemon = await startDaemon({ port: 0, quiet: true });
  state = (await readDaemon())!;
});
after(() => daemon.close());

const as = (harness: string) => (name: string, args: Record<string, unknown>): Promise<ToolCallResult> =>
  api<ToolCallResult>(state, 'tools.call', { name, arguments: args, caller: { harness, session: 's1', workspace } });
const lean = as('copilot');
const other = as('some-other-app');

async function made(title: string): Promise<string> {
  const page = await lean('Artifact', { action: 'publish', type: 'page', title, args: { open: 'never' }, capabilities: '{"db": true}' });
  assert.equal(page.error, undefined, JSON.stringify(page.error));
  return String(page.url);
}

test('help says what an action takes, and touches nothing', async () => {
  const move = await lean('Artifact', { action: 'help', name: 'move' });
  assert.match(String(move.help), /move takes url, library_folder, from\./);
  assert.match(String((await lean('Artifact', { action: 'help', args: { name: 'share' } })).help), /share takes url/);
  assert.match(String((await lean('Artifact', { action: 'help' })).help), /what one takes: quickstart, list/);
  assert.match(String((await lean('ArtifactData', { action: 'help' })).help), /- str_replace takes url/);
  assert.match(String((await lean('ArtifactComments', { action: 'help', name: 'reply' })).help), /asked_in/);
  // A type or a template taken for an action: how to make one with it.
  assert.match(JSON.stringify(await lean('Artifact', { action: 'help', name: 'weekly-report' })), /no action weekly-report.*action: ..quickstart.., type: ..weekly-report../);
  // Without sharing in this network, its arguments are not named; and every app may ask.
  assert.doesNotMatch(String((await other('Artifact', { action: 'help', name: 'share' })).help), /\blan\b/);
});

test('arguments in args do what they do beside action', async () => {
  const url = await made('Nested');
  const listed = await lean('Artifact', { action: 'list', args: { query: 'Nested', limit: '1' } });
  assert.equal((listed.artifacts as unknown[]).length, 1);
  const set = await lean('ArtifactData', { action: 'set', url, path: 'notes/a', data: '{"text": "one"}' });
  assert.equal(set.error, undefined, JSON.stringify(set.error));
  const read = await lean('ArtifactData', { action: 'get', url, args: { collection: 'notes', doc_id: 'a' } });
  assert.match(JSON.stringify(read), /"one"/);
  const folder = await api<{ folder: { id: string } }>(state, 'folders.create', { name: 'Work' }).catch(() => null);
  if (folder?.folder) {
    const moved = await lean('Artifact', { action: 'move', url, args: { library_folder: folder.folder.id } });
    assert.equal(moved.error, undefined, JSON.stringify(moved.error));
  }
});

test('refused, with what the action takes: a second action in args, an argument it does not have, one that is missing', async () => {
  const url = await made('Kept');
  const smuggled = await lean('Artifact', { action: 'read', url, args: { action: 'delete' } });
  assert.equal(smuggled.error?.code, 'invalid_argument');
  assert.equal((await other('Artifact', { action: 'read', url })).error, undefined, 'still there');
  const odd = await lean('Artifact', { action: 'move', url, args: { to: 'Work' } });
  assert.match(odd.error!.message, /move takes no to\./);
  assert.match(odd.error!.fix!, /library_folder/);
  assert.match((await lean('Artifact', { action: 'list', colour: 'red' })).error!.message, /list takes no colour/);
  assert.equal((await other('Artifact', { action: 'list', toolAction: 'Listing' })).error, undefined, 'what an app adds of its own');
  for (const [name, action] of [['Artifact', 'move'], ['ArtifactData', 'str_replace'], ['ArtifactComments', 'reply']] as const) {
    const missing = await lean(name, { action, url });
    assert.equal(missing.error?.code, 'invalid_argument', `${name} ${action}`);
    assert.ok(missing.error!.fix, `${name} ${action}: what it takes`);
  }
});

test('a call without the url says how to find it', async () => {
  for (const [name, action] of [['ArtifactComments', 'read'], ['Artifact', 'history'], ['ArtifactData', 'list']] as const) {
    const answer = await other(name, { action });
    assert.equal(answer.error?.code, 'not_found', `${name} ${action}`);
    assert.match(answer.error!.message, /url/);
    assert.doesNotMatch(answer.error!.message, /undefined/);
    assert.match(answer.error!.fix ?? '', /action: "list"/, `${name} ${action}`);
  }
});

test('if_match written as the text "null" is a document or a file that is not there yet', async () => {
  const url = await made('Null');
  const first = await other('ArtifactData', { action: 'set', url, path: 'notes/a', data: { text: 'one' }, if_match: 'null' });
  assert.equal(first.error, undefined, JSON.stringify(first.error));
  // Of one that is there, it is refused as null is.
  assert.equal((await other('ArtifactData', { action: 'set', url, path: 'notes/a', data: { text: 'two' }, if_match: 'null' })).error?.code, (await other('ArtifactData', { action: 'set', url, path: 'notes/a', data: { text: 'two' }, if_match: null })).error?.code);
  const written = await other('Artifact', { action: 'publish', url, files: { 'new.txt': 'x' }, if_match: { 'new.txt': 'null' } });
  assert.equal(written.error, undefined, JSON.stringify(written.error));
});
