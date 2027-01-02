import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { schema } from '../src/editor/schema.ts';
import { cjkScript, scriptAttributes, squareScript } from '../src/editor/script.ts';

const docOf = (text: string) => schema.nodes.doc!.create(null, schema.nodes.paragraph!.create(null, text ? schema.text(text) : null));

describe('CJK script detection for typography', () => {
  it('classifies Chinese, mixed Chinese-English, Japanese, Korean, and Latin documents', () => {
    const zh = docOf('在数字产品里，哪怕AI已经能直接渲染3D场景，文字依然承担95%的信息传递。');
    assert.equal(squareScript(zh), true);
    assert.equal(cjkScript(zh), 'zh');
    assert.deepEqual(scriptAttributes(zh), { 'data-script': 'cjk', 'data-cjk': 'zh' });

    const ja = docOf('新しいAIの機能をテストする設計ドキュメントです。');
    assert.equal(cjkScript(ja), 'ja');
    assert.deepEqual(scriptAttributes(ja), { 'data-script': 'cjk', 'data-cjk': 'ja' });

    const ko = docOf('문서 타이포그래피와 가독성을 개선하는 작업입니다.');
    assert.equal(cjkScript(ko), 'ko');
    assert.deepEqual(scriptAttributes(ko), { 'data-script': 'cjk', 'data-cjk': 'ko' });

    const en = docOf('Typography gives the page structure before the reader reads a single word.');
    assert.equal(squareScript(en), false);
    assert.equal(cjkScript(en), null);
    assert.deepEqual(scriptAttributes(en), {});
  });
});
