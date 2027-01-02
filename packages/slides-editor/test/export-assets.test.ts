import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { AssetCache } from '../src/services/export/assets.ts';

const PAGE = 'http://here/deck/';
const DRAWING = '<svg xmlns="http://www.w3.org/2000/svg"><image href="project/there.png"/><image href="project/gone.png"/><image href="https://example.com/a.png"/></svg>';
const FILES: Record<string, [body: string, type: string]> = {
  'project/there.png': ['4000x1000', 'image/png'],
  'project/garbled.png': ['nonsense', 'image/png'],
  'project/drawing.svg': [DRAWING, 'image/svg+xml'],
};

/** Reads a blob the way a browser does. */
class Reader {
  result: string | null = null;
  onload: (() => void) | null = null;
  readAsDataURL(blob: Blob): void {
    void blob.arrayBuffer().then((data) => {
      this.result = `data:${blob.type};base64,${Buffer.from(data).toString('base64')}`;
      this.onload?.();
    });
  }
}

describe('the files an export reads', () => {
  const kept = new Map<string, unknown>();
  let asked: string[] = [];

  before(() => {
    const read = fetch;
    const stand: Record<string, unknown> = {
      document: { baseURI: PAGE },
      FileReader: Reader,
      createImageBitmap: async (blob: Blob) => {
        const size = /^(\d+)x(\d+)$/.exec(await blob.text());
        if (!size) throw new Error('undecodable');
        return { width: Number(size[1]), height: Number(size[2]), close() {} };
      },
      fetch: async (url: string, init?: RequestInit) => {
        if (url.startsWith('data:')) return read(url, init);
        asked.push(url);
        const file = FILES[url.slice(PAGE.length)];
        return file ? new Response(file[0], { headers: { 'content-type': file[1] } }) : new Response('', { status: 404 });
      },
    };
    for (const [name, value] of Object.entries(stand)) {
      kept.set(name, Reflect.get(globalThis, name));
      Reflect.set(globalThis, name, value);
    }
  });
  after(() => {
    for (const [name, value] of kept) Reflect.set(globalThis, name, value);
  });

  it('tells a picture that cannot be decoded from one that can', async () => {
    asked = [];
    const assets = new AssetCache();
    assert.deepEqual(await assets.size('project/there.png'), { width: 4000, height: 1000 });
    assert.equal(await assets.size('project/garbled.png'), null);
    assert.equal(await assets.size('project/gone.png'), null);
    assert.equal(await assets.size(`data:image/png;base64,${btoa('nonsense')}`), null);
    assert.deepEqual(await assets.size(`data:image/png;base64,${btoa('30x20')}`), { width: 30, height: 20 });
    await assets.size('project/garbled.png');
    assert.equal(asked.filter((url) => url.endsWith('garbled.png')).length, 1);
  });

  it('writes into a drawing the pictures of the artifact that can be read, and leaves the others', async () => {
    const filled = DRAWING.replace('project/there.png', `data:image/png;base64,${btoa('4000x1000')}`);
    const text = (url: string | null): string => atob(url!.slice(url!.indexOf(',') + 1));
    assert.equal(text(await new AssetCache().dataUrl('project/drawing.svg')), filled);
    assert.equal(text(await new AssetCache().dataUrl(`data:image/svg+xml;base64,${btoa(DRAWING)}`)), filled);
  });
});
