/** References to a key kept in the operating system's key store, and what lists show of a key. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isKeyReference, keyHintOf, parseKeyReference } from '../src/index.ts';

test('a reference names a key and is told from one, also in a form this version cannot read', () => {
  assert.deepEqual(parseKeyReference('oskey:00ff#wxyz'), { scheme: 'oskey', body: '00ff', hint: 'wxyz' });
  assert.deepEqual(parseKeyReference('dpapi:AQAB+/=='), { scheme: 'dpapi', body: 'AQAB+/==' });
  assert.equal(parseKeyReference('oskey:a b'), null);
  assert.ok(isKeyReference('oskey:a b') && isKeyReference('oskey:'));
  for (const key of ['sk-abc', '${MY_KEY}', 'my-oskey:1', '']) assert.ok(!isKeyReference(key));
});

test('the last four characters show for a long key only, and a reference shows the ones it was given', () => {
  assert.equal(keyHintOf('sk-0123456789'), '6789');
  assert.equal(keyHintOf('short-key12'), undefined);
  assert.equal(keyHintOf('oskey:00ff#wxyz'), 'wxyz');
  assert.equal(keyHintOf('oskey:00ff00ff00ff00ff'), undefined);
});
