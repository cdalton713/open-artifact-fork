import assert from 'node:assert/strict';
import { test } from 'node:test';
import { languageDirection } from '../src/editor-language.ts';

test('a language reads from right to left by its script, not by its code', () => {
  for (const tag of ['ar', 'he', 'fa-IR', 'ur', 'ckb', 'yi', 'dv', 'syr', 'nqo', 'ff-Adlm', 'rhg', 'ku-Yezi', 'men-Mend', 'pa-PK', 'phn-Phnx']) {
    assert.equal(languageDirection(tag), 'rtl', tag);
  }
  for (const tag of ['en', 'ff', 'ku', 'pa', 'ja-JP', 'hi-IN', 'zh-Hant', 'mn-Mong', 'az-AZ']) {
    assert.equal(languageDirection(tag), 'ltr', tag);
  }
});
