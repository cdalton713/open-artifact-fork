/**
 * A daemon from before 0.23 still running when a newer kit comes (a plugin updated while its old daemon runs): it
 * answers only `/__open-artifact/health` (`openArtifact: 1`) and `/api/open-artifact.<name>`. The kit still finds it
 * (so `ensureDaemon` replaces it, as any older daemon) and still calls it while it runs, with the old header names.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { api, daemonHealth, readDaemon } from '../src/index.ts';

describe('a daemon from before 0.23', () => {
  let dir: string;
  let server: Server;
  const asked: string[] = [];

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'oa-kit-legacy-daemon-'));
    server = createServer((req, res) => {
      asked.push(req.url ?? '');
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (req.url === '/__open-artifact/health') return json(200, { openArtifact: 1, version: '0.22.0' });
      if (req.url === '/api/open-artifact.ping') {
        return json(200, { ok: true, auth: req.headers.authorization, client: req.headers['x-open-artifact-client'] ?? null });
      }
      json(404, { error: { code: 'not_found', message: 'Not found' } });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    writeFileSync(join(dir, 'daemon.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, pid: process.pid, token: 'old-token', version: '0.22.0' }));
  });

  after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is found by its old health path and marker', async () => {
    const state = await readDaemon(dir);
    assert.equal(state?.version, '0.22.0');
    assert.deepEqual(asked.slice(0, 2), ['/__open-artifacts/health', '/__open-artifact/health']);
    assert.equal((await daemonHealth(state!)).version, '0.22.0');
  });

  it('is called at the old Library API path with the old header names, once it is known to be older', async () => {
    asked.length = 0;
    const state = (await readDaemon(dir))!;
    const answer = await api<{ ok: boolean; auth: string; client: string | null }>(state, 'ping', undefined, { headers: { 'X-Open-Artifacts-Client': 'cli' } });
    assert.deepEqual(answer, { ok: true, auth: 'Bearer old-token', client: 'cli' });
    assert.deepEqual(asked, ['/__open-artifact/health', '/api/open-artifact.ping'], 'known older: straight to the old paths');
  });
});
