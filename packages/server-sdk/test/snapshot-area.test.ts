/**
 * `snapshotPage` with `area`: the picture is that part of the page, cut to the window. Needs a Chrome; skipped without.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { findChrome, snapshotPage, snapshotPreview, startSharedChrome, type SharedChrome } from '../src/snapshot.ts';
import { readPng } from './png.ts';

const CHROME = findChrome();
const SKIP = CHROME ? false : 'no Chrome, Chromium or Edge on this computer';

const PAGE = `<!doctype html><body style="margin:0;background:#fff">drawn
<div id="card" style="position:absolute;left:50px;top:40px;width:120px;height:80px;background:rgb(255,0,0)"></div>
<div id="edge" style="position:absolute;left:350px;top:200px;width:200px;height:60px;background:rgb(0,0,255)"></div>
</body>`;

describe('snapshot area', { skip: SKIP }, () => {
  let server: Server;
  let sharedChrome: SharedChrome | null = null;
  let url = '';
  before(async () => {
    if (CHROME) sharedChrome = await startSharedChrome(CHROME);
    server = createServer((request, response) => {
      response.setHeader('content-type', 'text/html');
      if (request.url === '/framed') {
        response.end('<!doctype html><body style="margin:0"><iframe sandbox="allow-scripts" src="/late" style="display:block;width:200px;height:100px;border:0"></iframe>');
        return;
      }
      if (request.url === '/late') {
        response.end(`<!doctype html><body style="margin:0;background:rgb(255,0,0)">drawn<script>
          let looks = 0;
          const moving = setInterval(() => {
            document.body.style.background = ++looks < 10 ? 'rgb(255,' + looks * 10 + ',0)' : 'rgb(0,0,255)';
            if (looks === 10) clearInterval(moving);
          }, 150);
        </script>`);
        return;
      }
      if (request.url === '/thumbnail') {
        response.end(`<!doctype html><script type="module">
          window.thumbnail = document.documentElement.hasAttribute('data-frame-capture')
        </script><iframe srcdoc="<p>embedded</p>"></iframe>`);
        return;
      }
      if (request.url === '/noise') {
        response.end(`<!doctype html><body style="margin:0"><canvas width="2000" height="1200"></canvas><script>
          const ctx = document.querySelector('canvas').getContext('2d');
          const pixels = ctx.createImageData(2000, 1200);
          for (let i = 0; i < pixels.data.length; i++) pixels.data[i] = i % 4 === 3 ? 255 : Math.random() * 255;
          ctx.putImageData(pixels, 0, 0);
        </script>`);
        return;
      }
      response.end(PAGE);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  after(async () => {
    await sharedChrome?.close();
    server.close();
  });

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

  it('draws more pixels for each CSS pixel, a sandboxed frame’s too, and waits until the page stops changing', async () => {
    const image = readPng(await snapshotPage(CHROME!, { url: url + 'framed', width: 200, height: 100, scale: 1.5, ready: 'true', settleMs: 0, stillMs: 8000 }));
    assert.deepEqual([image.width, image.height], [300, 150]);
    for (const [x, y] of [[150, 75], [295, 145]] as const) {
      const [red, , blue] = image.pixel(x, y);
      assert.ok(blue > 200 && red < 40, `the last colour at ${x},${y}, not ${image.pixel(x, y)}`);
    }
  });

  it('sets thumbnail mode before modules start, on the top document only, and reads back the page state', async () => {
    const preview = await snapshotPreview({
      url: url + 'thumbnail', width: 400, height: 300, settleMs: 0,
      read: "Promise.resolve([window.thumbnail, frames[0].document.documentElement.hasAttribute('data-frame-capture')])",
    }, true);
    assert.match(preview.image, /^data:image\/jpeg;base64,\/9j\//);
    assert.deepEqual(preview.read, [true, false]);
  });

  it('refuses a preview over the inline image budget', async () => {
    await assert.rejects(snapshotPreview({ url: url + 'noise', width: 2000, height: 1200, settleMs: 100 }), {
      code: 'too_large', status: 413,
    });
  });
});
