import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { saveFailureNotice } from '../src/files/save-failure.ts';

const failure = (code: string, message = 'nope'): Error => Object.assign(new Error(message), { code });

describe('what a failed download says', () => {
  it('says nothing when the viewer called it off', () => {
    assert.equal(saveFailureNotice(failure('declined')), null);
    assert.equal(saveFailureNotice(new DOMException('stop', 'AbortError')), null);
    assert.equal(saveFailureNotice({ name: 'AbortError' }), null);
    assert.equal(saveFailureNotice(failure('aborted')), null);
  });

  it('tells a viewer without the right that downloads are not theirs', () => {
    for (const code of ['not_writer', 'not_granted', 'withheld', 'capability_disabled', 'capability_removed']) {
      assert.deepEqual(saveFailureNotice(failure(code)), { title: 'Downloads aren\u2019t available to you for this artifact.' });
    }
  });

  it('asks for a short wait after too many saves, without the host message', () => {
    assert.deepEqual(saveFailureNotice(failure('rate_limited', 'slow down')), { title: 'The save didn\u2019t go through. Try Download again now or in a minute', type: 'error' });
  });

  it('names a file that is too large', () => {
    assert.deepEqual(saveFailureNotice(new Error('The file is too large')), { title: 'This file is too large to download here', type: 'error' });
    assert.deepEqual(saveFailureNotice(failure('too_large')), { title: 'This file is too large to download here', type: 'error' });
  });

  it('explains an unavailable host without exposing the transport error', () => {
    assert.deepEqual(saveFailureNotice(failure('host_unavailable')), { title: 'This app can\u2019t save files.', type: 'error' });
  });

  it('reports a blocked file type and distinguishes types the host has yet to enable', () => {
    for (const code of ['rejected_extension', 'extension_not_enabled']) {
      const ending = code === 'rejected_extension' ? '' : ' yet';
      const notice = (name: string) => saveFailureNotice(failure(code), name);
      for (const name of ['.secret', 'credits', 'credits...']) {
        assert.deepEqual(notice(name), { title: 'Files with no extension can\u2019t be downloaded here' + ending, type: 'error' });
      }
      assert.equal(notice('cover.PDF.\u200e ')?.title, 'Files ending in .pdf can\u2019t be downloaded here' + ending);
      assert.equal(notice('mark.abcDEFghiJK')?.title, 'Files ending in .abcdefghijk can\u2019t be downloaded here' + ending);
      assert.equal(notice('mark.abcDEFghiJKL')?.title, 'Files of this kind can\u2019t be downloaded here' + ending);
    }
  });

  it('carries the message of any other failure', () => {
    assert.deepEqual(saveFailureNotice(new Error('disk full')), { title: 'The save didn\u2019t go through. Try Download again', description: 'disk full', type: 'error' });
    assert.equal(saveFailureNotice('offline')?.description, 'offline');
  });
});
