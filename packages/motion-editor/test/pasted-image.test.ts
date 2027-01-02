import assert from 'node:assert/strict';
import { test } from 'node:test';
import { automaticFileLabel, pastedImageText } from '../src/clips/media-kinds.ts';

test('pasted image descriptions use meaningful labels, not file picker defaults or links', () => {
  assert.deepEqual(['IMG_0123.png', 'My Photo.jpg', 'WhatsApp Image (3).png', 'Screen Shot 3 at 12.40 PM'].map(automaticFileLabel), [true, false, true, true]);
  assert.equal(pastedImageText('', '<img data-oa-photo alt="Dropped IMG_0123.png">'), '');
  assert.equal(pastedImageText('', '<img alt="Rail &amp; water">'), 'Rail & water');
  assert.equal(pastedImageText('https://example.org', '<img>'), '');
  assert.equal(pastedImageText('At the station', '<img data-oa-photo alt="Photo">'), 'At the station');
  assert.equal(pastedImageText('Ignored', '<p>Not an image</p>'), '');
});
