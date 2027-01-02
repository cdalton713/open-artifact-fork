import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Dataset } from '@openartifactsai/data-core';
import { answersNotice, askAboutFailures, getNoticeAction } from '../src/data/notice-actions.ts';
import type { SourcesFailureNotice } from '../src/data/status.ts';

const source = (id: string): Dataset => ({ id, title: id }) as unknown as Dataset;
const [east, west] = [source('east'), source('west')] as const;
const both = [east, west];
const here = { canAsk: true, canOpenSources: true };

describe('the action of the dashboard\u2019s source notice', () => {
  it('offers to ask for Sheet access in a notice that offers nothing else', () => {
    const notice: SourcesFailureNotice = { text: 'No access.', quiet: true, sheetUrl: 'https://example.com/b/7' };
    assert.equal(getNoticeAction(notice, here), 'requestAccess');
    assert.equal(getNoticeAction({ ...notice, fix: { connector: 'files', fix: 'allow' } }, here), 'fix');
  });

  it('otherwise asks, retries or opens the sources', () => {
    const notice: SourcesFailureNotice = { text: '', failed: both, ask: both };
    assert.equal(getNoticeAction(notice, here), 'ask');
    assert.equal(getNoticeAction(notice, { ...here, canAsk: false }), 'retry');
    assert.equal(getNoticeAction({ text: 'Waiting.' }, here), 'sources');
    assert.equal(getNoticeAction({ text: 'Waiting.' }, { ...here, canOpenSources: false }), null);
    assert.equal(getNoticeAction({ text: 'Declined.', quiet: true }, here), null);
  });
});

describe('asking why sources failed', () => {
  const notice: SourcesFailureNotice = { text: '2 sources didn\u2019t load.', failed: both, ask: [east] };

  it('answers the notice when it asks about its own question or every source it names', () => {
    assert.equal(answersNotice(notice, notice.ask ?? []), true);
    assert.equal(answersNotice(notice, [west, source('east')]), true);
    assert.equal(answersNotice(notice, [west]), false);
    assert.equal(answersNotice({ text: 'Declined.' }, [east]), false);
  });

  it('closes the notice once the request went out, and leaves it when it didn\u2019t', async () => {
    const closed: SourcesFailureNotice[] = [];
    const close = (answered: SourcesFailureNotice): void => void closed.push(answered);
    await askAboutFailures(async () => false, notice, both, close);
    await askAboutFailures(async () => true, notice, [west], close);
    await askAboutFailures(async () => true, null, both, close);
    assert.deepEqual(closed, []);
    await askAboutFailures(async () => true, notice, both, close);
    assert.deepEqual(closed, [notice]);
  });
});
