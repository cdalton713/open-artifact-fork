import assert from 'node:assert/strict';
import { it } from 'node:test';
import { ShellNoAnswerError } from '@openartifactsai/runtime';
import { linkNotCopied } from '../src/selbar/copy-link.ts';

it('a link that was not copied says what to do about it', () => {
  const again = 'Couldn’t copy the link. Try again in a moment.';
  const refresh = 'Couldn’t copy the link. Refresh the page, then try again.';
  assert.equal(linkNotCopied(new DOMException('no', 'NotAllowedError')), again);
  assert.equal(linkNotCopied(new Error('refused')), again);
  assert.equal(linkNotCopied(undefined), again);
  assert.equal(linkNotCopied(new ShellNoAnswerError()), refresh, 'the page around this one did not answer');
  const page: { clipboard?: Clipboard } = {};
  const noClipboard = (() => {
    try {
      void page.clipboard!.writeText('');
    } catch (error) {
      return error;
    }
  })();
  assert.equal(linkNotCopied(noClipboard), refresh, 'there is no clipboard to write to');
});
