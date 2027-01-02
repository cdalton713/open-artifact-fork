/** A moving GIF in an exported doc: a PDF's page shows one frame of it and says so; the other files keep it whole. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { putDocBlob } from '../src/docs/blobs.ts';
import { birth, type DocPerson } from '../src/docs/calls.ts';
import { findChrome } from '../src/docs/chrome.ts';
import { type ExportFormat, exportFile } from '../src/docs/export.ts';
import { DocStore, docDirOf } from '../src/docs/store.ts';
import { readZip } from '../src/unzip.ts';

const person: DocPerson = { id: 'owner', name: 'Owner' };
const still = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
/** Its one frame shown twice. */
const moving = Buffer.concat([still.subarray(0, -1), still.subarray(19)]);

test('only the PDF stops a GIF, and counts each place it stood', { skip: findChrome() ? false : 'no Chrome on this computer' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-gif-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [a, b] = [putDocBlob(root, moving), putDocBlob(root, still)];
  assert.equal(birth(docDirOf(root), { name: 'Moves', doc: { markdown: `![Spin](${a})\n\n![Dot](${b})\n\n- ![Spin](${a})` } }, person).status, 200);
  const store = DocStore.open(docDirOf(root));
  const made = (format: ExportFormat) => exportFile(store, person, { format, paper: 'a4' });
  assert.deepEqual((await made('pdf')).notes, [{ code: 'kept_as_text', what: 'gif (one frame of it)', count: 2 }]);
  const page = await made('html');
  assert.deepEqual(page.notes, []);
  assert.ok(page.bytes.toString().includes(moving.toString('base64')));
  const word = await made('docx');
  assert.deepEqual(word.notes, []);
  assert.deepEqual(readZip(word.bytes, 4 * 1024 * 1024).get('word/media/image1.gif')!(), moving);
});
