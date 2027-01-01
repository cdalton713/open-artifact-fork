/** A doc's length by tab, as its page asks the host for it (`read project`, payload `{kind: 'count'}`). */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Viewer } from '@openartifactsai/runtime/capabilities';
import { birth, type DocPerson, runCall } from '../src/docs/calls.ts';
import { DocHost } from '../src/docs/host.ts';
import { DocStore, docDirOf } from '../src/docs/store.ts';

const person: DocPerson = { id: 'owner', name: 'Owner' };
const reader: Viewer = { id: 'guest-vi', name: 'Vi', role: 'viewer' };

describe('a doc’s word count', () => {
  const roots: string[] = [];
  after(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  it('tells each tab’s words at its rev, Chinese by the character, to anyone who can read the doc', () => {
    const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-count-'));
    roots.push(root);
    assert.equal(birth(docDirOf(root), { name: 'Book', doc: { markdown: '# 第一章\n\n天亮了。\n' } }, person).status, 200);
    const store = DocStore.open(docDirOf(root));
    const made = runCall(
      store,
      {
        tool: 'batch',
        batch: [
          { $lid: 'two', verb: 'create', object: 'file', payload: { name: 'Chapter two' } },
          { verb: 'create', object: 'node', payload: { parent: { object: 'file', id: '$lid:two' }, markdown: 'Four plain English words.\n' } },
        ],
      },
      person,
    );
    assert.equal(made.status, 200);
    const [first, second] = store.tabIds() as [string, string];
    const host = new DocHost({ root, owner: person, emit: () => {}, log: () => {} });
    const count = () => host.call({ sess: 'read', member: { verb: 'read', object: 'project', payload: { kind: 'count' } } }, 'page-a', reader) as unknown as { verdict: string; head: number; updated: string; words: number; tabs: Array<{ id: string; name: string; rev: number; words: number }> };

    const before = count();
    assert.equal(before.verdict, 'allow');
    // In the order the doc shows its tabs.
    assert.deepEqual(before.tabs.map(tab => tab.id), [first, second]);
    assert.deepEqual(before.tabs.map(tab => [tab.name, tab.words]), [[store.tab(first).name, 3 + 4], ['Chapter two', 4]]);
    assert.equal(before.words, 11);
    assert.ok(!Number.isNaN(Date.parse(before.updated)));

    // A write moves that tab's rev and its count; the other tab's stay.
    runCall(store, { tool: 'update', ref: { object: 'node', id: store.tab(second).node }, payload: { ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', source: { markdown: '再加五个字' } }] } }, person);
    const after = new DocHost({ root, owner: person, emit: () => {}, log: () => {} }).call({ sess: 'read', member: { verb: 'read', object: 'project', payload: { kind: 'count' } } }, 'page-b', reader) as unknown as typeof before;
    assert.equal(after.tabs[1]!.words, 9);
    assert.ok(after.tabs[1]!.rev > before.tabs[1]!.rev);
    assert.ok(after.head > before.head);
    assert.deepEqual(after.tabs[0], before.tabs[0]);
    assert.equal(after.words, 16);
  });

  it('tells an agent the same, with the doc’s name, when it reads the doc with payload {kind: "count"}', () => {
    const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-count-'));
    roots.push(root);
    assert.equal(birth(docDirOf(root), { name: 'Book', doc: { markdown: '# 第一章\n\n天亮了。\n' } }, person).status, 200);
    const store = DocStore.open(docDirOf(root));
    const read = runCall(store, { tool: 'read', payload: { kind: 'count' } }, person);
    assert.equal(read.status, 200);
    const body = read.body as { ok: boolean; name: string; head: number; words: number; tabs: Array<{ id: string; name: string; rev: number; words: number }> };
    assert.equal(body.ok, true);
    assert.equal(body.name, 'Book');
    assert.equal(body.words, 7);
    assert.deepEqual(body.tabs.map(tab => [tab.id, tab.words]), [[store.tabIds()[0], 7]]);
    // Of the seven, the full stop is the one punctuation mark.
    assert.deepEqual([(body as unknown as { punctuation: number }).punctuation, (body.tabs[0] as unknown as { punctuation: number }).punctuation], [1, 1]);
    const host = new DocHost({ root, owner: person, emit: () => {}, log: () => {} });
    const page = host.call({ sess: 'read', member: { verb: 'read', object: 'project', payload: { kind: 'count' } } }, 'page-a', reader) as unknown as { tabs: unknown; words: number; head: number };
    assert.deepEqual([page.tabs, page.words, page.head], [body.tabs, body.words, body.head]);
  });

  it('adds each tab’s headings with the length under each only for a reader that asks for them', () => {
    const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-count-'));
    roots.push(root);
    assert.equal(birth(docDirOf(root), { name: 'Book', doc: { markdown: '开头。\n\n# 第一章\n\n## 雨夜\n\n天亮了。\n\n## 渡口\n\nTwo words.\n' } }, person).status, 200);
    const store = DocStore.open(docDirOf(root));
    type Tab = { words: number; headings?: Array<{ id: string; level: number; text: string; words: number; punctuation: number }> };
    const plain = runCall(store, { tool: 'read', payload: { kind: 'count' } }, person).body as { tabs: Tab[] };
    assert.equal('headings' in plain.tabs[0]!, false);
    const asked = runCall(store, { tool: 'read', payload: { kind: 'count', headings: true } }, person).body as { tabs: Tab[] };
    const headings = asked.tabs[0]!.headings!;
    assert.deepEqual(headings.map(({ level, text, words, punctuation }) => [level, text, words, punctuation]), [[1, '第一章', 3, 0], [2, '雨夜', 6, 1], [2, '渡口', 4, 0]]);
    assert.ok(headings.every(heading => /^[A-Za-z0-9]+\.\d+$/.test(heading.id)), JSON.stringify(headings.map(heading => heading.id)));
    assert.equal(asked.tabs[0]!.words, 3 + 3 + 6 + 4);
    assert.deepEqual({ ...asked.tabs[0], headings: undefined }, { ...plain.tabs[0], headings: undefined });
    // The doc's own page asks without them, and hears what it always has.
    const host = new DocHost({ root, owner: person, emit: () => {}, log: () => {} });
    const page = host.call({ sess: 'read', member: { verb: 'read', object: 'project', payload: { kind: 'count', headings: true } } }, 'page-a', reader) as unknown as { tabs: Tab[] };
    assert.equal('headings' in page.tabs[0]!, false);
  });
});
