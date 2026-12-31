/** What a doc says of itself for a send (`properties.ts`): its own properties, front matter, and the line that names the original. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arePropertiesOf, creditedSource, frontMatterProperties, isPropertyName, isPropertyValue, parseMarkdown, sentProperties } from '../src/index.ts';

const blocks = (markdown: string) => {
  let next = 0;
  return parseMarkdown(markdown, { take: () => `s.${next++}` }, {}, { lenient: true });
};
const credit = (markdown: string) => creditedSource(blocks(markdown));
const URL_ = 'https://example.com/aurora';

test('the original is read from the line that names it with a link', () => {
  const both = { 'source-url': URL_, 'source-title': 'Chasing the Lights: a guide · part 1' };
  assert.deepEqual(credit(`# 追光\n\n原文：[Chasing the Lights: a guide · part 1](${URL_}) · 作者：[Ada](https://example.com/ada) · 发布日期：12 月 29 日\n\n正文。`), both);
  assert.deepEqual(credit(`# 追光\n\n> **原文**：[Chasing the Lights: a guide · part 1](${URL_}) · Example Workshop\n>\n> **作者**：Ada`), both, 'in a quote');
  assert.deepEqual(credit(`作者：[Ada](https://example.com/ada) · 原文：[Chasing the Lights: a guide · part 1](${URL_})`), both, 'after another part');
  assert.deepEqual(credit(`Original: [A guide](${URL_})`), { 'source-url': URL_, 'source-title': 'A guide' });
  assert.deepEqual(credit(`원문: [A guide](${URL_})`), { 'source-url': URL_, 'source-title': 'A guide' });
  assert.deepEqual(credit(`原文：《[A guide](${URL_})》`), { 'source-url': URL_, 'source-title': 'A guide' });
  assert.deepEqual(credit(`原文：A guide（[链接](${URL_})）`), { 'source-url': URL_, 'source-title': 'A guide' }, 'the title before the link');
  assert.deepEqual(credit(`原文链接：[${URL_}](${URL_})`), { 'source-url': URL_ }, 'an address is no title');
  assert.deepEqual(credit(`${'一段。\n\n'.repeat(20)}原文链接：${URL_}`), { 'source-url': URL_ }, 'at the end');
});

test('a line that names no original by a link says nothing', () => {
  for (const other of [
    '# 追光\n\n正文。',
    `我们来看原文：[A guide](${URL_})`,
    `数据来源：[A guide](${URL_})`,
    `The original: [A guide](${URL_})`,
    `原文：A guide · 全文见 [这里](${URL_})`,
    '原文：[A guide](#risks)',
    '原文：[A guide](mailto:a@example.com)',
    `${'一段。\n\n'.repeat(9)}原文：[A guide](${URL_})\n\n${'一段。\n\n'.repeat(9)}`,
    `| 原文 | 译文 |\n| --- | --- |\n| 原文：[A guide](${URL_}) | x |`,
  ]) assert.equal(credit(other), null, other.slice(0, 60));
});

test('a doc’s own properties come before what its text names', () => {
  const text = blocks(`原文：[A guide](${URL_})`);
  assert.deepEqual(sentProperties(undefined, text), { 'source-url': URL_, 'source-title': 'A guide' });
  assert.deepEqual(sentProperties({ tags: ['a', 'b'] }, text), { 'source-url': URL_, 'source-title': 'A guide', tags: 'a, b' });
  assert.deepEqual(sentProperties({ source_url: 'https://example.com/b' }, text), { source_url: 'https://example.com/b' }, 'not the title of another one');
  assert.deepEqual(sentProperties(undefined, blocks('Words.')), {});
});

test('front matter: texts, lists and one level of names; the rest and the title are left out', () => {
  assert.deepEqual(
    frontMatterProperties(['title: Named elsewhere', 'slug: my-post # a comment', "description: 'It''s: fine'", 'summary: "Say \\"hi\\""', 'tags: [one, "two, three", 四]', 'categories:', '- a', '  - b', 'excerpt: >', '  folded', '  text', 'source:', '  title: A guide', `  url: ${URL_}`, 'draft: true', 'empty:', 'anchor: &x y', '# a remark: here', 'bad/name: x', '栏目: 翻译'].join('\n')),
    { slug: 'my-post', description: "It's: fine", summary: 'Say "hi"', tags: ['one', 'two, three', '四'], categories: ['a', 'b'], excerpt: 'folded text', 'source-title': 'A guide', 'source-url': URL_, draft: 'true', 栏目: '翻译' },
  );
  assert.equal(Object.keys(frontMatterProperties(Array.from({ length: 80 }, (_, n) => `k${n}: v`).join('\n'))).length, 50);
});

test('what a property may be', () => {
  assert.ok(['tags', 'source-url', 'source_url', 'Due date', '栏目'].every(isPropertyName));
  assert.ok(!['', ' a', 'a ', '1a', 'a.b', 'a\nb', 'x'.repeat(65)].some(isPropertyName));
  assert.ok(isPropertyValue('x') && isPropertyValue(['a']));
  assert.ok(![' ', [], [''], 1, true, null, { a: 1 }, 'x'.repeat(2001)].some(isPropertyValue));
  assert.equal(arePropertiesOf(Object.fromEntries(Array.from({ length: 51 }, (_, n) => [`k${n}`, 'v']))), false);
});
