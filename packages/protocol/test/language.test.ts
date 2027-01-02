import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hostToShellOf, languageTagOf, sameLanguage, withLanguage } from '../src/index.ts';

describe('a language an app names', () => {
  it('is read in any spelling a system uses, and nothing else is one', () => {
    for (const [said, tag] of [['zh-Hans', 'zh-Hans'], ['zh_hans', 'zh-Hans'], ['pt_BR', 'pt-BR'], [' ko ', 'ko'], ['zh-Hant-TW', 'zh-Hant-TW'], ['es-419', 'es-419'], ['th-TH-u-ca-buddhist', 'th-TH']] as const) {
      assert.equal(languageTagOf(said), tag, said);
    }
    for (const no of [undefined, null, 7, '', 'x', 'und', 'C', 'english', 'zh Hans', '<b>', 'en_US.UTF-8', 'en-'.repeat(20), ['en']]) assert.equal(languageTagOf(no), undefined, String(no));
  });

  it('is the same language under another name, but not in another script or another region that both name', () => {
    for (const [a, b] of [['zh-CN', 'zh-Hans'], ['zh', 'zh-CN'], ['zh-TW', 'zh-Hant'], ['en', 'en-US'], ['en-GB', 'en'], ['ko', 'ko-KR']] as const) assert.equal(sameLanguage(a, b), true, `${a} ${b}`);
    for (const [a, b] of [['zh-Hans', 'zh-Hant'], ['zh-CN', 'zh-TW'], ['es-ES', 'es-419'], ['en', 'ja'], ['en', '<b>']] as const) assert.equal(sameLanguage(a, b), false, `${a} ${b}`);
  });

  it('goes on an address, over the one it has', () => {
    assert.equal(withLanguage('http://127.0.0.1:4800/a/art_1?toolbar=0&lang=en#slide-2', 'zh_Hans'), 'http://127.0.0.1:4800/a/art_1?toolbar=0&lang=zh-Hans#slide-2');
    assert.equal(withLanguage('http://127.0.0.1:4800/', null), 'http://127.0.0.1:4800/');
    assert.equal(withLanguage('/a/art_1', 'ko'), '/a/art_1');
  });

  it('comes with an app’s hello, in its usual spelling, and is left out when it is none', () => {
    const hello = (language: unknown) => hostToShellOf({ openArtifacts: 'host_hello', caps: {}, language });
    assert.deepEqual(hello('zh_Hans'), { openArtifacts: 'host_hello', caps: {}, language: 'zh-Hans' });
    for (const no of [undefined, null, 7, '<b>']) assert.deepEqual(hello(no), { openArtifacts: 'host_hello', caps: {} });
  });
});
