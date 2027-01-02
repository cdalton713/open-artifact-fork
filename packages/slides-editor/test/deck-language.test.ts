import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emptySlide, type Slide, type SlideNode, type TextNode } from '@openartifactsai/slides-core';

import { declaredLanguage, deckLanguage } from '../src/services/export/deck-language.ts';

const FRENCH = 'Les r\u00e9sultats sont dans le rapport que nous avons pr\u00e9par\u00e9 pour vous avec les chiffres du mois.';
const GERMAN = 'Die Zahlen f\u00fcr den Monat sind in dem Bericht, den wir auch f\u00fcr Sie mit dem Team erstellt haben.';
const CHINESE = '\u8fd9\u4e2a\u5b63\u5ea6\u6211\u4eec\u628a\u8ba2\u5355\u5904\u7406\u65f6\u95f4\u7f29\u77ed\u4e86\u4e00\u534a\uff0c\u5ba2\u6237\u6ee1\u610f\u5ea6\u4e5f\u968f\u4e4b\u4e0a\u5347\u3002';

const words = (text: string, lang?: string): TextNode => ({ kind: 'text', tag: 'p', style: {}, runs: [{ text }], ...(lang ? { lang } : {}) });
const slide = (lang: string | undefined, ...children: SlideNode[]): Slide => ({ ...emptySlide('s'), ...(lang ? { lang } : {}), children });

describe('the language of a deck in a PDF', () => {
  it('is the one the slides declare, in full', () => {
    assert.equal(deckLanguage([slide('fr-FR', words(FRENCH))], FRENCH, 'en-US'), 'fr-FR');
  });

  it('is read from the text where the slides only say English', () => {
    assert.equal(deckLanguage([slide('en', words(CHINESE))], CHINESE, 'en-US'), 'zh');
    assert.equal(declaredLanguage([slide('en', words(CHINESE))]), undefined);
  });

  it('is the one more than half of the text is in', () => {
    const slides = [slide('de', words(GERMAN)), slide('de', words(GERMAN)), slide('de', words(GERMAN)), slide('fr', words(FRENCH))];
    assert.equal(deckLanguage(slides, [GERMAN, GERMAN, GERMAN, FRENCH].join('\n'), 'en-US'), 'de');
    assert.equal(declaredLanguage([slide('de', words('eins')), slide('fr', words('deux'))]), undefined);
  });

  it('counts a text by its own language before that of its slide', () => {
    const box: SlideNode = { kind: 'textbox', style: {}, blocks: [words('Guten Tag zusammen', 'de-AT'), words('ja', 'de-DE')] };
    assert.equal(declaredLanguage([slide('fr', words('Oui'), { kind: 'box', style: {}, children: [box] })]), 'de-AT');
  });

  it('gives text without a language a say', () => {
    assert.equal(declaredLanguage([slide(undefined, words('Something long enough')), slide('sv', words('Hej'))]), undefined);
  });

  it('drops a declaration the words contradict', () => {
    assert.equal(deckLanguage([slide('pl', words(GERMAN))], GERMAN, 'en-US'), 'de');
  });

  it('does not guess from a pair of names', () => {
    assert.equal(deckLanguage([slide(undefined, words('Alessandra Fioravanti, Teo Lindqvist'))], 'Alessandra Fioravanti\nTeo Lindqvist', undefined), 'und');
  });
});
