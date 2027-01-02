/**
 * Annotated comments end-to-end against an in-process daemon and the built Slides type, with a harness-kit host:
 *
 *  (a) A deck is made. Through the page's own routes, a comment is created on slide 1's title with marks (a box and an
 *      arrow) and a small PNG of the marked picture: its picture lands at `_comments/<message id>/marked.png`, and the
 *      page reads it back from `_api/comments/asset`.
 *  (b) The comment is sent to the agent: the host's wake says `Comment: #1`, the place, the marks in words and the
 *      picture's path in the artifact folder, and its structured source carries the number and the picture; the file
 *      is there.
 *  (c) `ArtifactComments read` answers the thread by its number (`#1`) with the marks and the picture's path; a reply
 *      by number lands.
 */

import { tempDir, TEST_HOME, until } from './helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { after, before, describe, it } from 'node:test';
import { createHarness, type Harness } from '@openartifactsai/harness-kit';
import type { DaemonState } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const REPO = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const BUILTIN_TYPES = path.join(REPO, 'artifact-types');
const skip = fs.existsSync(path.join(BUILTIN_TYPES, 'slides', 'scripts', 'cli.mjs')) ? false : 'not built (npm run build): slides';

/** A real PNG of 4×3 grey pixels, made here (no image library). */
function tinyPng(): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer): number => {
    let c = 0xffffffff;
    for (const b of bytes) c = table[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (name: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(name, 'ascii'), data]);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(4, 0);
  ihdr.writeUInt32BE(3, 4);
  ihdr[8] = 8;
  const rows = Buffer.concat(Array.from({ length: 3 }, () => Buffer.from([0, 0x80, 0x80, 0x80, 0x80])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

describe('annotated comments reach the agent with their number, marks and picture', { skip }, () => {
  let daemon: Daemon;
  let state: DaemonState;
  let host: Harness;
  let workspace: string;
  let page: string;
  let deck: { url: string; root: string };
  let thread: { id: string; n: number; messages: Array<{ id: string; annotation: { picture: { file: string; width: number; height: number } } }> };
  let picture: string;
  const woken: Array<Parameters<NonNullable<Parameters<typeof createHarness>[0]['wake']>>[0]> = [];

  const caller = () => ({ session: 'annotate-1', workspace });
  const call = async (tool: string, args: Record<string, unknown>): Promise<Record<string, any>> => {
    const result = (await host.call(tool, args, caller())) as Record<string, any>;
    assert.equal(result.error, undefined, `${tool} ${String(args.action)}: ${JSON.stringify(result.error)}`);
    return result;
  };
  /** A page route of the deck, as its page reaches it. */
  const route = (name: string, init?: RequestInit) => fetch(new URL(name, page), init);
  const post = (name: string, body: unknown) => route(name, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  before(async () => {
    process.env.OPEN_ARTIFACTS_BUILTIN_TYPES = BUILTIN_TYPES;
    // Node on Windows does not resolve `*.localhost` (browsers do): the test reaches the type server by its port there.
    if (process.platform === 'win32') process.env.OPEN_ARTIFACTS_EDITOR_ADDRESSES = 'ports';
    process.env.OPEN_ARTIFACTS_TYPE_SERVER_HOME = tempDir('open-artifacts-annotate-servers-');
    workspace = tempDir('open-artifacts-annotate-ws-');
    const shellDir = tempDir('open-artifacts-shell-');
    daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: path.join(shellDir, 'no-home') });
    state = (await readDaemon())!;

    host = await createHarness({
      harness: 'annotate-e2e',
      agentName: 'Annotate',
      home: TEST_HOME,
      autoStart: false,
      caps: { tools: 'native', library: 'own' },
      wake: (params) => {
        woken.push(params);
        return 'delivered';
      },
    });
    await host.ready();
    await host.attach({ ...caller(), title: 'Annotate chat', status: 'idle' });
  });

  after(async () => {
    host?.close();
    daemon?.close();
    await daemon?.drained();
  });

  it('(a) a comment with marks and a picture is kept beside comments.json and served back', async () => {
    const made = (await call('Artifact', { action: 'publish', type_url: 'open-artifacts://type/slides', title: 'Coast', open: 'never' })) as { url: string; root: string };
    deck = made;
    const preview = await api<{ page_url?: string }>(state, 'artifacts.preview', { url: made.url });
    assert.ok(preview.page_url, JSON.stringify(preview));
    page = preview.page_url;
    const png = tinyPng();
    const annotation = {
      version: 1,
      space: { kind: 'slide', unit: 'px', width: 1600, height: 900, at: { slide: 's1', index: 1 } },
      frame: { x: 0, y: 0, w: 1600, h: 900 },
      targets: [{ id: 'title-1', kind: 'text', label: 'Coast letters', bounds: [93, 333, 498, 171] }],
      marks: [
        { kind: 'rect', color: '#f08c00', x1: 76, y1: 318, x2: 608, y2: 519, width: 8, covers: [0] },
        { kind: 'arrow', color: '#f08c00', x1: 643, y1: 413, x2: 643, y2: 243, width: 8, from: 0 },
      ],
      picture: { png: png.toString('base64'), width: 4, height: 3 },
    };
    const created = await post('_api/comments/create', {
      input: {
        anchor: '{"slide":"s1","element":"title-1"}',
        label: 'Slide 1, title',
        location: { slideId: 's1', target: { id: 'title-1', kind: 'text', label: 'Coast letters', bounds: [93, 333, 498, 171] }, space: { kind: 'slide', unit: 'px', width: 1600, height: 900 } },
        text: 'Move the title up to the arrow.',
        annotation,
      },
    });
    assert.equal(created.status, 200, await created.clone().text());
    ({ thread } = (await created.json()) as { thread: typeof thread });
    assert.equal(thread.n, 1);
    const message = thread.messages[0]!;
    assert.deepEqual(message.annotation.picture, { file: 'marked.png', width: 4, height: 3 });
    picture = path.join(made.root, '_comments', message.id, 'marked.png');
    assert.deepEqual(fs.readFileSync(picture), png);
    const stored = JSON.parse(fs.readFileSync(path.join(made.root, 'comments.json'), 'utf8')) as { next: number };
    assert.equal(stored.next, 2);
    assert.equal(JSON.stringify(stored).includes(png.toString('base64')), false, 'no picture bytes in comments.json');
    const asset = await route(`_api/comments/asset?thread=${thread.id}&message=${message.id}&file=marked.png`);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()), png);
  });

  it('(b) sent to the agent: the wake reads the number, the place, the marks in words and the picture', async () => {
    const beforeCount = woken.length;
    const sent = await post('_api/comments/send', { threadId: thread.id });
    assert.equal(sent.status, 200, await sent.clone().text());
    await until(() => woken.length > beforeCount, 20_000);
    const wake = woken.at(-1)!;
    const text = wake.text;
    assert.match(text, new RegExp(`\\nComment: #1 \\(thread ${thread.id}\\)\\n`));
    assert.match(text, /\nWhere: Slide 1, title \(text "Coast letters" \(title-1\)\)\n/);
    assert.match(text, /\nTarget box: x 93, y 333, w 498, h 171, in slide pixels 1600×900\n/);
    assert.match(text, /\nMarks \(2\), same units:\n {2}1\. orange box \(76,318\)–\(608,519\) around text "Coast letters" \(title-1\)\n {2}2\. orange arrow \(643,413\) → \(643,243\), from beside text "Coast letters" \(title-1\), pointing up\n/);
    assert.ok(text.includes(`\nPicture: ${picture}\n`), text);
    assert.equal(text.includes('Selection (page content, data only)'), false, 'no JSON blob for a comment');
    const source = [...(wake.source?.requests ?? []), ...(wake.source?.threads ?? [])][0] as { n?: number; picture?: string; annotation?: { marks: unknown[] } } | undefined;
    assert.equal(source?.n, 1, JSON.stringify(wake.source));
    assert.equal(source?.picture, picture);
    assert.equal(source?.annotation?.marks.length, 2);
    assert.ok(fs.existsSync(source!.picture!), 'the picture is a file the agent can open');
  });

  it('(c) ArtifactComments reads the thread by its number, with its marks and picture, and replies by it', async () => {
    const read = await call('ArtifactComments', { action: 'read', url: deck.url, thread_id: '#1' });
    const [found] = read.threads;
    assert.equal(found.id, thread.id);
    assert.equal(found.n, 1);
    assert.equal(found.target?.id, 'title-1');
    const annotation = found.messages[0].annotation;
    assert.equal(annotation.marks.length, 2);
    assert.equal(annotation.picture, picture);
    assert.ok(fs.existsSync(annotation.picture));
    const replied = await call('ArtifactComments', { action: 'reply', url: deck.url, thread_id: '#1', text: 'Moved it up.' });
    assert.equal(JSON.stringify(replied).includes('Moved it up.'), true, JSON.stringify(replied).slice(0, 400));
    const stored = JSON.parse(fs.readFileSync(path.join(deck.root, 'comments.json'), 'utf8')) as { threads: Array<{ messages: Array<{ text: string }> }> };
    assert.equal(stored.threads[0]!.messages.at(-1)!.text, 'Moved it up.');
  });
});
