/**
 * A page that heard no answer to a comment asks again with the same key: the comment is saved once, the pages are told
 * once, and the page gets the thread as it is by then.
 */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { CommentThread } from '@openartifactsai/runtime/capabilities';
import { DbHost, type DbGuest, toHttpError } from '../src/db-host.ts';
import { HttpError } from '../src/http.ts';
import { POSTED_MAX, PostedComments } from '../src/posted-comments.ts';

describe('a comment asked for again', () => {
  let dir = '';
  let server: Server;
  let base = '';
  let told = 0;
  let as: DbGuest | undefined;
  const posted = new PostedComments();
  const open = () => new DbHost({ root: dir, documents: false, viewerName: 'Ana', posted, emit: () => void told++ });
  let host: DbHost;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'oa-once-'));
    host = open();
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      host
        .handle(url.pathname.slice(1), req, res, url, as)
        .then(handled => {
          if (!handled) res.writeHead(404).end();
        })
        .catch((error: unknown) => {
          const http = toHttpError(error);
          res.writeHead(http instanceof HttpError ? http.status : 500).end();
        });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/_api/comments/`;
  });
  after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    told = 0;
    as = undefined;
  });

  const ask = (route: string, body: unknown) => fetch(new URL(route, base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const post = async (route: string, body: unknown): Promise<CommentThread> => {
    const response = await ask(route, body);
    assert.equal(response.status, 200, await response.clone().text());
    return ((await response.json()) as { thread: CommentThread }).thread;
  };
  const count = () => host.comments.threads({ all: true }).length;
  const input = (text: string, key?: string) => ({ input: { anchor: '{}', label: 'Intro', text, ...(key ? { key } : {}) } });

  it('is saved once, a new thread and a reply', async () => {
    const before = count();
    const first = await post('create', input('Is nine right?', 'k1'));
    assert.equal(told, 1);
    assert.equal((await post('create', input('Is nine right?', 'k1'))).id, first.id);
    assert.equal(count(), before + 1);

    const reply = { threadId: first.id, text: 'Ten, I think', key: 'k2' };
    await post('reply', reply);
    await post('reply', { threadId: first.id, text: 'Someone wrote meanwhile' });
    assert.equal(told, 3);
    const again = await post('reply', reply);
    assert.deepEqual(again.messages.map(message => message.text), ['Is nine right?', 'Ten, I think', 'Someone wrote meanwhile']);
    assert.equal(told, 3, 'the pages are not told again');
  });

  it('is saved once when both arrive together', async () => {
    const before = count();
    const [one, two] = await Promise.all([post('create', input('Twice at once', 'k3')), post('create', input('Twice at once', 'k3'))]);
    assert.equal(one.id, two.id);
    assert.equal(count(), before + 1);
  });

  it('is still known once the artifact was closed and opened again', async () => {
    const first = await post('create', input('Before it closed', 'k4'));
    host = open();
    assert.equal((await post('create', input('Before it closed', 'k4'))).id, first.id);
  });

  it('is saved each time without a key, by someone else, and after the first was refused', async () => {
    const before = count();
    await post('create', input('No key'));
    await post('create', input('No key'));
    assert.equal(count(), before + 2);

    await post('create', input('Mine', 'k5'));
    as = { name: 'Bo', client: 'c2', id: 'guest-2', role: 'commenter' };
    assert.equal((await post('create', input('His', 'k5'))).messages[0]?.text, 'His');
    as = undefined;

    assert.equal((await ask('create', input('', 'k6'))).status, 400);
    assert.equal((await post('create', input('Now with words', 'k6'))).messages[0]?.text, 'Now with words');
  });

  it('is not found once it was deleted', async () => {
    const { id } = await post('create', input('Never mind', 'k7'));
    assert.equal((await ask('remove', { threadId: id })).status, 200);
    assert.equal((await ask('create', input('Never mind', 'k7'))).status, 404);
  });

  it('leaves no trace of the key in the comments the agent reads', async () => {
    await post('create', input('Look here', 'a-key-of-the-page'));
    assert.doesNotMatch(await readFile(join(dir, 'comments.json'), 'utf8'), /a-key-of-the-page|"key"/);
  });

  it('forgets the oldest keys', async () => {
    const kept = new PostedComments();
    let saved = 0;
    const once = (key: string) => kept.once('me', key, async () => `t${++saved}`);
    for (let n = 0; n <= POSTED_MAX; n++) await once(`k${n}`);
    assert.equal(await once(`k${POSTED_MAX}`), `t${POSTED_MAX + 1}`);
    assert.equal(await once('k0'), `t${POSTED_MAX + 2}`);
  });
});
