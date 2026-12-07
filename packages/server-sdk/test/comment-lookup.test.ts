import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CommentStore } from '../src/frame/comments.ts';
import { FrameError } from '../src/frame/files.ts';

test('comment storage resolves full IDs before unique prefixes and keeps its lookup errors', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'open-artifacts-thread-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new CommentStore(dir);
  const thread = store.create({ text: 'A comment' });
  const doc = store.load();
  const ids = ['topic-extended', 'topic', 'other-topic', 't'];
  doc.threads = ids.map((id) => ({ ...thread, id }));
  assert.equal(store.find(doc, 'topic').id, 'topic');
  assert.equal(store.find(doc, 'oth').id, 'other-topic');
  assert.equal(store.find(doc, 't').id, 't');
  for (const [id, code, status] of [['top', 'invalid_argument', 400], ['ot', 'not_found', 404], ['missing', 'not_found', 404]] as const) {
    assert.throws(() => store.find(doc, id), (error) => error instanceof FrameError && error.code === code && error.status === status);
  }
});
