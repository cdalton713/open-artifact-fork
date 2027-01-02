import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { languageDirection } from '../src/editor-language.ts';

describe('which way a language is written', () => {
  it('reads right to left for a right-to-left script, named or implied by the language', () => {
    for (const tag of ['ar', 'he-IL', 'fa', 'ur-PK', 'dv', 'nqo', 'ks-Arab', 'und-Yezi', 'und-Phnx', 'und-Sogd', 'und-Khar', 'und-Mend']) assert.equal(languageDirection(tag), 'rtl', tag);
  });

  it('reads left to right otherwise', () => {
    for (const tag of ['en', 'ja-JP', 'zh-Hant', 'hi', 'yo', 'az', 'pa-Guru', 'und-Runr', 'und-Ital']) assert.equal(languageDirection(tag), 'ltr', tag);
  });
});
