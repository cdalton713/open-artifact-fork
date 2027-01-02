/** `type.artifact.picture`: what a live card shows of an artifact, for a built-in editor; and the pages it is taken in. */

import { tempDir } from './helpers.ts';
import { ARTIFACT_PICTURE_MAX_PIXELS, OpenArtifactsError, type DaemonState } from '@openartifactsai/protocol';
import { TypeApi } from '@openartifactsai/server-sdk';
import type { SnapshotRequest } from '@openartifactsai/server-sdk/snapshot';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { CardPictures, cardAddress, pictureSize } from '../src/card-pictures.ts';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const SIZE = { width: 960, height: 540, scale: 1.5 };
const waiting = (): AbortSignal => new AbortController().signal;

describe('the picture of a card', () => {
  test('is of the artifact to read, at the place its link names, or at its inline view', () => {
    const deck = { id: 'art_deck000001', type: 'slides' };
    const link = 'open-artifacts://artifact/art_deck000001';
    const card = '/a/art_deck000001?toolbar=0&ask=0&open_artifacts_card=read';
    assert.equal(cardAddress(deck, link), `${card}#view-inline`);
    assert.equal(cardAddress(deck, `${link}#slide-~intro`), `${card}#slide-~intro`);
    assert.equal(cardAddress(deck, `${link}#"><script>`), `${card}#view-inline`);
    assert.equal(cardAddress({ id: 'art_notes00001', type: 'docs' }, 'open-artifacts://artifact/art_notes00001'), '/a/art_notes00001?toolbar=0&ask=0&open_artifacts_card=read');
  });

  test('has a size a browser can draw', () => {
    assert.deepEqual(pictureSize({ width: 960.4, height: 540 }), { width: 960, height: 540, scale: 1 });
    assert.equal(pictureSize({ width: 1920, height: 1080, scale: 3 }).scale, 3);
    const large = pictureSize({ width: 4096, height: 4096, scale: 3 });
    assert.ok(large.width * large.height * large.scale ** 2 <= ARTIFACT_PICTURE_MAX_PIXELS + 1);
    for (const wrong of [{}, { width: 0, height: 10 }, { width: 10, height: 5000 }, { width: 10, height: 10, scale: 4 }]) {
      assert.throws(() => pictureSize(wrong), (error: unknown) => error instanceof OpenArtifactsError && error.code === 'invalid_argument');
    }
  });

  test('is taken of a page with only the card on it, which is gone afterwards', async () => {
    const pictures: CardPictures = new CardPictures(() => origin);
    const server = createServer((req, res) => {
      if (!pictures.handle(req, res, new URL(req.url!, origin).pathname)) res.writeHead(418).end();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      let url = '';
      const png = await pictures.take('/a/art_deck000001?toolbar=0&ask=0#view-inline', SIZE, async (page: SnapshotRequest) => {
        url = page.url;
        assert.deepEqual([page.width, page.height, page.scale], [960, 540, 1.5]);
        const response = await fetch(url);
        assert.equal(response.status, 200);
        assert.match(await response.text(), /<iframe src="\/a\/art_deck000001\?toolbar=0&amp;ask=0#view-inline"><\/iframe>$/);
        return { png: Buffer.from('png'), read: true };
      }, waiting());
      assert.equal(png.toString(), 'png');
      assert.equal((await fetch(url)).status, 404);
      assert.equal((await fetch(`${origin}/a/art_deck000001`)).status, 418);
    } finally {
      server.close();
    }
  });

  test('is refused when the artifact is not on screen by then', async () => {
    const pictures = new CardPictures(() => 'http://127.0.0.1');
    await assert.rejects(pictures.take('/a/x', SIZE, async () => ({ png: Buffer.from('spinner'), read: false }), waiting()), { code: 'unavailable' });
  });

  test('waits for a browser to be free, and is not taken once nobody waits for it', async () => {
    const pictures = new CardPictures(() => 'http://127.0.0.1');
    const shutters: Array<() => void> = [];
    const camera = (): Promise<{ png: Buffer; read: unknown }> => new Promise((done) => shutters.push(() => done({ png: Buffer.from('png'), read: true })));
    const left = new AbortController();
    const first = [1, 2, 3].map(() => pictures.take('/a/x', SIZE, camera, waiting()));
    const abandoned = assert.rejects(pictures.take('/a/x', SIZE, camera, left.signal), { code: 'timeout' });
    const last = pictures.take('/a/x', SIZE, camera, waiting());
    assert.equal(shutters.length, 3);
    left.abort();
    shutters[0]!();
    await abandoned;
    await first[0];
    while (shutters.length < 4) await new Promise((next) => setImmediate(next));
    for (const shut of shutters) shut();
    await Promise.all([...first, last]);
    assert.equal(shutters.length, 4);
  });
});

describe('type.artifact.picture', () => {
  let daemon: Daemon;
  let state: DaemonState;
  const workspace = tempDir('oa-card-pictures-ws-');
  const chrome = process.env.OPEN_ARTIFACTS_CHROME;

  before(async () => {
    process.env.OPEN_ARTIFACTS_CHROME = join(workspace, 'no-such-browser');
    daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('oa-shell-'), homeDir: tempDir('oa-home-') });
    state = (await readDaemon())!;
  });

  after(async () => {
    if (chrome === undefined) delete process.env.OPEN_ARTIFACTS_CHROME;
    else process.env.OPEN_ARTIFACTS_CHROME = chrome;
    await daemon.close();
  });

  const make = (type: string, title: string): string => daemon.store.create({ root: join(workspace, title), type, owner: null, title }).id;
  const refusal = async (type: string, id: string, link: string, size: object = { width: 960, height: 540 }): Promise<[number, string]> => {
    const response = await fetch(`${state.url}/api/open-artifacts.type.artifact.picture`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${daemon.typeToken(type)}` },
      body: JSON.stringify({ id, link, ...size }),
    });
    return [response.status, ((await response.json()) as { code: string }).code];
  };

  test('refuses a free page, a link to nothing here or to the deck itself, and a size out of range', async () => {
    const deck = make('slides', 'deck');
    const board = `open-artifacts://artifact/${make('whiteboard', 'board')}`;
    assert.deepEqual(await refusal('page', make('page', 'page'), board), [403, 'not_granted']);
    assert.deepEqual(await refusal('slides', deck, 'open-artifacts://artifact/art_elsewhere1'), [404, 'not_found']);
    assert.deepEqual(await refusal('slides', deck, `open-artifacts://artifact/${deck}`), [404, 'not_found']);
    assert.deepEqual(await refusal('slides', deck, board, { width: 9000, height: 540 }), [400, 'invalid_argument']);
  });

  test('says so when there is no browser to take it with, through a type server’s client too', async () => {
    const link = `open-artifacts://artifact/${make('whiteboard', 'other-board')}`;
    const deck = make('slides', 'other-deck');
    assert.equal((await refusal('slides', deck, link))[1], 'unsupported');
    const client = new TypeApi({ url: state.url, token: daemon.typeToken('slides') });
    await assert.rejects(client.artifactPicture({ id: deck, link, width: 960, height: 540 }, waiting()), { code: 'unsupported', message: /Chrome/ });
    await assert.rejects(client.artifactPicture({ id: deck, link, width: 960, height: 540 }, AbortSignal.abort()), { code: 'timeout', status: 504 });
  });
});
