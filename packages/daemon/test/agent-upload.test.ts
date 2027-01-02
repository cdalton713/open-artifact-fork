/**
 * An agent puts a picture on a whiteboard through the daemon's tools, the way the board's skill tells it to:
 *
 *  (a) `publish` with `file_path` and `asset` (no `files`) is refused with `invalid_argument`: the `fix` names the
 *      `upload` call, and nothing lands in the board's folder.
 *  (b) `call upload` with the picture's absolute path stores it under `_blobs/` byte for byte and returns its
 *      `/_blob/<id>` url; an `image` element with that `src` passes `check`, and reading the board gives the same `src`.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { after, before, describe, it } from 'node:test';
import type { DaemonState, ToolCallResult } from '@openartifactsai/protocol';
import { api, readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const REPO = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const BUILTIN_TYPES = path.join(REPO, 'artifact-types');
const skip = fs.existsSync(path.join(BUILTIN_TYPES, 'whiteboard', 'scripts', 'cli.mjs')) ? false : 'not built (npm run build): whiteboard';

/** A real PNG: `w`×`h` pixels of one colour. */
function png(w: number, h: number, [r, g, b]: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3).map((_, i) => [r, g, b][i % 3]!)]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

describe('an agent uploads a picture to a whiteboard through the daemon', { skip }, () => {
  let daemon: Daemon;
  let state: DaemonState;
  let workspace: string;
  let picture: string;
  let board: ToolCallResult & { url?: string; root?: string };
  let caller: { harness: string; session: string; workspace: string };

  const tool = (name: string, args: Record<string, unknown>) =>
    api<ToolCallResult & Record<string, any>>(state, 'tools.call', { name, arguments: args, caller });

  before(async () => {
    process.env.OPEN_ARTIFACTS_BUILTIN_TYPES = BUILTIN_TYPES;
    process.env.OPEN_ARTIFACTS_TYPE_SERVER_HOME = tempDir('open-artifacts-upload-servers-');
    workspace = tempDir('open-artifacts-upload-ws-');
    picture = path.join(workspace, 'hero.png');
    fs.writeFileSync(picture, png(4, 3, [230, 90, 40]));

    const shellDir = tempDir('open-artifacts-shell-');
    daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: path.join(shellDir, 'no-home') });
    state = (await readDaemon())!;
    caller = { harness: 'e2e', session: 'upload-1', workspace };

    board = await tool('Artifact', { action: 'publish', type_url: 'open-artifacts://type/whiteboard', title: 'Picture board', folder: 'board', open: 'never' });
    assert.equal(board.error, undefined, JSON.stringify(board.error));
    const meta = await tool('ArtifactData', { action: 'update', url: board.url, path: 'board/meta', data: { title: 'Picture board' } });
    assert.equal(meta.error, undefined, JSON.stringify(meta.error));
  });

  after(async () => {
    daemon?.close();
    await daemon?.drained();
  });

  it('(a) publish with file_path and asset is refused, names the upload call and writes nothing', async () => {
    const beforeFiles = fs.readdirSync(board.root!).sort();
    const refused = await tool('Artifact', { action: 'publish', url: board.url, file_path: picture, asset: true });
    assert.equal(refused.error?.code, 'invalid_argument', JSON.stringify(refused));
    assert.match(String(refused.error?.fix), /Artifact \{action: "call", url, name: "upload", args: \{file: "<absolute path>"\}\}/);
    assert.deepEqual(fs.readdirSync(board.root!).sort(), beforeFiles);
    assert.equal(fs.existsSync(path.join(board.root!, '_blobs')), false, 'no upload was stored');
  });

  it('(b) call upload stores the picture, and an image element shows it by the url it returned', async () => {
    const upload = await tool('Artifact', { action: 'call', url: board.url, name: 'upload', args: { file: picture } });
    assert.equal(upload.error, undefined, JSON.stringify(upload.error));
    const src = String(upload.upload?.url);
    const id = src.match(/^\/_blob\/([A-Za-z0-9_-]+)$/)?.[1];
    assert.ok(id, `an upload's url is /_blob/<id>: ${JSON.stringify(upload)}`);
    assert.deepEqual(fs.readFileSync(path.join(board.root!, '_blobs', `${id}.png`)), fs.readFileSync(picture), 'the bytes are kept as sent');

    const wrote = await tool('ArtifactData', {
      action: 'batch',
      url: board.url,
      writes: [
        { op: 'set', path: 'elements/hero', data: { type: 'image', x: 0, y: 0, w: 320, h: 240, src } },
        { op: 'update', path: 'board/meta', data: { order: ['hero'] } },
      ],
    });
    assert.equal(wrote.error, undefined, JSON.stringify(wrote.error));
    const check = await tool('Artifact', { action: 'call', url: board.url, name: 'check' });
    assert.equal(check.error, undefined, JSON.stringify(check.error));
    assert.equal(check.check?.problems, 0, JSON.stringify(check));
    const read = await tool('ArtifactData', { action: 'get', url: board.url, path: 'elements/hero' });
    assert.equal(read.data?.src, src);
  });
});
