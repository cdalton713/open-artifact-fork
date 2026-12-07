/**
 * The suggestions a tab had at a past rev. The agent asks for a rev and reads the newest kept version at or before it,
 * named by its own rev; the page asks for the very version it shows and is told when the tab keeps none at that rev.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { DocSessionResponse } from '@openartifactsai/runtime/doc-api';
import { createTypeServer, type TypeServer } from '../src/index.ts';

type Json = Record<string, unknown>;

describe('docs: suggestions at a past rev', () => {
  let dir: string;
  let root: string;
  let server: TypeServer;
  let page: string;
  let id: string;
  let tab: string;
  let content: string;
  const secret = 'test-secret';

  const post = async <T>(route: string, body: unknown): Promise<T> => {
    const response = await fetch(new URL(route, page), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(response.ok, true, `${route}: ${response.status} ${await response.clone().text()}`);
    return (await response.json()) as T;
  };
  const action = async (name: string, args: Json): Promise<Json> => {
    const response = await fetch(new URL(`/__open-artifacts/actions/${name}`, page), {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id, root, args }),
    });
    return (await response.json()) as Json;
  };
  const write = (words: string, suggest = false) =>
    action('update', { call: { ref: { object: 'node', id: tab }, payload: { ...(suggest ? { suggest: true } : {}), ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'markdown', from: { kind: 'inline', content: words } } }] } } });
  const agentRead = (atRev: unknown) => action('read', { call: { ref: { object: 'node', id: tab }, payload: { kind: 'suggestions', atRev } } });
  const pageRead = (atRev: number) => post<Json>('_api/doc/call', { client: 'reader', sess: 'read', member: { verb: 'read', ref: { object: 'node', id: content }, payload: { kind: 'suggestions', atRev } } });

  let revs: number[] = [];

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-docs-suggestions-'));
    root = join(dir, 'Notes');
    server = createTypeServer({ assetsDir: join(dir, 'assets'), secret, idleMs: 0, downloadsDir: join(dir, 'downloads') });
    await server.listen();
    const opened = await server.open({ root, type: 'docs', title: 'Notes' });
    page = opened.url;
    id = opened.id;
    const file = (await post<DocSessionResponse>('_api/doc/session', { client: 'reader' })).project.files[0]!;
    tab = file.id;
    content = file.content.id;
    for (const [words, suggest] of [['Plain words.', false], ['A suggested line.', true], ['Then more words.', false]] as const) assert.equal((await write(words, suggest)).ok, true);
    revs = (await post<{ versions: Array<{ rev: number }> }>('_api/doc/history', { tab })).versions.map(version => version.rev);
  });

  after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it('gives the agent the suggestions of the version at or before the rev, and says which', async () => {
    const [newest, suggested, plain] = revs as [number, number, number];
    const before = await agentRead(plain);
    assert.equal(before.ok, true, JSON.stringify(before));
    assert.equal(before.rev, plain);
    assert.deepEqual(before.suggestions, []);
    const then = await agentRead(suggested);
    assert.equal(then.rev, suggested);
    assert.equal((then.suggestions as Json[]).length, 1);
    // Past the newest version is the tab as it is now.
    const now = await agentRead(newest + 5);
    assert.equal(now.rev, newest);
    assert.equal((now.suggestions as Json[]).length, 1);
  });

  it('refuses an atRev that is not a rev', async () => {
    for (const atRev of [0, -1, 1.5, 'two']) {
      const answer = await agentRead(atRev);
      assert.notEqual(answer.ok, true, JSON.stringify(answer));
      assert.match(JSON.stringify(answer), /atRev must be a positive integer/);
    }
  });

  it('gives the page the very version it asks for, or says the tab keeps none there', async () => {
    const [newest, suggested] = revs as [number, number, number];
    const shown = await pageRead(suggested);
    assert.equal(shown.verdict, 'allow', JSON.stringify(shown));
    assert.equal(shown.rev, suggested);
    assert.equal((shown.suggestions as Json[]).length, 1);
    for (const missing of [1, newest + 5]) {
      const answer = await pageRead(missing);
      assert.equal(answer.verdict, 'deny', JSON.stringify(answer));
      assert.equal(answer.reason, 'absent');
      assert.equal(answer.detail, `This tab keeps no version at rev ${missing}.`);
    }
  });

  it('keeps the suggestions in the version the page opens', async () => {
    const [, suggested, plain] = revs as [number, number, number];
    const text = async (rev: number) => JSON.stringify((await post<Json>('_api/doc/version', { tab, rev })).doc);
    assert.match(await text(suggested), /A suggested line\./);
    assert.match(await text(suggested), /sg_[0-9a-f]+/);
    assert.doesNotMatch(await text(plain), /sg_[0-9a-f]+/);
  });
});
