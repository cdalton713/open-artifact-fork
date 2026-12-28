import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLanguageFollower, keepSaidLanguage } from '../src/lib/host-language.ts';
import { localeOf } from '../src/lib/i18n.ts';
import { chosenLanguage, keepLanguage, LANGUAGE_ATTRIBUTE, LANGUAGE_KEY, SAID_LANGUAGE_KEY, saidLanguage, viewerLanguage } from '../src/lib/language.ts';

/** A window of which only what the language is read from is there. */
const win = (marked: string | null, kept: string | null, browser = 'fr-FR') => ({
  document: { documentElement: { getAttribute: (name: string) => (name === LANGUAGE_ATTRIBUTE ? marked : null) } },
  localStorage: { getItem: (key: string) => (key === LANGUAGE_KEY ? kept : null) },
  navigator: { language: browser },
});

describe('the language of the pages', () => {
  it('is the one the daemon wrote on the page, else the one kept in this browser, else the browser’s own', () => {
    assert.equal(viewerLanguage(win('zh-CN', 'en')), 'zh-CN');
    assert.equal(viewerLanguage(win(null, 'pt-BR')), 'pt-BR');
    assert.equal(viewerLanguage(win(null, null)), 'fr-FR');
    assert.equal(viewerLanguage({}), 'en');
    assert.equal(chosenLanguage(win(null, null)), null);
  });

  it('keeps a site’s choice in this browser, and forgets it', () => {
    const kept = new Map<string, string>();
    const browser = { localStorage: { setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) } };
    keepLanguage('zh-CN', browser);
    assert.deepEqual([...kept], [[LANGUAGE_KEY, 'zh-CN']]);
    keepLanguage(null, browser);
    assert.equal(kept.size, 0);
  });

  it('takes no value the pages have no words for, and survives storage that throws', () => {
    assert.equal(chosenLanguage(win('fr', 'xx')), null);
    const blocked = { ...win(null, null), localStorage: { getItem: () => { throw new Error('blocked'); } } };
    assert.equal(chosenLanguage(blocked), null);
    assert.equal(viewerLanguage(blocked), 'fr-FR');
  });

  it('is the one the address names before all of them, a language the pages have no words for too', () => {
    const at = (search: string, marked: string | null = 'pt-BR') => ({ ...win(marked, null), location: { search } });
    assert.equal(viewerLanguage(at('?lang=zh-Hans')), 'zh-Hans');
    assert.equal(viewerLanguage(at('?toolbar=0&lang=ja_JP')), 'ja-JP', 'as an app may write it');
    assert.equal(localeOf(viewerLanguage(at('?lang=ja'))), 'en', 'no words for it: English, as in a browser in that language');
    for (const no of ['', '?lang=', '?lang=%3Cb%3E', '?lang=x']) assert.equal(viewerLanguage(at(no)), 'pt-BR', no);
  });

  it('lands on Chinese, Portuguese and Korean however an app names them', () => {
    for (const tag of ['zh', 'zh-Hans', 'zh-Hant', 'zh-Hant-TW', 'zh-CN']) assert.equal(localeOf(tag), 'zh-CN', tag);
    for (const tag of ['pt', 'pt-BR', 'pt-PT']) assert.equal(localeOf(tag), 'pt-BR', tag);
    assert.equal(localeOf('ko-KR'), 'ko');
    for (const tag of ['de', 'tr', 'vi', 'nl', 'it', 'ru', 'pl']) assert.equal(localeOf(tag), 'en', tag);
  });
});

describe('the language an app says for the pages it shows', () => {
  const session = () => {
    const kept = new Map<string, string>();
    return { kept, sessionStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) } };
  };

  it('is kept for the pages this view goes on to, and the address still wins', () => {
    const { kept, sessionStorage } = session();
    kept.set(SAID_LANGUAGE_KEY, 'ja');
    assert.equal(saidLanguage({ ...win('zh-CN', null), sessionStorage }), 'ja');
    assert.equal(viewerLanguage({ ...win('zh-CN', null), sessionStorage }), 'ja');
    assert.equal(viewerLanguage({ ...win('zh-CN', null), sessionStorage, location: { search: '?lang=ko' } }), 'ko');
    const blocked = { ...win('zh-CN', null), get sessionStorage(): never { throw new Error('blocked'); } };
    assert.equal(viewerLanguage(blocked), 'zh-CN');
  });

  it('is taken from the address only where an app shows the page: never in a tab of the browser, nor inside another artifact', () => {
    const origin = 'http://127.0.0.1:4800';
    const from = (search: string, framed: boolean, ancestors: string[] = []) => {
      const { kept, sessionStorage } = session();
      const self: Record<string, unknown> = { sessionStorage, location: { search, origin, ancestorOrigins: ancestors } };
      self.parent = framed ? {} : self;
      keepSaidLanguage(self);
      return kept.get(SAID_LANGUAGE_KEY) ?? null;
    };
    assert.equal(from('?lang=zh_Hans', true, ['app://myagent']), 'zh-Hans');
    assert.equal(from('?lang=zh-Hans&oa_view=abc', false), 'zh-Hans', 'a view an app opened by itself');
    assert.equal(from('?lang=zh-Hans', false), null, 'an ordinary tab');
    assert.equal(from('?lang=zh-Hans', true, ['http://127.0.0.1:5000', origin]), null, 'inside another artifact');
    assert.equal(from('?lang=zh-Hans&open_artifacts_embed=1', true), null, 'an embed, where the browser names no ancestors');
    assert.equal(from('?lang=zh-Hans&open_artifacts_card=read', true), null);
    assert.equal(from('', true, ['app://myagent']), null);
  });

  /** A follower on a page that was shown in `told`, with what it kept and loaded. */
  const follower = (told: string) => {
    const seen = { kept: [] as string[], loaded: [] as string[], free: true, listeners: new Set<() => void>() };
    const follow = createLanguageFollower({
      told,
      keep: (language) => void seen.kept.push(language),
      free: () => seen.free,
      onChange: (listener) => {
        seen.listeners.add(listener);
        return () => void seen.listeners.delete(listener);
      },
      load: (language) => void seen.loaded.push(language),
    });
    const change = (free: boolean) => {
      seen.free = free;
      for (const listener of [...seen.listeners]) listener();
    };
    return { seen, follow, change };
  };

  it('loads the page in the app’s language, and leaves a page that speaks it already', () => {
    const { seen, follow } = follower('en-US');
    follow('zh-Hans');
    assert.deepEqual(seen.loaded, ['zh-Hans']);
    const same = follower('zh-CN');
    same.follow('zh-Hans');
    assert.deepEqual(same.seen.loaded, [], 'another name of the same language');
    assert.deepEqual(same.seen.kept, ['zh-Hans'], 'the next page of this view follows it');
    same.follow('zh-Hant');
    assert.deepEqual(same.seen.loaded, ['zh-Hant']);
    const quiet = follower('en');
    quiet.follow(undefined);
    assert.deepEqual([quiet.seen.kept, quiet.seen.loaded], [[], []], 'an app that says none has no opinion');
  });

  it('waits until nothing would be lost, and goes by what the app said last', () => {
    const { seen, follow, change } = follower('en');
    seen.free = false;
    follow('ja');
    follow('ko');
    change(false);
    assert.deepEqual(seen.loaded, []);
    change(true);
    assert.deepEqual(seen.loaded, ['ko'], 'once, in the last one');
    assert.equal(seen.listeners.size, 0);

    const back = follower('en');
    back.seen.free = false;
    back.follow('ja');
    back.follow('en-US');
    back.change(true);
    assert.deepEqual(back.seen.loaded, [], 'switched back before it was saved: nothing to load');
  });
});
