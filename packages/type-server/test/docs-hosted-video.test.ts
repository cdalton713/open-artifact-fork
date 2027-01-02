/** A YouTube video in an exported doc: its still picture linked to it, or its link alone when the picture can't be had. */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, type TestContext } from 'node:test';
import { birth, type DocPerson, runCall } from '../src/docs/calls.ts';
import { exportFile } from '../src/docs/export.ts';
import { DocStore, docDirOf } from '../src/docs/store.ts';

const person: DocPerson = { id: 'owner', name: 'Owner' };
const ID = 'jNQXAC9IVRw';
const PAGE = `https://www.youtube.com/watch?v=${ID}`;
/** A PNG's header: 1280 by 720. */
const still = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 5, 0, 0, 0, 2, 0xd0]);

describe('a YouTube video in a file', () => {
  const roots: string[] = [];
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const made = () => {
    const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-hosted-'));
    roots.push(root);
    const answer = birth(docDirOf(root), { name: 'Talks', doc: { markdown: `# Talks\n\n![Me at the zoo](https://youtu.be/${ID})\n` } }, person);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return DocStore.open(docDirOf(root));
  };
  /** Answers the picture host; every address asked for is kept. */
  const pictures = (t: TestContext, answer: (url: string) => Response) => {
    const asked: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string | URL | Request) => {
      asked.push(String(url));
      return answer(String(url));
    });
    return asked;
  };

  it('shows its picture and where to watch it, and says it was simplified', async t => {
    const asked = pictures(t, url => (url.includes('hq720') ? new Response('', { status: 404 }) : new Response(still)));
    const file = await exportFile(made(), person, { format: 'html' });
    const html = file.bytes.toString('utf8');
    assert.deepEqual(asked, [`https://i.ytimg.com/vi/${ID}/hq720.jpg`, `https://i.ytimg.com/vi/${ID}/hqdefault.jpg`]);
    assert.match(html, /<a href="https:\/\/www\.youtube\.com\/watch\?v=jNQXAC9IVRw"><img src="data:image\/png;base64,/);
    assert.ok(html.includes(`▶ Me at the zoo (youtube.com/watch?v=${ID})`), 'the line is missing');
    assert.deepEqual(file.notes, [{ code: 'kept_as_text', what: 'video (its picture and link)', count: 1 }]);
    const word = await exportFile(made(), person, { format: 'docx' }, false);
    assert.deepEqual(word.notes, file.notes);
  });

  it('keeps the link when there is no picture, or what came is not one', async t => {
    pictures(t, () => new Response('<script>alert(1)</script>', { headers: { 'content-type': 'image/jpeg' } }));
    const file = await exportFile(made(), person, { format: 'html' });
    const html = file.bytes.toString('utf8');
    assert.ok(!html.includes('<img') && !html.includes('alert(1)') && html.includes('▶ Me at the zoo'), html);
    assert.deepEqual(file.notes, [{ code: 'kept_as_text', what: 'video (its link)', count: 1 }]);
  });

  it('asks nobody for markdown or plain text, nor for a doc with no such video', async t => {
    const asked = pictures(t, () => new Response('', { status: 500 }));
    const store = made();
    const markdown = (await exportFile(store, person, { format: 'markdown' })).bytes.toString('utf8');
    assert.ok(markdown.includes(`[![Me at the zoo](https://i.ytimg.com/vi/${ID}/hqdefault.jpg)](${PAGE})`), markdown);
    assert.match((await exportFile(store, person, { format: 'text' })).bytes.toString('utf8'), /^▶ Me at the zoo \(youtube\.com\/watch\?v=jNQXAC9IVRw\)$/m);
    assert.deepEqual(asked, []);
  });

  it('reads to an agent as a picture whose address is the video', () => {
    const body = JSON.stringify(runCall(made(), { tool: 'read', ref: { object: 'node', id: '' }, payload: { kind: 'outline' } }, person).body);
    assert.ok(body.includes(`src='${PAGE}'`) && body.includes("alt='Me at the zoo'"), body);
  });
});
