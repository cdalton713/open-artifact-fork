/** Edits made apart that met others' in one place: whose those are, and what is said of them. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type DocState, parseMarkdown } from '@openartifactsai/docs-core';
import type { DocVersion } from '@openartifactsai/runtime/doc-api';
import { type MergeNotice, mergeWords, quotedWords } from '../src/offline/merge-words.ts';
import { type Sought, type TabPast, writersOf } from '../src/offline/writers.ts';

const tab = (...lines: Array<string | null>): DocState => ({
  rev: 1,
  blocks: lines.flatMap((line, index) => (line === null ? [] : parseMarkdown(line, { take: (at => () => `b${index}.${++at}`)(0) }))),
});
const by = (rev: number, who: Partial<DocVersion>): DocVersion => ({ rev, by: 'human', at: '', ...who });
function past(versions: DocVersion[], docs: Record<number, DocState> = {}): TabPast & { reads: number[] } {
  const reads: number[] = [];
  return { reads, me: 'me', versions: async () => versions, read: async rev => (reads.push(rev), docs[rev]!) };
}

describe('who wrote the other version', () => {
  const block = (line: number) => tab('x', 'x', 'x').blocks[line]!.id;
  const fee: Sought = { kind: 'words', block: block(0), theirs: '120' };
  const gone: Sought = { kind: 'line', block: block(1), theirs: '' };

  it('is the only one who wrote since, without reading their versions', async () => {
    const one = past([by(9, { user: 'ana', name: 'Ana' }), by(7, { user: 'ana', name: 'Ana' }), by(4, { user: 'bo', name: 'Bo' })]);
    assert.deepEqual(await writersOf([fee, gone], 4, one), [{ by: 'Ana' }, { by: 'Ana' }]);
    assert.deepEqual(one.reads, []);
    assert.deepEqual(await writersOf([fee], 4, past([by(5, { by: 'agent' })])), [{ by: 'Agent', agent: true }]);
  });

  it('is nobody when the viewer wrote it elsewhere, or no name is known', async () => {
    assert.deepEqual(await writersOf([fee], 4, past([by(5, { user: 'me', name: 'Me' })])), [{}]);
    assert.deepEqual(await writersOf([fee], 4, past([by(5, { user: 'who' })])), [{}]);
    assert.deepEqual(await writersOf([fee], 4, past([])), [{}]);
  });

  it('is the first after whose write the tab reads so, of several', async () => {
    const docs = { 5: tab('Fee 100', 'Two'), 6: tab('Fee 120', 'Two'), 7: tab('Fee 120', null) };
    const several = past([by(7, { user: 'cy', name: 'Cy' }), by(6, { by: 'agent' }), by(5, { user: 'ana', name: 'Ana' })], docs);
    assert.deepEqual(await writersOf([fee, gone, { ...fee, theirs: 'none' }], 4, several), [{ by: 'Agent', agent: true }, { by: 'Cy' }, {}]);
    assert.deepEqual(several.reads, [5, 6, 7]);
  });
});

describe('what is said of them', () => {
  const words = (over: object = {}): MergeNotice => ({ kind: 'words', tab: 't', block: 'b', suggestion: 's', ...over });
  const line = (over: object = {}): MergeNotice => ({ kind: 'line', tab: 't', block: 'b', suggestion: 's', ...over });
  const kept = (over: object = {}): MergeNotice => ({ kind: 'kept', tab: 't', block: 'b', text: 'The old\nwords', ...over });

  it('names who it was when it knows', () => {
    assert.equal(mergeWords([words({ by: 'Ana' })]), 'You and Ana edited the same text.');
    assert.equal(mergeWords([words()]), 'Your offline edit overlaps another edit.');
    assert.equal(mergeWords([line({ by: 'Ana' })]), 'Some text you edited offline is now a suggestion, because Ana removed it.');
    assert.equal(mergeWords([line()]), 'Some text you edited offline is now a suggestion, because it had been removed.');
    const aside: MergeNotice = { kind: 'aside', tab: 't', block: 'b' };
    assert.equal(mergeWords([{ ...aside, by: 'Ana' }]), 'What you typed offline was kept in its own paragraph. Ana replaced or deleted the text around it.');
    assert.equal(mergeWords([aside]), 'Someone else deleted the part you edited offline. What you typed is now in its own paragraph.');
    assert.equal(mergeWords([aside, words()]), 'Someone else deleted the part you edited offline. What you typed is now in its own paragraph. 1 more to check.');
    assert.equal(mergeWords([kept({ by: 'Ana' })]), 'Ana edited “The old words”, so it wasn’t deleted.');
    assert.equal(mergeWords([kept()]), '“The old words” had newer edits, so it wasn’t deleted.');
  });

  it('says what was joined and may not read right', () => {
    const rejected = (over: object = {}): MergeNotice => ({ kind: 'rejected', tab: 't', block: 'b', suggestion: 's', text: ' or 120', ...over });
    const suggested = (over: object = {}): MergeNotice => ({ kind: 'suggested', tab: 't', block: 'b', suggestion: 's', text: 'The old words.', ...over });
    const twice: MergeNotice = { kind: 'twice', tab: 't', block: 'b', text: 'Taxes are extra.' };
    const moved: MergeNotice = { kind: 'moved', tab: 't', block: 'b', text: 'The second sentence is long.' };
    assert.equal(mergeWords([rejected({ by: 'Ana' })]), 'Ana rejected “or 120” while you were offline. What you added to it is still suggested.');
    assert.equal(mergeWords([rejected()]), '“or 120” was rejected while you were offline. What you added to it is still suggested.');
    assert.equal(mergeWords([suggested({ by: 'Ana' })]), 'Ana suggested an addition to “The old words”, which you deleted.');
    assert.equal(mergeWords([suggested()]), 'There’s a suggestion on “The old words”, which you deleted.');
    assert.equal(mergeWords([twice]), 'Text you added offline is now in this doc twice.');
    assert.equal(quotedWords([twice]), '“Taxes are extra.”');
    assert.equal(mergeWords([moved]), 'A sentence you moved still has text that was deleted while you were offline. Check that it reads right.');
    assert.equal(quotedWords([moved]), '“The second sentence is long.”');
    assert.equal(quotedWords([rejected()]), '');
    assert.equal(mergeWords([twice, moved]), 'Text you added offline is now in this doc twice. 1 more to check.');
    assert.equal(quotedWords([twice, moved]), '');
  });

  it('finds who rejected or suggested it', async () => {
    const line = (...parts: Array<[string, string?]>): DocState => {
      const doc = tab(parts.map(([text]) => text).join(''));
      let at = 0;
      for (const [text, id] of parts) for (const item of doc.blocks[0]!.inline!.slice(at, (at += text.length))) if (id) item.suggest = { id, op: 'ins' };
      return doc;
    };
    const plain = line(['Fee 100']);
    const block = plain.blocks[0]!.id;
    const docs = { 5: line(['Fee 100'], [' or 120', 'sg_a']), 6: line(['Fee 100'], [' or 120', 'sg_a'], [' net', 'sg_b']), 7: line(['Fee 100'], [' net', 'sg_b']) };
    const several = past([by(7, { user: 'cy', name: 'Cy' }), by(6, { by: 'agent' }), by(5, { user: 'ana', name: 'Ana' })], docs);
    assert.deepEqual(await writersOf([{ kind: 'suggestion', block, theirs: 'sg_b' }], 4, several), [{ by: 'Agent', agent: true }]);
    assert.deepEqual(await writersOf([{ kind: 'decided', block, theirs: 'sg_a' }], 5, several), [{ by: 'Cy' }]);
  });

  it('counts the places when there are several', () => {
    assert.equal(mergeWords([words({ by: 'Ana' }), words({ by: 'Ana' })]), 'You and Ana edited the same text in 2 places.');
    assert.equal(mergeWords([words({ by: 'Ana' }), words({ by: 'Bo' })]), 'Your offline edits overlap other edits in 2 places.');
    assert.equal(mergeWords([words({ by: 'Ana' }), line(), kept()]), 'You and Ana edited the same text. 2 more to check.');
  });
});
