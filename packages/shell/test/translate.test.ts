import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  TRANSLATE_START, afterProbe, baseLanguage, downloadPercent, progressPercent, translatableTexts, translateButton, translateFailure, translatorNotReady,
  type TranslateView,
} from '../src/shell/model.ts';

const view = (patch: Partial<TranslateView>): TranslateView => ({ ...TRANSLATE_START, ...patch });

describe('page translation in the bar', () => {
  it('offers Translate only for a page that can be translated out of another language', () => {
    assert.equal(translateButton(view({ lang: 'fr', usable: false }), 'en-US'), null);
    assert.equal(translateButton(view({ lang: null, usable: true }), 'en-US'), null);
    assert.equal(translateButton(view({ lang: 'en-GB', usable: true }), 'en-US'), null, 'the same base language');
    assert.deepEqual(translateButton(view({ lang: 'fr', usable: true }), 'en-US'), { kind: 'translate', retry: false });
    assert.deepEqual(translateButton(view({ lang: 'fr', usable: true, retry: true }), 'en-US'), { kind: 'translate', retry: true });
  });

  it('shows the download and the translation as they go, then Show original', () => {
    const fr = { lang: 'fr', usable: true };
    assert.deepEqual(translateButton(view({ ...fr, phase: 'downloading', download: 40 }), 'en'), { kind: 'busy', key: 'translateDownloading', percent: 40 });
    assert.deepEqual(translateButton(view({ ...fr, phase: 'downloading' }), 'en'), { kind: 'busy', key: 'translateDownloading', percent: null });
    assert.deepEqual(translateButton(view({ ...fr, phase: 'translating', progress: { done: 3, total: 4 } }), 'en'), { kind: 'busy', key: 'translateWorking', percent: 75 });
    assert.deepEqual(translateButton(view({ ...fr, phase: 'translated' }), 'en'), { kind: 'revert' });
  });

  it('takes a probe until the page said it can be translated, then only one saying it is in the viewer language', () => {
    let next = afterProbe(TRANSLATE_START, { state: 'idle', lang: 'fr', usable: true }, false, 'en');
    assert.deepEqual(next, { view: view({ lang: 'fr', usable: true }), settled: true });
    assert.equal(afterProbe(next!.view, { state: 'idle', lang: 'de', usable: true }, true, 'en'), null);
    assert.equal(afterProbe(view({ lang: 'fr', usable: true, phase: 'translating' }), { state: 'idle', lang: 'en', usable: false }, true, 'en'), null);
    next = afterProbe(next!.view, { state: 'idle', lang: 'en', usable: false }, true, 'en-US');
    assert.deepEqual(next, { view: view({ lang: 'en', usable: false }), settled: false });
    // A page translated already (it reloaded its module, not its words) shows as translated.
    assert.equal(afterProbe(TRANSLATE_START, { state: 'translated', lang: 'fr', usable: true }, false, 'en')!.view.phase, 'translated');
    // No language said: the last one known stays.
    assert.equal(afterProbe(view({ lang: 'fr' }), { state: 'idle', usable: false }, false, 'en')!.view.lang, 'fr');
  });

  it('names what failed, and counts a translator that is not ready yet', () => {
    assert.equal(translateFailure('engine-unavailable'), 'translateUnavailable');
    assert.equal(translateFailure('engine-timeout'), 'translateTooLong');
    assert.equal(translateFailure('no-output'), 'translateFailed');
    assert.equal(translatorNotReady('InvalidStateError'), true);
    assert.equal(translatorNotReady('engine-timeout'), false);
    assert.equal(translatorNotReady('NotAllowedError'), false);
  });

  it('reads percents and the texts it will translate', () => {
    assert.equal(baseLanguage('pt-BR'), 'pt');
    assert.equal(baseLanguage(null), '');
    assert.equal(progressPercent({ done: 1, total: 3 }), 33);
    assert.equal(progressPercent({ done: 5, total: 0 }), null);
    assert.equal(progressPercent({ done: 9, total: 4 }), 100);
    assert.equal(downloadPercent({ loaded: 0.42 }), 42);
    assert.equal(downloadPercent({ loaded: 30, total: 120 }), 25);
    assert.equal(downloadPercent({ loaded: 30 }), null);
    assert.equal(downloadPercent({}), null);
    assert.equal(translatableTexts(['a', 'b']), true);
    assert.equal(translatableTexts([]), false);
    assert.equal(translatableTexts(Array(33).fill('a')), false);
    assert.equal(translatableTexts(['a', 1]), false);
    assert.equal(translatableTexts(['x'.repeat(100_001)]), false);
  });
});
