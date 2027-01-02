/**
 * An artifact's files at the server's own address: whoever put them there (someone with a link to edit, the agent, an
 * import), opened by themselves they run nothing as this server's page, and the page still loads them.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createTypeServer, type TypeServer } from '../src/index.ts';

const SCRIPT = '<!doctype html><script>fetch("/")</script>';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><script>fetch("/")</script></svg>';
const TYPES = ['slides', 'design', 'design-system', 'whiteboard', 'sheets', 'data', 'motion'] as const;

describe('files added to an artifact', () => {
  const dir = mkdtempSync(join(tmpdir(), 'open-artifacts-uploads-'));
  const secret = 'uploads-secret';
  let server: TypeServer;

  before(async () => {
    const assets = join(dir, 'assets');
    for (const type of TYPES) {
      mkdirSync(join(assets, 'editors', type), { recursive: true });
      writeFileSync(join(assets, 'editors', type, 'index.html'), `<!doctype html><title>${type}</title>`);
    }
    writeFileSync(join(assets, 'support.js'), '');
    server = createTypeServer({ assetsDir: assets, secret, idleMs: 0, viewerName: 'Ada', downloadsDir: join(dir, 'downloads'), lanAddresses: () => [], isLocal: (req) => req.headers['x-test-guest'] === undefined });
    await server.listen();
  });
  after(async () => {
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Opens an artifact of `type` and shares it: its page, and the headers of a guest who may edit it. */
  async function shared(type: (typeof TYPES)[number]): Promise<{ page: string; root: string; guest: Record<string, string> }> {
    const root = join(dir, type);
    mkdirSync(join(root, 'project'), { recursive: true });
    const opened = await server.open({ root, type, title: type });
    const answer = await fetch(new URL('/__open-artifacts/share', opened.url), { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ id: opened.id, lan: true }) });
    const { links } = (await answer.json()) as { links: { editor: { url: string } } };
    const joined = await fetch(links.editor.url, { method: 'POST', redirect: 'manual', headers: { 'x-test-guest': '1', 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=Eve' });
    return { page: opened.url, root, guest: { 'x-test-guest': '1', cookie: joined.headers.get('set-cookie')!.split(';')[0]! } };
  }

  for (const type of TYPES)
    it(`${type}: serves what a guest uploads so that it runs nothing here, with its type and bytes as they were`, async () => {
      const { page, guest } = await shared(type);
      for (const [body, mime, name] of [
        [SCRIPT, 'text/html', 'page.html'],
        [SVG, 'image/svg+xml', 'logo.svg'],
        ['alert(1)', 'text/javascript', 'run.js'],
        ['a,b\n1,2\n', 'text/csv', 'costs.csv'],
        ['wOF2', 'font/woff2', 'face.woff2'],
      ] as const) {
        const added = await fetch(new URL(`_api/assets?name=${name}`, page), { method: 'POST', headers: { 'content-type': mime, ...guest }, body });
        assert.equal(added.status, 200, name);
        const { url } = (await added.json()) as { url: string };
        const served = await fetch(new URL(url, page));
        assert.equal(served.headers.get('content-security-policy'), 'sandbox', name);
        assert.equal(served.headers.get('x-content-type-options'), 'nosniff', name);
        assert.equal(served.headers.get('content-type')?.split(';')[0], mime, name);
        assert.equal(served.headers.get('content-disposition'), null, `${name} still opens in a tab`);
        assert.equal(await served.text(), body, name);
      }
    });

  it('leaves a PDF out of the sandbox, where a browser’s viewer does not open', async () => {
    const { page, guest } = await shared('design-system');
    const added = await fetch(new URL('_api/assets?name=guide.pdf', page), { method: 'POST', headers: { 'content-type': 'application/pdf', ...guest }, body: '%PDF-1.7' });
    const served = await fetch(new URL(((await added.json()) as { url: string }).url, page));
    assert.equal(served.headers.get('content-type'), 'application/pdf');
    assert.equal(served.headers.get('content-security-policy'), null);
    assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
    await served.arrayBuffer();
  });

  it('answers a file of the artifact, as it is now or in an earlier version, so that it runs nothing here', async () => {
    const { page, root } = await shared('design');
    writeFileSync(join(root, 'project', 'notes.html'), SCRIPT);
    const now = await fetch(new URL('_api/file?path=project%2Fnotes.html', page));
    assert.equal(await now.text(), SCRIPT);
    assert.equal(now.headers.get('content-security-policy'), 'sandbox');

    const { versions } = (await (await fetch(new URL('_api/history', page))).json()) as { versions: { n: number }[] };
    const earlier = await fetch(new URL(`_api/history/file?n=${versions.at(-1)!.n}&path=project%2Fnotes.html`, page));
    assert.equal(await earlier.text(), SCRIPT);
    assert.equal(earlier.headers.get('content-security-policy'), 'sandbox');
  });
});
