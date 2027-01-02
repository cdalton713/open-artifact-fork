import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { applyOps, isAtom, parseMarkdown, type DocState, type Session } from '@openartifactsai/docs-core';
import { DocStore, docDirOf } from '../src/docs/store.ts';
import { checkDoc, readDocFiles } from '../src/docs/type.ts';

function docWith(markdown: string, extra?: (doc: DocState, session: Session) => DocState): string {
  const root = mkdtempSync(join(tmpdir(), 'oa-doc-fn-check-'));
  const store = DocStore.create(docDirOf(root), 'Footnote checks', (_s, session) => {
    const blocks = parseMarkdown(markdown, { take: () => `${session.sess}.${session.next++}` });
    return [{ name: 'Main', blocks }];
  });
  if (extra) {
    const tabId = store.tabIds()[0]!;
    const session = store.cliSession();
    const doc = extra(store.doc(tabId), session);
    store.putDoc(tabId, doc, { by: 'agent', user: 'u1', sess: session.sess, call: 'c1' });
  }
  return root;
}

test('checkDoc warns on empty footnotes and orphaned footnote notes, and passes clean paired footnotes', () => {
  const clean = docWith('Fact.[^1]\n\n[^1]: Source.');
  const empty = docWith('Fact.[^1]');
  const orphan = docWith('Body.\n\n[^7]: Detached note.');
  const suggestedDelete = docWith('Fact.[^5]\n\n[^5]: Source.', (doc, session) => {
    const mark = doc.blocks[0]!.inline!.find((item) => isAtom(item) && item.attrs?.footnote === 5)!;
    const info = { by: 'u1', at: '2026-01-01T00:00:00Z', via: 'agent' };
    return applyOps(doc, [{ op: 'delete', target: { kind: 'chars', range: [mark.id, mark.id] } }], session, {
      guards: true,
      suggest: { id: 'sg_fn', info },
    }).doc;
  });
  try {
    assert.deepEqual(checkDoc(readDocFiles(clean)), []);

    const emptyFindings = checkDoc(readDocFiles(empty));
    assert.equal(emptyFindings.length, 1);
    assert.equal(emptyFindings[0]!.level, 'warning');
    assert.match(emptyFindings[0]!.message, /empty footnote \(#1\)/);

    const orphanFindings = checkDoc(readDocFiles(orphan));
    assert.equal(orphanFindings.length, 1);
    assert.equal(orphanFindings[0]!.level, 'warning');
    assert.match(orphanFindings[0]!.message, /no mark in the text \(footnote 7\)/);

    assert.deepEqual(checkDoc(readDocFiles(suggestedDelete)), []);
  } finally {
    rmSync(clean, { recursive: true, force: true });
    rmSync(empty, { recursive: true, force: true });
    rmSync(orphan, { recursive: true, force: true });
    rmSync(suggestedDelete, { recursive: true, force: true });
  }
});
