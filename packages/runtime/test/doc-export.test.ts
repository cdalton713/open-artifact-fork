/** Exporting a doc through the local provider: what the route is asked, and the file its answer becomes. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { DocExportQuery } from '../src/capabilities.ts';
import { DOC_API } from '../src/doc-api.ts';
import { API } from '../src/http-api.ts';
import { createLocalProvider } from '../src/local-provider.ts';

const asked: string[] = [];
let answer: ResponseInit = {};
const realFetch = globalThis.fetch;
const realLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');

before(() => {
  Object.defineProperty(globalThis, 'location', { value: { href: 'http://127.0.0.1:9/a/b/index.html' }, configurable: true });
  globalThis.fetch = async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith(API.session)) return Response.json({ artifact: { id: 'x', title: 'X' }, stores: { doc: true } });
    assert.ok(url.pathname.endsWith(DOC_API.exportFile), url.pathname);
    asked.push(url.search);
    return new Response('file', answer);
  };
});

after(() => {
  globalThis.fetch = realFetch;
  if (realLocation) Object.defineProperty(globalThis, 'location', realLocation);
  else delete (globalThis as { location?: unknown }).location;
});

async function exported(query: DocExportQuery, init: ResponseInit = {}) {
  answer = init;
  const doc = await createLocalProvider().get('doc');
  assert.ok(doc);
  return doc.exportFile(query);
}

test('an export says whether pictures go along only when it is told', async () => {
  asked.length = 0;
  await exported({ format: 'markdown' });
  await exported({ format: 'markdown', tab: 't_1', pictures: true });
  await exported({ format: 'markdown', tab: 't_1', pictures: false });
  await exported({ format: 'pdf', tab: 't_1', paper: 'a4' });
  assert.deepEqual(asked, ['?format=markdown', '?format=markdown&tab=t_1&pictures=1', '?format=markdown&tab=t_1&pictures=0', '?format=pdf&tab=t_1&paper=a4']);
});

test('a file with no name in its answer is named by what it is', async () => {
  const zip = { headers: { 'content-type': 'application/zip' } };
  const text = { headers: { 'content-type': 'text/markdown; charset=utf-8' } };
  assert.equal((await exported({ format: 'markdown', pictures: true }, zip)).name, 'doc.zip');
  assert.equal((await exported({ format: 'markdown', pictures: true }, text)).name, 'doc.md');
  assert.equal((await exported({ format: 'docx' })).name, 'doc.docx');
  assert.equal((await exported({ format: 'markdown', pictures: true }, { headers: { ...zip.headers, 'content-disposition': "attachment; filename*=UTF-8''Site%20plan.zip" } })).name, 'Site plan.zip');
});
