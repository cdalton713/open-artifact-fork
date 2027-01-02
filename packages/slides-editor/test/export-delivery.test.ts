/** Saving a finished export: through the host or the browser, and what becomes of a file the host refuses. */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { DOWNLOADS_WITHHELD_MESSAGE, useExportDelivery } from '@openartifactsai/editor-kit';
import { ArtifactError, type DownloadsCapability } from '@openartifactsai/runtime';
import { deliver, keepUndelivered, withheldNotice, type Undelivered } from '../src/services/export/delivery.ts';
import { savesThroughHost } from '../src/services/export/files.ts';

const NAME = 'Plan.pdf';
const MB = 1024 * 1024;
const file = new Blob(['%PDF']);

// The "Export ready" dialog weighs whether the person is typing: here they are not.
Object.assign(globalThis, { document: { hasFocus: () => false } });

const refusing = (code: string): DownloadsCapability => ({ save: () => Promise.reject(Object.assign(new Error('refused'), { code })) });

async function refused(code: string): Promise<Undelivered> {
  const answer = await deliver(NAME, file, refusing(code));
  assert.ok('refusal' in answer);
  return keepUndelivered(NAME, file, answer.refusal);
}

const waitingFiles = (): string[] => useExportDelivery.getState().files.map((each) => `${each.name} ${each.refusal}`);

describe('delivering an export', () => {
  beforeEach(() => useExportDelivery.setState({ files: [], open: false, last: null, hostRefused: false, deferred: false }));

  it('keeps a refused file in the dialog and says why', async () => {
    assert.deepEqual(await refused('rate_limited'), { outcome: 'waiting', reason: 'The save didn\u2019t go through. Try Download again now or in a minute' });
    assert.deepEqual(waitingFiles(), ['Plan.pdf rate_limited']);
    assert.equal(useExportDelivery.getState().open, true);
    assert.deepEqual(await refused('too_large'), { outcome: 'waiting', reason: 'This file is too large to download here' });
    assert.deepEqual(await refused('rejected_extension'), { outcome: 'waiting', reason: 'Files ending in .pdf can\u2019t be downloaded here' });
    assert.deepEqual(waitingFiles(), ['Plan.pdf rejected_extension']);
  });

  it('says nothing of a save given up, and only that downloads are withheld', async () => {
    assert.deepEqual(await refused('declined'), { outcome: 'cancelled' });
    assert.deepEqual(await refused('not_granted'), { outcome: 'withheld', message: DOWNLOADS_WITHHELD_MESSAGE });
    assert.deepEqual(waitingFiles(), []);
    assert.equal(withheldNotice(new ArtifactError('not_writer', 'No.')), DOWNLOADS_WITHHELD_MESSAGE);
    assert.equal(withheldNotice(new Error('No.')), undefined);
  });

  it('gives no browser download to someone who may not download, whatever the size', async () => {
    const asked: string[] = [];
    const withheld: DownloadsCapability = {
      allowed: false,
      save: ({ name }) => {
        asked.push(name);
        return Promise.resolve({});
      },
    };
    assert.deepEqual(await deliver(NAME, new Blob([new Uint8Array(17 * MB)]), withheld), { refusal: 'withheld' });
    assert.deepEqual(asked, []);
  });

  it('sends a file through the host up to its limit, and any size through one that saves in the browser', async () => {
    const saver: DownloadsCapability = { save: () => Promise.resolve({ savedTo: '~/Downloads/Plan.pdf' }) };
    assert.deepEqual(await deliver(NAME, file, saver), { saved: { to: 'host', savedTo: '~/Downloads/Plan.pdf' } });
    assert.equal(savesThroughHost(16 * MB, saver), true);
    assert.equal(savesThroughHost(16 * MB + 1, saver), false);
    assert.equal(savesThroughHost(17 * MB, { browser: true }), true);
    assert.equal(savesThroughHost(1, null), false);
  });
});
