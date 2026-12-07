import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { DbHost } from '../src/db-host.ts';

test('agent replies survive a Windows reader that temporarily denies replacement of comments.json', { skip: process.platform !== 'win32', timeout: 30_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'oa-comments-sharing-'));
  const host = new DbHost({ root, viewerName: 'Ada', emit: () => undefined, commentLock: 'process' });
  const thread = host.comments.create({ text: 'Original' });
  // FileShare.Read allows the store to read the thread but denies an atomic rename until we release the handle.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$file = [IO.File]::Open($env:OA_COMMENT_TEST_FILE, 'Open', 'Read', 'Read')",
    "try { [Console]::WriteLine('locked'); [Console]::Out.Flush(); [void][Console]::ReadLine() } finally { $file.Dispose() }",
  ].join('; ');
  const reader = spawn('powershell.exe', ['-NoProfile', '-Command', script], {
    env: { ...process.env, OA_COMMENT_TEST_FILE: host.comments.file },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = once(reader, 'exit');
  const lines = createInterface({ input: reader.stdout });
  const reply = (text: string) => host.runReserved('open-artifacts.comments.reply', { thread_id: thread.id, text });
  try {
    const [signal] = await Promise.race([once(lines, 'line'), exited]);
    assert.equal(signal, 'locked');
    await assert.rejects(reply('Still locked'), { code: 'unavailable' });
    assert.deepEqual(await readdir(root), ['comments.json']);

    const pending = Promise.all([reply('First reply'), reply('Second reply')]);
    reader.stdin.end('\n');
    await pending;
    const messages = host.comments.threads()[0]!.messages.map(message => message.text);
    assert.equal(messages.shift(), 'Original');
    assert.deepEqual(messages.sort(), ['First reply', 'Second reply']);
    assert.deepEqual(await readdir(root), ['comments.json']);
  } finally {
    reader.stdin.end();
    await exited;
    lines.close();
    await rm(root, { recursive: true, force: true });
  }
});
