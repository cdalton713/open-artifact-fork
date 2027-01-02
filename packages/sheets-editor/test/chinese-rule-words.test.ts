import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ColumnHolds, TableHolds } from '../src/state/initial-state.ts';
import { chineseRuleWords } from '../src/words/chinese-words.ts';
import { readRuleFromWords } from '../src/words/read-rule.ts';

/** A column holding these values, each in `records` rows. */
const column = (c: string, name: string, kind: ColumnHolds['kind'], values: (string | number)[], records = 1): ColumnHolds => ({
  c,
  name,
  kind,
  values: values.map((value) => ({
    value: typeof value === 'number' ? { kind: 'number', value } : { kind: 'text', value },
    records,
    userId: null,
  })),
  areMoreValuesLeftOut: false,
  optionsOfDropdown: null,
});

const holds: TableHolds = {
  records: 12,
  columns: [
    column('n', '姓名', 'text', ['张三', '李四', '王五', '赵六', '钱七', '孙八', '周九', '吴十', '郑一', '王二', '冯三', '陈四']),
    column('m', '金额', 'number', [50, 80, 120, 200, 320, 90, 15, 640]),
    column('s', '状态', 'text', ['已完成', '进行中', '未开始'], 4),
    column('d', '截止日期', 'date', [45600, 45900, 46100, 46400]),
  ],
};

const read = (words: string) =>
  readRuleFromWords(words, holds, null, {
    today: '2026-12-22',
    selected: [],
    areSeveralCellsSelected: false,
    columnLettered: (letters) => ({ A: 'n', B: 'm', C: 's', D: 'd' })[letters.toUpperCase()] ?? null,
    signsOfNumbers: { decimalSign: 'point', groupSign: 'comma', sizesOfGroups: 'threes' },
    isMonthFirst: true,
  });

/** The sentence reads as the same rule as these English words. */
function reads(sentence: string, english: string): void {
  assert.equal(chineseRuleWords(sentence, holds), english, sentence);
  assert.equal(read(english).kind, 'read', `${sentence}: the reader reads “${english}”`);
}

describe('a rule typed in Chinese', () => {
  it('reads a comparison of a number column, with the look', () => {
    reads('金额大于100标红', '金额 over 100 red');
    reads('把金额超过 100 的单元格标成红色', '金额 over 100 red');
    reads('金额大于等于100的加粗', '金额 at least 100 bold');
    reads('金额不超过100标浅黄色', '金额 at most 100 light yellow');
    reads('金额100以上标红', '金额 100 or more red');
    reads('金额超过1万标红', '金额 over 10000 red');
    reads('金额大于１００，标红。', '金额 over 100 red');
    reads('金额在50到200之间标绿', '金额 between 50 and 200 green');
    reads('金额介于50和200之间的填充黄色', '金额 between 50 and 200 yellow fill');
    reads('金额为负数标红', '金额 negative red');
    reads('金额大于100红字黄底', '金额 over 100 red text yellow fill');
    reads('B列大于100标红', 'column B over 100 red');
  });

  it('reads tests of text, blanks and repeats, and whole rows', () => {
    reads('请帮我把金额大于100的整行标红', 'highlight whole row 金额 over 100 red');
    reads('状态为已完成的行标绿', 'highlight whole row 状态 is 已完成 green');
    reads('状态不是已完成的字体标灰', '状态 is not 已完成 gray text');
    reads('状态包含进行中标红', '状态 contains 进行中 red');
    reads('姓名以王开头标蓝', '姓名 starts with 王 blue');
    reads('姓名开头是王的标蓝', '姓名 starts with 王 blue');
    reads('姓名以三结尾标蓝', '姓名 ends with 三 blue');
    reads('金额为空标红', '金额 blank red');
    reads('金额非空标绿', '金额 not blank green');
    reads('高亮重复的姓名', 'duplicate 姓名');
    reads('金额大于100且状态为进行中标红', '金额 over 100 and 状态 is 进行中 red');
    reads('金额大于100并标红', '金额 over 100 red');
  });

  it('reads ranks, dates and color scales', () => {
    reads('金额最大的3个标绿', '金额 top 3 green');
    reads('最大的三个金额标绿', 'top 3 金额 green');
    reads('金额后两名标红', '金额 bottom 2 red');
    reads('逾期的截止日期标红', 'overdue 截止日期 red');
    reads('截止日期早于今天标红', '截止日期 before today red');
    reads('截止日期今天之前的标红', '截止日期 before today red');
    reads('截止日期在2026年12月1日之前标红', '截止日期 before 2026-12-01 red');
    reads('截止日期未来7天内标黄', '截止日期 in the next 7 days yellow');
    reads('截止日期超过30天标红', '截止日期 older than 30 days red');
    reads('金额显示色阶', 'color scale on 金额');
  });

  it('leaves a sentence it cannot read whole as typed, and guesses nothing', () => {
    for (const sentence of ['把好看的都标红', '金额比较大的标红', '备注包含紧急标黄', '金额大于100以后再说', '你好']) assert.equal(chineseRuleWords(sentence, holds), null, sentence);
    assert.equal(chineseRuleWords('highlight over 100', holds), null, 'English is read as before');
    // A sentence still being typed is no rule yet.
    const half = chineseRuleWords('金额大于', holds);
    assert.equal(half, '金额 over');
    assert.equal(read(half!).kind, 'notRead');
  });
});
