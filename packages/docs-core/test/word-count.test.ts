import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Block, type ChipLookup, type DocState, HEADING_TEXT_MAX, TAB_HEADINGS_MAX, countCharacters, countLength, countSegmentedWords, countWords, headingText, parseMarkdown, tabHeadings, tabLength, tabText, tabWords } from '../src/index.ts';

let next = 1;
const ids = { take: () => `t.${next++}` };
const lookup: ChipLookup = { option: () => 'Open', tab: () => 'Chapter two', person: () => 'Ada Lovelace' };
const tab = (markdown: string): DocState => ({ rev: 1, blocks: parseMarkdown(markdown, ids) });
const text = (block: Block): string => (block.inline ?? []).map(item => ('ch' in item ? item.ch : '')).join('');

describe('the length a writer goes by', () => {
  it('counts Chinese and Japanese by the character, punctuation with them', () => {
    assert.equal(countWords('我们明天开会'), 6);
    assert.equal(countWords('他说：“好。”'), 7);
    assert.equal(countWords('こんにちは、世界！'), 9);
    assert.equal(countWords('カタカナのコーヒー'), 9);
    assert.equal(countWords('第一章　风起'), 5);
    assert.equal(countWords('等等……我——不行～'), 10);
  });

  it('says how many of the words are punctuation marks counted by themselves, so a reader can leave them out', () => {
    assert.deepEqual(countLength('我们明天开会'), { words: 6, punctuation: 0 });
    assert.deepEqual(countLength('他说：“好。”'), { words: 7, punctuation: 4 });
    assert.deepEqual(countLength('等等……我——不行～'), { words: 10, punctuation: 5 });
    // The long vowel sign is a character, not a mark; a mark inside a Western word is part of the word.
    assert.deepEqual(countLength('カタカナのコーヒー'), { words: 9, punctuation: 0 });
    assert.deepEqual(countLength('涨了3.5%。'), { words: 5, punctuation: 2 });
    assert.deepEqual(countLength('他说don’t走'), { words: 4, punctuation: 0 });
    // Marks beside words with no Chinese or Japanese never counted, so none is told.
    assert.deepEqual(countLength('He said: “fine.”'), { words: 3, punctuation: 0 });
    assert.deepEqual(countLength('“Hello,” 他说。'), { words: 4, punctuation: 1 });
    assert.deepEqual(countLength(''), { words: 0, punctuation: 0 });
    const doc = tab('# 第一章\n\n天亮了。他说：“走。”\n');
    assert.deepEqual(tabLength(doc, lookup), { words: tabWords(doc, lookup), punctuation: 5 });
  });

  it('counts a Western word or number among them as one, whatever marks it holds inside', () => {
    assert.equal(countWords('Q3目标'), 3);
    assert.equal(countWords('他说don’t走'), 4);
    assert.equal(countWords('涨了3.5%。'), 5);
    assert.equal(countWords('用re-use这个词'), 5);
    assert.equal(countWords('见“Hello”一词'), 6);
  });

  it('counts text with no Chinese or Japanese by the word, as the menu always has', () => {
    for (const sample of ['The plan—in short—works', '  three   spaced\twords \n', '- * 42 ...', "don't re-use e.g.", '', 'He said: “fine.”', 'one\u200Btwo', 'one\u2060two', '한국어 단어 셋']) {
      assert.equal(countWords(sample), countSegmentedWords(sample), sample);
    }
    assert.equal(countWords('The plan—in short—works'), 5);
    assert.equal(countWords('He said: “fine.”'), 3);
  });

  it('takes each stretch between spaces by itself: punctuation counts only beside Chinese or Japanese', () => {
    assert.equal(countWords('“Hello,” 他说'), 3);
    assert.equal(countWords('“Hello,”他说'), 6);
    assert.equal(countWords('第 3 章'), 3);
  });

  it('counts nothing for marks that take no room, nor for emoji and signs outside those scripts', () => {
    assert.equal(countWords('好\u200B的'), 2);
    assert.equal(countWords('が'), 1);
    assert.equal(countWords('好👍'), 1);
  });
});

describe('the menu’s counts', () => {
  it('splits Chinese and Japanese into words by the system, and keeps Latin beside them a word of its own', () => {
    const chinese = countSegmentedWords('我们明天开会');
    assert.ok(chinese >= 2 && chinese <= 6, `${chinese}`);
    assert.equal(countSegmentedWords('Q3目标'), 1 + countSegmentedWords('目标'));
    assert.ok(countSegmentedWords('こんにちは世界') >= 2);
  });

  it('counts what a reader sees as one character, without line breaks or zero-width marks', () => {
    assert.equal(countCharacters('ab\ncd'), 4);
    assert.equal(countCharacters('a\u200Bb'), 2);
    assert.equal(countCharacters('👍🏽'), 1);
    assert.equal(countCharacters('中文'), 2);
  });
});

describe('a tab as it reads', () => {
  it('keeps each text block a line of its own, in lists, quotes and table cells too', () => {
    const doc = tab(['# 第一章', '', '天亮了。', '', '- one', '- two', '', '> 引文', '', '| a | b |', '| - | - |', '| 甲 | 乙 |', ''].join('\n'));
    assert.deepEqual(tabText(doc, { lookup }).split('\n').filter(Boolean), ['第一章', '天亮了。', 'one', 'two', '引文', 'a', 'b', '甲', '乙']);
    assert.equal(tabWords(doc, lookup), 3 + 4 + 2 + 2 + 2 + 2);
  });

  it('reads code, but not a block the page draws, nor a formula in a line', () => {
    const doc = tab(['before $x^2$ after', '', '```js', 'let x', '```', '', '```mermaid', 'graph TD; A-->B', '```', '', '```csv', 'a,b', '```', ''].join('\n'));
    assert.equal(tabWords(doc, lookup), 4);
  });

  it('leaves out what a suggestion adds and keeps what one would take away', () => {
    const doc = tab(['keep new old', '', 'a proposed paragraph', '', 'stays', '', 'moved on', ''].join('\n'));
    const [first, whole, , tail] = doc.blocks as [Block, Block, Block, Block];
    assert.equal(text(first), 'keep new old');
    first.inline!.slice(5, 8).forEach(item => (item.suggest = { id: 's1', op: 'ins' }));
    first.inline!.slice(9).forEach(item => (item.suggest = { id: 's2', op: 'del' }));
    whole.suggest = { id: 's3', op: 'ins' };
    whole.inline!.forEach(item => (item.suggest = { id: 's3', op: 'ins' }));
    // A paragraph break: the block is proposed, its words were there before.
    tail.suggest = { id: 's4', op: 'ins' };
    assert.equal(tabWords(doc, lookup), 2 + 1 + 2);
  });

  it('counts a chip by the words it shows, a date as one word unless a reader’s dates are asked for, a picture as nothing', () => {
    const doc = tab('ask  by  then');
    const inline = doc.blocks[0]!.inline!;
    inline.splice(4, 0, { id: 'c.1', atom: 'mention', attrs: { principal: 'p1' } });
    inline.splice(9, 0, { id: 'c.2', atom: 'date', attrs: { ts: '2031-03-04' } }, { id: 'c.3', atom: 'media', attrs: { src: 'x.png' } }, { id: 'c.4', atom: 'date', attrs: {} });
    assert.equal(tabWords(doc, lookup), 1 + 2 + 1 + 1 + 1);
    const shown = tabText(doc, { lookup, dates: { locale: 'en-US', timeZone: 'UTC' } });
    assert.match(shown, /ask @Ada Lovelace by Mar 4, 2031\n\n then/);
  });
});

describe('a tab by its headings', () => {
  const chapter = () =>
    tab(['开头的一句话。', '', '# 第一章　风起', '', '## 雨夜', '', '他说：“明天见。”', '', '- 列表一', '- list two', '', '## 渡口', '', '| 名字 | Role |', '| --- | --- |', '| 阿青 | lead |', '', '### Later that day', '', 'Two words.', ''].join('\n'));

  it('gives each heading the length from it to the next one, its own words included', () => {
    const doc = chapter();
    const headings = tabHeadings(doc, lookup);
    assert.deepEqual(headings.map(({ level, text }) => [level, text]), [[1, '第一章 风起'], [2, '雨夜'], [2, '渡口'], [3, 'Later that day']]);
    assert.deepEqual(headings.map(heading => heading.words), [5, 2 + 9 + 3 + 2, 2 + 2 + 1 + 2 + 1, 3 + 2]);
    assert.deepEqual(headings.map(heading => heading.punctuation), [0, 4, 0, 0]);
    assert.deepEqual(headings.map(heading => heading.id), doc.blocks.filter(block => block.attrs?.heading).map(block => block.id));
    // What stands before the first heading is the rest of the tab's length.
    const whole = tabLength(doc, lookup);
    assert.equal(whole.words - headings.reduce((sum, heading) => sum + heading.words, 0), 7);
    assert.equal(whole.punctuation - headings.reduce((sum, heading) => sum + heading.punctuation, 0), 1);
  });

  it('takes only the headings that are blocks of the tab, with words, and not one a suggestion adds', () => {
    const doc = tab(['# One', '', 'a b', '', '> ## Quoted', '>', '> c d', '', '## Two', '', 'e', '', '## Added', '', 'f g', ''].join('\n'));
    const added = doc.blocks.find(block => text(block) === 'Added')!;
    added.suggest = { id: 's1', op: 'ins' };
    added.inline!.forEach(item => (item.suggest = { id: 's1', op: 'ins' }));
    doc.suggestions = { s1: { by: 'p1', at: '2031-03-04T00:00:00Z' } };
    const empty = doc.blocks.find(block => text(block) === 'e')!;
    empty.attrs = { ...empty.attrs, heading: 2 };
    empty.inline = [];
    const headings = tabHeadings(doc, lookup);
    assert.deepEqual(headings.map(heading => [heading.text, heading.words]), [['One', 1 + 2 + 1 + 2], ['Two', 1 + 2]]);
    assert.equal(headings.reduce((sum, heading) => sum + heading.words, 0), tabWords(doc, lookup));
  });

  it('writes a heading’s words with one space for each gap, cut at the most a line carries', () => {
    assert.equal(headingText('  第一章\u3000风起 \n again  '), '第一章 风起 again');
    assert.equal(headingText('x'.repeat(HEADING_TEXT_MAX + 30)).length, HEADING_TEXT_MAX);
    assert.equal(headingText(' \n '), '');
  });

  it('names no more than the most headings, the rest of the text under the last one named', () => {
    const doc = tab(Array.from({ length: TAB_HEADINGS_MAX + 3 }, (_, index) => `## H${index}\n\nword\n`).join('\n'));
    const headings = tabHeadings(doc, lookup);
    assert.equal(headings.length, TAB_HEADINGS_MAX);
    assert.equal(headings.at(-1)!.words, 2 * 4);
    assert.equal(headings.reduce((sum, heading) => sum + heading.words, 0), tabWords(doc, lookup));
  });
});
