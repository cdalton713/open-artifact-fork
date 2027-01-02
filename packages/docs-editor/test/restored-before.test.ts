/** An edit made just before an earlier version was restored, which had no place in it. */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { DocHistoryResponse, DocVersion } from '@openartifactsai/runtime/doc-api';
import { droppedNotice, restoredBy } from '../src/saving/words.ts';
import { docToPage } from '../src/sync/page.ts';
import { onUnsavedWords } from '../src/sync/tab-sync.ts';
import { type DocServer, startDocServer, texts } from './harness.ts';

const SENTENCE = 'A change you made before you restored an earlier version was not applied.';

describe('an edit made before a restore', () => {
  let doc: DocServer;
  before(async () => {
    doc = await startDocServer('# Plan\n\nThe first line.');
  });
  after(() => doc.stop());

  it('is dropped with why, whether or not it added words', async () => {
    const heard: Array<{ words: string; since: number }> = [];
    const stop = onUnsavedWords((words, _tab, reason, since) => {
      assert.equal(reason, undefined);
      heard.push({ words, since });
    });
    const history = () => doc.post<DocHistoryResponse>('_api/doc/history', { tab: doc.tab });
    const b = await doc.open('page-b');
    const early = (await history()).rev;

    for (const change of ['words', 'none'] as const) {
      const longer = docToPage(b.sync.shadow);
      longer.content!.push({ type: 'paragraph', content: [{ type: 'text', text: 'A line the earlier version lacks.' }] });
      b.sync.editPage(longer);
      await doc.settle(b);
      const a = await doc.open('page-a', { frames: false });
      await doc.post('_api/doc/restore', { tab: doc.tab, rev: early });
      const page = docToPage(a.sync.shadow);
      const run = page.content!.at(-1)!.content![0]!;
      if (change === 'words') run.text += ' More of it.';
      else run.marks = [{ type: 'strong' }];
      a.sync.editPage(page);
      await doc.settle(a);
      const { versions } = await history();
      const me = versions.find(({ restoredFrom }) => restoredFrom !== undefined)?.user;
      assert.ok(me);
      const last = heard.at(-1);
      assert.ok(last, change);
      assert.equal(last.words, change === 'words' ? 'More of it.' : '');
      assert.equal(restoredBy(versions, me, last.since), true);
      assert.equal(restoredBy(versions, 'someone-else', last.since), false);
      assert.equal(restoredBy(versions, me, versions[0]!.rev), false);
      assert.deepEqual(texts(a.sync.shadow), ['Plan', 'The first line.']);
      await Promise.all([a.stop(), doc.settle(b)]);
    }
    assert.equal(heard.length, 2);
    stop();
    await b.stop();
  });

  it('is told as such', () => {
    assert.deepEqual(droppedNotice('', 'restored'), { title: 'Not saved', description: SENTENCE });
    assert.deepEqual(droppedNotice('More', 'restored', true), { title: 'Some words weren’t saved', description: `${SENTENCE} It’s kept at the top of the page.` });
    const versions: DocVersion[] = [{ rev: 4, by: 'human', user: 'me', at: '' }];
    assert.equal(restoredBy(versions, 'me', 1), false);
  });
});
