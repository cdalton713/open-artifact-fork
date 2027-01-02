import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { test } from 'node:test';
import { closeHttpServer } from './lib/env.ts';

test('HTTP fixture teardown releases a connection with an unfinished request', { timeout: 5000 }, async (t) => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const client = connect(address.port, '127.0.0.1');
  t.after(() => {
    client.destroy();
    if (server.listening) server.close();
  });
  const request = once(server, 'request');
  client.write('POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100\r\n\r\npartial');
  await request;
  // Closing with bytes still in flight can reset the peer. Either way the socket must close.
  const closed = new Promise<void>((resolve, reject) => {
    client.once('close', () => resolve());
    client.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ECONNRESET') reject(error);
    });
  });
  client.write('still sending');
  await Promise.all([closeHttpServer(server), closed]);
  assert.equal(server.listening, false);
});
