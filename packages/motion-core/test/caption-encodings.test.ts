import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeCaptionFile, legacyCaptionEncoding, looksMisread } from '../src/index.ts';

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values);
const latin1 = (text: string): Uint8Array => new Uint8Array([...text].map((char) => char.charCodeAt(0)));

test('an older caption file reads in the code page of the page\u2019s language', () => {
  assert.equal(decodeCaptionFile(bytes(0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2), ['ru-RU', 'en']), 'Привет');
  assert.equal(decodeCaptionFile(bytes(0x82, 0xb1, 0x82, 0xf1, 0x82, 0xc9, 0x82, 0xbf, 0x82, 0xcd), ['ja-JP']), 'こんにちは');
});

test('Western text is not read as ideographs, and UTF-8 and byte-order marks come first', () => {
  assert.equal(decodeCaptionFile(latin1('café crème'), ['ja']), 'café crème');
  assert.equal(decodeCaptionFile(new TextEncoder().encode('été'), ['ru']), 'été');
  assert.equal(decodeCaptionFile(bytes(0xff, 0xfe, 0x41, 0x00), ['ja']), 'A');
  assert.equal(decodeCaptionFile(latin1('naïve')), 'naïve');
});

test('the older encoding goes by the first two parts of the language, then the first', () => {
  assert.equal(legacyCaptionEncoding('zh-TW'), 'big5');
  assert.equal(legacyCaptionEncoding('zh_Hant_HK'), 'big5');
  assert.equal(legacyCaptionEncoding('zh-CN'), 'gb18030');
  assert.equal(legacyCaptionEncoding('pl-PL'), 'windows-1250');
  assert.equal(legacyCaptionEncoding('en-US'), null);
  assert.equal(legacyCaptionEncoding(undefined), null);
  assert.equal(looksMisread('caf鴻'), true);
  assert.equal(looksMisread('こんにちは AI'), false);
});
