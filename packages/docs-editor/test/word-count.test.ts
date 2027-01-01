import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import { schema } from '../src/editor/schema.ts';
import { type Block, type ChipLookup, type DocState, chipText, countCharacters, countSegmentedWords as countWords, isChipKind, parseMarkdown, tabHeadings, tabLength, tabWords } from '@openartifactsai/docs-core';
import { pmDocOf } from '../src/editor/binding.ts';
import { type ChipText, byCharacterLine, countDoc, countEditor, countHeadings, countLines, documentLine, headingAt, headingsIn } from '../src/topbar/word-count.ts';

const { nodes, marks } = schema;
const para = (...content: (string | PMNode)[]) => nodes.paragraph!.create(null, content.map(part => (typeof part === 'string' ? schema.text(part) : part)));
const doc = (...blocks: PMNode[]) => nodes.doc!.create(null, blocks);
const code = (language: string | null, text: string) => nodes.codeBlock!.create({ language }, text ? schema.text(text) : null);
const cell = (text: string) => nodes.cell!.create(null, para(text));
const table = (...rows: string[][]) => nodes.table!.create(null, rows.map(row => nodes.tableRow!.create(null, row.map(cell))));
const chips: ChipText = node => (node.type === nodes.mention ? `@${node.attrs.label}` : node.type === nodes.date ? 'Mar 4' : null);

describe('counting words', () => {
  it('parts words at spaces and dashes, and counts only pieces with a letter or digit', () => {
    assert.equal(countWords('The plan—in short—works'), 5);
    assert.equal(countWords('  three   spaced\twords \n'), 3);
    assert.equal(countWords('- * 42 ...'), 1);
    assert.equal(countWords("don't re-use e.g."), 3);
    assert.equal(countWords(''), 0);
  });

  it('splits Chinese and Japanese into words, and keeps Latin beside them a word of its own', () => {
    const chinese = countWords('我们明天开会');
    assert.ok(chinese >= 2 && chinese <= 6, `${chinese}`);
    assert.equal(countWords('Q3目标'), 1 + countWords('目标'));
    assert.ok(countWords('こんにちは世界') >= 2);
  });

  it('takes a zero-width space as a gap between words, and other zero-width marks as nothing', () => {
    assert.equal(countWords('one\u200Btwo'), 2);
    assert.equal(countWords('one\u2060two'), 1);
  });
});

describe('counting characters', () => {
  it('counts what a reader sees as one character, without line breaks or zero-width marks', () => {
    assert.equal(countCharacters('abc'), 3);
    assert.equal(countCharacters('ab\ncd'), 4);
    assert.equal(countCharacters('a\u200Bb'), 2);
    assert.equal(countCharacters('👍🏽'), 1);
    assert.equal(countCharacters('é'), 1);
    assert.equal(countCharacters('中文'), 2);
  });
});

describe('counting a tab', () => {
  it('counts each block as its own line, so words at the edges of two blocks stay two', () => {
    const count = countDoc(doc(para('first line'), para('second')), [], chips);
    assert.deepEqual(count, { tab: { words: 3, punctuation: 0, segmented: 3, characters: 16 }, selected: null });
  });

  it('counts code but not a block drawn as a picture, nor a table of contents', () => {
    const count = countDoc(doc(para('one'), code('js', 'let x'), code('mermaid', 'graph TD; A-->B'), code('csv', 'a,b'), code('toc', '')), [], chips);
    assert.equal(count.tab.words, 3);
  });

  it('counts a chip by the words it shows, and a picture as nothing', () => {
    const mention = nodes.mention!.create({ label: 'Ada' });
    const image = nodes.media!.create({ src: 'x.png' });
    const count = countDoc(doc(para('ask ', mention, ' by ', nodes.date!.create({ ts: '2031-03-04' }), image, 'then')), [], chips);
    assert.equal(count.tab.segmented, 6);
    // A date is one word in the count every computer agrees on.
    assert.equal(count.tab.words, 5);
  });

  it('leaves out proposed insertions but keeps proposed deletions, which are still in the text', () => {
    const inserted = schema.text('new words', [marks.suggestIns!.create({ suggestId: 's1' })]);
    const deleted = schema.text('old', [marks.suggestDel!.create({ suggestId: 's2' })]);
    const block = nodes.paragraph!.create({ suggestId: 's3', suggestOp: 'ins' }, schema.text('a whole proposed paragraph', [marks.suggestIns!.create({ suggestId: 's3' })]));
    const count = countDoc(doc(para('keep ', inserted, ' ', deleted), block), [], chips);
    assert.equal(count.tab.words, 2);
  });

  it('counts the words a proposed paragraph break moved: they were in the text already', () => {
    const tail = nodes.paragraph!.create({ suggestId: 's4', suggestOp: 'ins' }, schema.text('moved on'));
    assert.equal(countDoc(doc(para('stays'), tail), [], chips).tab.words, 3);
  });

  it('counts a table cell by cell', () => {
    assert.equal(countDoc(doc(table(['alpha', 'beta'], ['gamma', 'delta'])), [], chips).tab.words, 4);
  });
});

describe('counting a selection', () => {
  const sample = doc(para('one two three'), para('four five'));

  it('counts what the selection covers, across blocks', () => {
    // "two three" in the first paragraph, "four" in the second.
    const count = countDoc(sample, [{ from: 5, to: 20 }], chips);
    assert.deepEqual(count.selected, { words: 3, punctuation: 0, segmented: 3, characters: 13 });
    assert.deepEqual(count.tab, { words: 5, punctuation: 0, segmented: 5, characters: 22 });
  });

  it('has no selection for a caret', () => {
    const state = EditorState.create({ doc: sample, selection: TextSelection.create(sample, 3) });
    assert.equal(countEditor(state, chips).selected, null);
  });

  it('counts half a word as a word', () => {
    assert.deepEqual(countDoc(sample, [{ from: 2, to: 3 }], chips).selected, { words: 1, punctuation: 0, segmented: 1, characters: 1 });
  });

  it('counts a chip whole once the selection touches it', () => {
    const d = doc(para('hi ', nodes.mention!.create({ label: 'Ada Lovelace' })));
    assert.deepEqual(countDoc(d, [{ from: 4, to: 5 }], chips).selected, { words: 2, punctuation: 0, segmented: 2, characters: 13 });
  });

  it('says 0 selected over a proposed insertion alone', () => {
    const d = doc(para('keep ', schema.text('new', [marks.suggestIns!.create({ suggestId: 's1' })])));
    assert.deepEqual(countDoc(d, [{ from: 6, to: 9 }], chips).selected, { words: 0, punctuation: 0, segmented: 0, characters: 0 });
  });

  it('counts each cell of a cell selection on its own', () => {
    const d = doc(table(['alpha', 'beta'], ['gamma', 'delta']));
    let first = -1;
    let last = -1;
    d.descendants((node, pos) => {
      if (node.type === nodes.cell) {
        if (first < 0) first = pos;
        last = pos;
      }
    });
    const state = EditorState.create({ doc: d, selection: CellSelection.create(d, first, last) });
    assert.deepEqual(countEditor(state, chips).selected, { words: 4, punctuation: 0, segmented: 4, characters: 19 });
  });
});

describe('the count in words', () => {
  it('says the tab’s words and characters, in the singular for one', () => {
    assert.deepEqual(countLines({ tab: { words: 1204, punctuation: 0, segmented: 1204, characters: 1 }, selected: null }), ['1,204 words in this tab', '1 character']);
    assert.deepEqual(countLines({ tab: { words: 1, punctuation: 0, segmented: 1, characters: 7 }, selected: null }), ['1 word in this tab', '7 characters']);
  });

  it('says what is selected out of the whole', () => {
    assert.deepEqual(countLines({ tab: { words: 30, punctuation: 0, segmented: 30, characters: 160 }, selected: { words: 2, punctuation: 0, segmented: 2, characters: 9 } }), ['2 of 30 words selected', '9 of 160 characters']);
  });
});

describe('the count by the character', () => {
  const of = (...blocks: PMNode[]) => countDoc(doc(...blocks), [], chips);

  it('is a line of its own only for a tab with Chinese or Japanese in it', () => {
    assert.equal(byCharacterLine(of(para('plain English words'))), null);
    const chinese = of(para('他说：“好。”'), para('and two'));
    assert.equal(chinese.tab.words, 9);
    assert.equal(byCharacterLine(chinese), '9 counting each Chinese or Japanese character');
  });

  it('says the selection out of the whole', () => {
    const count = countDoc(doc(para('第一章风起')), [{ from: 1, to: 4 }], chips);
    assert.equal(byCharacterLine(count), '3 of 5 counting each Chinese or Japanese character');
  });

  it('counts a date as one word, however this reader’s page writes it', () => {
    const dated = (words: string) => countDoc(doc(para('due ', nodes.date!.create({ ts: '2031-03-04' }))), [], node => (node.type === nodes.date ? words : null));
    assert.equal(dated('Mar 4, 2031').tab.words, 2);
    assert.equal(dated('2031年3月4日').tab.words, 2);
    assert.equal(dated('Mar 4, 2031').tab.segmented, 4);
  });

  it('says the whole document’s words', () => {
    assert.equal(documentLine(150600), '150,600 words in the document');
    assert.equal(documentLine(1), '1 word in the document');
  });
});

describe('the page and the server', () => {
  // The server counts the tabs that are not open from the stored blocks (docs-core's tabWords); the page counts the
  // open one from the editor's document. One tab, both ways.
  let next = 1;
  const ids = { take: () => `t.${next++}` };
  const lookup: ChipLookup = { option: () => 'Open', tab: () => 'Chapter two', person: () => 'Ada Lovelace' };
  const onPage: ChipText = node => (isChipKind(node.type.name) ? chipText(node.type.name, node.attrs, lookup, { locale: 'zh-CN', timeZone: 'Asia/Shanghai' }) : null);
  const both = (tab: DocState) => [countDoc(pmDocOf(tab), [], onPage).tab.words, tabWords(tab, lookup)];
  const sample = (): DocState => ({
    rev: 1,
    blocks: parseMarkdown(
      [
        '# 第一章　风起',
        '',
        '他说：“明天见。”然后走了——头也不回……',
        '',
        'Mixed 文本 with English words, 3.5% and don’t.',
        '',
        '- 列表一',
        '- list two',
        '  1. 嵌套项',
        '',
        '> 引文里的一句话。',
        '',
        '| 名字 | Role |',
        '| --- | --- |',
        '| 阿青 | lead，主角 |',
        '',
        '能量是 $E = mc^2$，价格 $5 不是公式。',
        '',
        '```js',
        'const 字 = 1',
        '```',
        '',
        '```mermaid',
        'graph TD; 甲-->乙',
        '```',
        '',
        '```csv',
        '甲,乙',
        '```',
        '',
        '脚注在这里[^1]。',
        '',
        '建议的增删：旧的词 新的词 留下的。',
        '',
        '整段都是建议加的。',
        '',
        '断开的段落前半',
        '',
        '后半是原有的字',
        '',
        '[^1]: 这是脚注的内容。',
        '',
      ].join('\n'),
      ids,
    ),
  });
  const find = (tab: DocState, start: string): Block => {
    const all: Block[] = [];
    const visit = (blocks: Block[]) => blocks.forEach(block => (all.push(block), visit(block.children ?? [])));
    visit(tab.blocks);
    const found = all.find(block => (block.inline ?? []).map(item => ('ch' in item ? item.ch : '')).join('').startsWith(start));
    assert.ok(found, start);
    return found;
  };

  it('give the same length for a tab with lists, a table, code, formulas, footnotes and chips', () => {
    const tab = sample();
    const line = find(tab, 'Mixed').inline!;
    line.push({ id: 'c.1', atom: 'mention', attrs: { principal: 'p1' } }, { id: 'c.2', atom: 'date', attrs: { ts: '2031-03-04' } }, { id: 'c.3', atom: 'media', attrs: { src: 'x.png', mime: 'image/png' } });
    line.push({ id: 'c.4', atom: 'dropdown', attrs: { enum: 'e1', index: 0 } }, { id: 'c.5', atom: 'hardBreak' }, { id: 'c.6', atom: 'date', attrs: {} });
    const [page, server] = both(tab);
    assert.equal(page, server);
    assert.ok(server > 80, `${server}`);
  });

  it('give the same length with suggestions open: added words out, struck words in, a paragraph break’s words kept', () => {
    const tab = sample();
    const plain = tabWords(tab, lookup);
    const edited = find(tab, '建议的增删').inline!;
    edited.slice(10, 13).forEach(item => (item.suggest = { id: 's1', op: 'ins' }));
    edited.slice(6, 9).forEach(item => (item.suggest = { id: 's2', op: 'del' }));
    const whole = find(tab, '整段都是');
    whole.suggest = { id: 's3', op: 'ins' };
    whole.inline!.forEach(item => (item.suggest = { id: 's3', op: 'ins' }));
    find(tab, '后半是原有的字').suggest = { id: 's4', op: 'ins' };
    tab.suggestions = Object.fromEntries(['s1', 's2', 's3', 's4'].map(id => [id, { by: 'p1', at: '2031-03-04T00:00:00Z' }]));
    const [page, server] = both(tab);
    assert.equal(page, server);
    assert.equal(server, plain - 3 - 9);
  });

  it('name the same headings with the same length under each: chips, a table, drawn code, suggestions and a quoted heading', () => {
    const tab: DocState = {
      rev: 1,
      blocks: parseMarkdown(
        [
          '写在最前面的话。',
          '',
          '# 第一章　风起',
          '',
          '## 雨夜 with `code`',
          '',
          '他说：“明天见。”然后走了。Mixed 文本 and don’t.',
          '',
          '```mermaid',
          'graph TD; 甲-->乙',
          '```',
          '',
          '> ## 引文里的标题',
          '>',
          '> 引文里的一句话。',
          '',
          '## 建议加的标题',
          '',
          '它下面的字归前一节。',
          '',
          '## 渡口',
          '',
          '| 名字 | Role |',
          '| --- | --- |',
          '| 阿青 | lead，主角 |',
          '',
          '### 断开的标题前半',
          '',
          '后半是原有的字',
          '',
          '能量是 $E = mc^2$。',
          '',
        ].join('\n'),
        ids,
      ),
    };
    const line = find(tab, '他说').inline!;
    line.push({ id: 'c.1', atom: 'mention', attrs: { principal: 'p1' } }, { id: 'c.2', atom: 'date', attrs: { ts: '2031-03-04' } }, { id: 'c.3', atom: 'hardBreak' });
    find(tab, '雨夜').inline!.push({ id: 'c.4', atom: 'dropdown', attrs: { enum: 'e1', index: 0 } });
    const added = find(tab, '建议加的标题');
    added.suggest = { id: 's1', op: 'ins' };
    added.inline!.forEach(item => (item.suggest = { id: 's1', op: 'ins' }));
    // A heading a suggestion breaks in two: the second half is a heading of words that were there before.
    const broken = find(tab, '后半是原有的字');
    broken.attrs = { ...broken.attrs, heading: 3 };
    broken.suggest = { id: 's2', op: 'ins' };
    const part = find(tab, '渡口').inline!;
    part.push({ id: 'c.5', ch: '新', suggest: { id: 's3', op: 'ins' } });
    tab.suggestions = Object.fromEntries(['s1', 's2', 's3'].map(id => [id, { by: 'p1', at: '2031-03-04T00:00:00Z' }]));

    const server = tabHeadings(tab, lookup);
    const doc = pmDocOf(tab);
    const headings = headingsIn(doc);
    const page = countHeadings(doc, headings, onPage);
    assert.deepEqual(page, server);
    assert.deepEqual(server.map(heading => heading.text), ['第一章 风起', '雨夜 with code', '渡口', '断开的标题前半', '后半是原有的字']);
    const whole = tabLength(tab, lookup);
    assert.deepEqual(countDoc(doc, [], onPage).tab.words, whole.words);
    assert.equal(whole.words - server.reduce((sum, heading) => sum + heading.words, 0), 8, 'the words before the first heading');
    assert.ok(server.every(heading => heading.words > 0));

    // The heading a place stands under: none above the first, the last one that starts at or before it.
    assert.equal(headingAt(headings, 0), null);
    assert.equal(headingAt(headings, headings[0]!.pos)?.text, '第一章 风起');
    assert.equal(headingAt(headings, headings[2]!.pos - 1)?.text, '雨夜 with code');
    assert.equal(headingAt(headings, doc.content.size)?.text, '后半是原有的字');
  });

  it('give the same length with a formula a suggestion strikes, replaces, or changes in part', () => {
    for (const change of ['strike', 'replace', 'part'] as const) {
      const tab: DocState = { rev: 1, blocks: parseMarkdown('能量是 $E = mc^2$ 和 $a^2 + b^2$ 之和', ids) };
      const formula = tab.blocks[0]!.inline!.filter(item => item.marks?.code === 'latex');
      assert.ok(formula.length > 8);
      if (change === 'strike') formula.forEach(item => (item.suggest = { id: 's1', op: 'del' }));
      if (change === 'part') formula.slice(0, 2).forEach(item => (item.suggest = { id: 's1', op: 'del' }));
      if (change === 'replace') {
        const first = formula.filter((_, index) => index < 8);
        first.slice(0, 4).forEach(item => (item.suggest = { id: 's1', op: 'del' }));
        first.slice(4).forEach(item => (item.suggest = { id: 's1', op: 'ins' }));
      }
      tab.suggestions = { s1: { by: 'p1', at: '2031-03-04T00:00:00Z' } };
      const [page, server] = both(tab);
      assert.equal(page, server, change);
    }
  });
});
