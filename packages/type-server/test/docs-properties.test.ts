/** What a doc says of itself beside its text: set and taken out by a patch, brought by a Markdown file's front matter, and told to a send form. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { SendDocFacts } from '@openartifactsai/protocol';
import { runDocAction } from '../src/docs/actions.ts';
import { birth, runCall } from '../src/docs/calls.ts';
import { DocStore, docDirOf } from '../src/docs/store.ts';
import { importIntoFolder } from '../src/docs/transfer.ts';

const owner = { id: 'owner', name: 'Owner' };

function folder(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-properties-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function doc(t: TestContext, markdown = '# A guide\n\nThe first words.\n'): string {
  const root = folder(t);
  const made = birth(docDirOf(root), { name: 'A guide', doc: { markdown } }, owner);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  return root;
}

const patch = (root: string, ...patches: Record<string, unknown>[]) => runCall(DocStore.open(docDirOf(root)), { tool: 'update', ref: { object: 'project', id: '' }, payload: { kind: 'patch', patch: patches } }, owner);
const kept = (root: string): unknown => DocStore.open(docDirOf(root)).manifest.properties;
const facts = async (root: string, args: Record<string, unknown> = {}): Promise<SendDocFacts> => {
  const answer = await runDocAction('export', { facts: true, ...args }, { root, owner });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body.facts as SendDocFacts;
};

test('a patch sets one property or all of them, and takes them out', t => {
  const root = doc(t);
  const good = (...patches: Record<string, unknown>[]) => {
    const answer = patch(root, ...patches);
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  };
  good({ path: ['properties', 'tags'], op: 'set', value: ['one', 'two'] }, { path: ['properties', '栏目'], op: 'set', value: '翻译' });
  assert.deepEqual(kept(root), { tags: ['one', 'two'], 栏目: '翻译' });
  const read = runCall(DocStore.open(docDirOf(root)), { tool: 'read', ref: { object: 'project', id: '' } }, owner);
  assert.match(JSON.stringify(read.body), /"properties":\{"tags":\["one","two"\],"栏目":"翻译"\}/);
  good({ path: ['properties', 'tags'], op: 'delete' });
  assert.deepEqual(kept(root), { 栏目: '翻译' });
  good({ path: ['properties'], op: 'set', value: { summary: 'In short.' } });
  assert.deepEqual(kept(root), { summary: 'In short.' });
  good({ path: ['properties'], op: 'delete' });
  assert.equal(kept(root), undefined, 'a doc with none has no key for them');
});

test('a wrong property is refused by what is wrong, and nothing of the patch stays', t => {
  const root = doc(t);
  const refused = (...patches: Record<string, unknown>[]): string => {
    const answer = patch(root, ...patches);
    assert.equal(answer.status, 400, JSON.stringify(answer.body));
    assert.equal(kept(root), undefined);
    return JSON.stringify(answer.body);
  };
  assert.match(refused({ path: ['properties', 'a.b'], op: 'set', value: 'x' }), /named with letters/);
  assert.match(refused({ path: ['properties', 'tags'], op: 'set', value: 7 }), /a text of up to 2000 characters or a list/);
  assert.match(refused({ path: ['properties', 'tags'], op: 'set', value: '' }), /delete takes one out/);
  assert.match(refused({ path: ['properties'], op: 'set', value: { tags: { a: 1 } } }), /properties is \{name: value\}/);
  assert.match(refused({ path: ['properties', 'tags'], op: 'insert', value: 'x' }), /set or delete/);
  assert.match(refused({ path: ['properties', 'tags', 'deep'], op: 'set', value: 'x' }), /properties\[\.<name>\]/);
  refused({ path: ['properties', 'tags'], op: 'set', value: 'x' }, { path: ['properties', 'more'], op: 'set', value: null });
});

test('a send form hears the properties, and the original that the text names', async t => {
  const root = doc(t, '# 指南\n\n原文：[A guide](https://example.com/guide) · 作者：Ada\n\n正文。\n');
  assert.deepEqual((await facts(root)).properties, { 'source-url': 'https://example.com/guide', 'source-title': 'A guide' });
  patch(root, { path: ['properties', 'tags'], op: 'set', value: ['one', 'two'] });
  assert.deepEqual((await facts(root)).properties, { 'source-url': 'https://example.com/guide', 'source-title': 'A guide', tags: 'one, two' });
  patch(root, { path: ['properties', 'source-url'], op: 'set', value: 'https://example.com/other' });
  assert.deepEqual((await facts(root)).properties, { tags: 'one, two', 'source-url': 'https://example.com/other' });
  assert.equal('properties' in (await facts(doc(t))), false, 'nothing to say');
});

test('the front matter of a Markdown file comes along into a new doc, not into one that is there', async t => {
  const root = folder(t);
  const file = join(folder(t), 'post.md');
  writeFileSync(file, '---\ntitle: Named in front\ntags: [one, two]\nsource:\n  url: https://example.com/guide\ndraft: true\n---\n\n# A guide\n\nWords.\n');
  const bring = (into: string) => importIntoFolder({ root: into, owner }, { file, bytes: readFileSync(file) });
  await bring(root);
  assert.equal(DocStore.open(docDirOf(root)).manifest.name, 'Named in front');
  assert.deepEqual(kept(root), { tags: ['one', 'two'], 'source-url': 'https://example.com/guide', draft: 'true' });
  assert.equal((await facts(root)).digest, 'Words.', 'it is no text of the doc');
  const other = doc(t);
  await bring(other);
  assert.equal(DocStore.open(docDirOf(other)).tabIds().length, 2);
  assert.equal(kept(other), undefined);
});
