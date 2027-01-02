import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { contradictsLanguage, inferTextLanguage, pdfLanguage } from '../src/pdf-language.ts';

const chinese = '这个季度我们把订单处理时间缩短了一半，客户满意度也随之上升。';
const japanese = '今期は注文の処理時間を半分に短縮し、お客様の満足度も上がりました。';
const korean = '이번 분기에는 주문 처리 시간을 절반으로 줄였습니다.';
const french = 'Les résultats sont dans le rapport que nous avons préparé pour vous avec les chiffres du mois.';
const english = 'The figures for this month are in the report that we have prepared for you and your team.';
const german = 'Die Zahlen für den Monat sind in dem Bericht, den wir auch für Sie mit dem Team erstellt haben.';

describe('the language a PDF declares', () => {
  it('keeps a declaration the text bears out', () => {
    assert.equal(pdfLanguage({ declared: ['zh-CN'], text: chinese }), 'zh-CN');
    assert.equal(pdfLanguage({ declared: ['en-GB', 'en-US'], text: english }), 'en-GB');
  });

  it('believes the text over `en`', () => {
    assert.equal(pdfLanguage({ declared: ['en'], text: french }), 'fr');
    assert.equal(pdfLanguage({ declared: ['en'], text: japanese }), 'ja');
  });

  it('drops a declaration written in another script', () => {
    assert.equal(pdfLanguage({ declared: ['fr'], text: chinese }), 'zh');
    assert.equal(pdfLanguage({ declared: ['zh'], text: french }), 'fr');
  });

  it('keeps a declaration other than `en` that shares the script of the text', () => {
    assert.equal(pdfLanguage({ declared: ['de'], text: french }), 'de');
  });

  it('reads the whole text when the pages disagree', () => {
    assert.equal(pdfLanguage({ declared: ['fr', 'de'], text: german }), 'de');
    assert.equal(pdfLanguage({ declared: ['fr', 'de'], text: 'Q3 1500', uiLanguage: 'fr' }), 'und');
  });

  it('falls back on the interface language for text too short to tell', () => {
    assert.equal(pdfLanguage({ declared: [], text: '1 2 3 45' }), 'und');
    assert.equal(pdfLanguage({ declared: [''], text: '1 2 3 45', uiLanguage: 'zh-hant-TW' }), 'zh-Hant');
    assert.equal(pdfLanguage({ declared: ['und'], text: chinese, uiLanguage: 'en-US' }), 'zh');
  });

  it('is unknown when the script does not fit the interface language', () => {
    assert.equal(pdfLanguage({ declared: [], text: 'Квартальный отчёт о продажах', uiLanguage: 'en-US' }), 'und');
  });
});

describe('the language read from text', () => {
  it('tells the scripts apart', () => {
    assert.equal(inferTextLanguage(korean), 'ko');
    assert.equal(inferTextLanguage('Η αναφορά είναι έτοιμη για την ομάδα μας'), 'el');
    assert.equal(inferTextLanguage('הדוח מוכן לצוות שלנו היום'), 'he');
  });

  it('needs five common words and twice those of the next language', () => {
    assert.equal(inferTextLanguage(english), 'en');
    assert.equal(inferTextLanguage('Revenue Margin Churn Forecast'), 'und');
  });
});

describe('a declaration the text contradicts', () => {
  it('is one of the languages with common words, and the text reads as another', () => {
    assert.equal(contradictsLanguage(french, 'fr-FR'), false);
    assert.equal(contradictsLanguage(french, 'de'), true);
    assert.equal(contradictsLanguage('Q3 1500', 'de'), false);
  });

  it('is a language without a word list, and the text is full of the common words of another', () => {
    assert.equal(contradictsLanguage(english, 'sv'), true);
    assert.equal(contradictsLanguage(german, 'pl'), true);
  });

  it('is kept for the languages close to those with a list, English aside', () => {
    assert.equal(contradictsLanguage(german, 'nb'), false);
    assert.equal(contradictsLanguage(english, 'nb'), true);
  });
});
