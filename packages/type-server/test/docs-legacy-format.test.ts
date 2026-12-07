/**
 * A doc made before the rename says `"format": "open-artifact-docs"` in its doc.json: it opens, takes writes and passes
 * the check, and its manifest keeps that format so the version that made it still opens it.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { birth, type DocPerson, runCall } from '../src/docs/calls.ts';
import { DOC_FORMAT, DocStore, LEGACY_DOC_FORMAT, MANIFEST_FILE, docDirOf, isDocFormat } from '../src/docs/store.ts';
import { checkDoc, readDocFiles } from '../src/docs/type.ts';

const person: DocPerson = { id: 'owner', name: 'Owner' };

describe('a doc from before the rename', () => {
  const roots: string[] = [];
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  const olderDoc = (): string => {
    const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-legacy-'));
    roots.push(root);
    const dir = docDirOf(root);
    const made = birth(dir, { name: 'Old notes', doc: { markdown: '# Old notes\n\nWritten then.\n' } }, person);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const file = join(dir, MANIFEST_FILE);
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as { format: string };
    assert.equal(manifest.format, DOC_FORMAT);
    writeFileSync(file, `${JSON.stringify({ ...manifest, format: LEGACY_DOC_FORMAT }, null, 2)}\n`);
    return dir;
  };

  it('both spellings are the docs format', () => {
    assert.equal(LEGACY_DOC_FORMAT, 'open-artifact-docs');
    assert.ok(isDocFormat(DOC_FORMAT));
    assert.ok(isDocFormat(LEGACY_DOC_FORMAT));
    assert.ok(!isDocFormat('open-artifacts-sheets'));
  });

  it('opens, takes a write and keeps its format', () => {
    const dir = olderDoc();
    const store = DocStore.open(dir);
    const answer = runCall(store, { tool: 'update', ref: { object: 'node', id: '' }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', source: { markdown: 'Written now.' } }] } }, person) as unknown as { status?: number; body: Record<string, unknown> };
    assert.ok(!answer.status || answer.status === 200, JSON.stringify(answer));
    store.saveManifest();
    assert.equal((JSON.parse(readFileSync(join(dir, MANIFEST_FILE), 'utf8')) as { format: string }).format, LEGACY_DOC_FORMAT);
    const read = runCall(DocStore.open(dir), { tool: 'read', ref: { object: 'node', id: '' } }, person) as unknown as { body: unknown };
    assert.match(JSON.stringify(read.body), /Written now\./);
  });

  it('passes the check', () => {
    const findings = checkDoc(readDocFiles(join(olderDoc(), '..')));
    assert.deepEqual(findings.filter((f) => f.level === 'error'), []);
  });
});
