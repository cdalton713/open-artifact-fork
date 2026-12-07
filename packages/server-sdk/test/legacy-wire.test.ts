/**
 * What a type server built on this SDK still answers to from a daemon from before the rename (`/__open-artifact/*`,
 * the `openArtifact` marker, `open-artifact.*` reserved actions, `OPEN_ARTIFACT_*` variables), and how it reaches
 * such a daemon (`/api/open-artifact.type.*` after a 404).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex } from 'node:stream';
import { after, before, describe, it } from 'node:test';
import { LEGACY_MARKER_KEY, LEGACY_SHELL_PARAMS } from '@openartifactsai/protocol/legacy-wire';
import { TypeApi, TypeServer, acceptWebSocket, typeServerEnv } from '../src/index.ts';

const SECRET = 'legacy-secret';

describe('TypeServer, asked by a daemon from before the rename', () => {
  let dir: string;
  let server: TypeServer;
  const reserved: string[] = [];

  const ask = (path: string, body?: unknown): Promise<Response> =>
    fetch(new URL(path, `${server.origin}/`), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${SECRET}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-legacy-wire-'));
    server = new TypeServer({
      mountSite: () => ({ page: '/legacy/', handle: (_req, res) => res.end('site'), close() {} }),
      type: 'fake',
      version: '1.0.0',
      port: 0,
      secret: SECRET,
      idleMs: 0,
      daemon: new TypeApi({ url: null, token: null }),
      log: () => undefined,
      actions: {
        ping: { title: 'Ping', run: () => ({ pong: true }) },
        'open-artifacts.db.read': { hidden: true, run: (artifact) => (reserved.push(artifact.id), { read: artifact.id }) },
      },
    });
    await server.listen();
  });

  after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('prints a ready line with both markers', () => {
    const ready = server.readyLine() as unknown as Record<string, unknown>;
    assert.equal(ready.openArtifacts, 'ready');
    assert.equal(ready[LEGACY_MARKER_KEY], 'ready');
  });

  it('answers health at /__open-artifact/health with both markers', async () => {
    const older = await ask('/__open-artifact/health');
    assert.equal(older.status, 200);
    const body = (await older.json()) as Record<string, unknown>;
    assert.equal(body.openArtifacts, 1);
    assert.equal(body.openArtifact, 1);
    assert.deepEqual(body, await (await ask('/__open-artifacts/health')).json());
    assert.equal((await fetch(new URL('/__open-artifact/health', `${server.origin}/`))).status, 401, 'still needs the secret');
  });

  it('opens, lists and runs actions at the older paths, reserved actions by their older names', async () => {
    const root = join(dir, 'artifact');
    await mkdir(root);
    const opened = await ask('/__open-artifact/open', { id: 'art_0123456789ab', root });
    assert.equal(opened.status, 200, await opened.clone().text());
    const list = (await (await ask('/__open-artifact/actions?id=art_0123456789ab')).json()) as { actions: { name: string }[] };
    assert.deepEqual(list.actions.map((a) => a.name), ['ping']);
    assert.deepEqual(await (await ask('/__open-artifact/actions/ping', { id: 'art_0123456789ab' })).json(), { pong: true });
    const read = await ask('/__open-artifact/actions/open-artifact.db.read', { id: 'art_0123456789ab' });
    assert.deepEqual(await read.json(), { read: 'art_0123456789ab' });
    assert.deepEqual(reserved, ['art_0123456789ab']);
    assert.deepEqual(await (await ask('/__open-artifact/close', { id: 'art_0123456789ab' })).json(), { closed: true });
  });
});

describe('TypeApi', () => {
  let daemon: Server;
  let url: string;
  const seen: string[] = [];

  before(async () => {
    // A daemon from before the rename: it answers `/api/open-artifact.type.*` only.
    daemon = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url?.startsWith('/api/open-artifact.type.artifact')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: new URL(req.url, 'http://x').searchParams.get('id'), auth: req.headers.authorization }));
        return;
      }
      if (req.url === '/api/open-artifact.type.quiet' && req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => res.end(JSON.stringify({ got: JSON.parse(body) })));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 'not_found', message: 'not here' }));
    });
    await new Promise<void>((resolve) => daemon.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`;
  });

  after(() => daemon.close());

  it('falls back to /api/open-artifact.type.* when the daemon answers 404, then asks there first', async () => {
    const api = new TypeApi({ url, token: 'tok' });
    assert.deepEqual(await api.artifact('art_1'), { id: 'art_1', auth: 'Bearer tok' });
    assert.deepEqual(seen, ['GET /api/open-artifacts.type.artifact?id=art_1', 'GET /api/open-artifact.type.artifact?id=art_1']);
    seen.length = 0;
    assert.deepEqual(await api.quiet('art_2'), { got: { id: 'art_2' } }, 'a POST body is sent again');
    assert.deepEqual(seen, ['POST /api/open-artifact.type.quiet'], 'the daemon is known to be older now');
  });
});

describe('typeServerEnv', () => {
  it('reads the OPEN_ARTIFACT_* names an older daemon sets, the new ones first', () => {
    const env = typeServerEnv({ OPEN_ARTIFACT_TYPE: 'old', OPEN_ARTIFACT_PORT: '7', OPEN_ARTIFACTS_PORT: '8', OPEN_ARTIFACT_SECRET: 's' });
    assert.deepEqual(env, { OPEN_ARTIFACTS_TYPE: 'old', OPEN_ARTIFACTS_PORT: '8', OPEN_ARTIFACTS_SECRET: 's' });
  });
});

describe('acceptWebSocket with a list of subprotocols', () => {
  const handshake = (protocols: string) => {
    const sent: Buffer[] = [];
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, callback) {
        sent.push(Buffer.from(chunk));
        callback();
      },
    });
    const req = { headers: { upgrade: 'websocket', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-protocol': protocols } } as unknown as IncomingMessage;
    acceptWebSocket(req, socket, Buffer.alloc(0), ['new-proto', 'old-proto']);
    return /Sec-WebSocket-Protocol: (.*)\r\n/.exec(Buffer.concat(sent).toString('utf8'))?.[1] ?? null;
  };

  it("answers the first of the list the client asked for: the new name, else the older one", () => {
    assert.equal(handshake('old-proto'), 'old-proto');
    assert.equal(handshake('old-proto, new-proto'), 'new-proto');
    assert.equal(handshake('other'), null);
  });
});

describe('frame/client/shell.ts', () => {
  it("spells the protocol's older names (it runs from source, so it cannot import them)", () => {
    const source = readFileSync(join(import.meta.dirname, '..', 'src', 'frame', 'client', 'shell.ts'), 'utf8');
    assert.match(source, new RegExp(`const LEGACY_SHELL_PARAM = '${LEGACY_SHELL_PARAMS.shell}';`));
    assert.match(source, new RegExp(`const LEGACY_ENVELOPE_KEY = '${LEGACY_MARKER_KEY}';`));
  });
});
