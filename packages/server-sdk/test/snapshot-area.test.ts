/**
 * `snapshotPage` with `area`: the picture is that part of the page, cut to the window. Needs a Chrome; skipped without.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { findChrome, snapshotPage } from '../src/snapshot.ts';
import { readPng } from './png.ts';

const CHROME = findChrome();
const SKIP = CHROME ? false : 'no Chrome, Chromium or Edge on this computer';

const PAGE = `<!doctype html><body style="margin:0;background:#fff">drawn
<div id="card" style="position:absolute;left:50px;top:40px;width:120px;height:80px;background:rgb(255,0,0)"></div>
<div id="edge" style="position:absolute;left:350px;top:200px;width:200px;height:60px;background:rgb(0,0,255)"></div>
</body>`;

describe('snapshot area', { skip: SKIP }, () => {
  let server: Server;
  let url = '';
  before(async () => {
    server = createServer((_request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end(PAGE);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  after(() => server.close());

  const box = (id: string): string => `(() => { const r = document.getElementById('${id}')?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; })()`;

  it('takes only the area the page names', async () => {
    const image = readPng(await snapshotPage(CHROME!, { url, width: 400, height: 300, settleMs: 100, area: box('card') }));
    assert.deepEqual([image.width, image.height], [120, 80]);
    const [red, green, blue] = image.pixel(60, 40);
    assert.ok(red > 200 && green < 40 && blue < 40, `the card's red, not ${image.pixel(60, 40)}`);
  });

  it('cuts an area that runs past the window to the window', async () => {
    const image = readPng(await snapshotPage(CHROME!, { url, width: 400, height: 300, settleMs: 100, area: box('edge') }));
    assert.deepEqual([image.width, image.height], [50, 60]);
  });
});
