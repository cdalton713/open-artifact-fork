import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ColumnHolds, TableHolds, WordsReadAsFilter } from '../src/state/initial-state.ts';
import { readWordsAsFilter } from '../src/words/read-filter.ts';
import { readTypedFilter } from '../src/words/read-typed-filter.ts';

const today = '2026-12-22';
const situation = { today, signsOfNumbers: { decimalSign: 'point', groupSign: 'comma', sizesOfGroups: 'threes' }, isMonthFirst: false } as const;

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
    column('s', '状态', 'fewWords', ['已完成', '进行中', '未开始'], 4),
    column('d', '截止日期', 'date', [46300, 46350, 46400, 46450]),
  ],
};

/** What a filter field makes of a sentence, and what the reader makes of the same words as they stand. */
const card = (words: string, table: TableHolds = holds): WordsReadAsFilter => readTypedFilter(words, table, null, situation);
const asTyped = (words: string, table: TableHolds = holds): WordsReadAsFilter => readWordsAsFilter(words, table, null, situation);

/** The sentence reads as the same filter and order as these English words. */
function reads(sentence: string, english: string, table: TableHolds = holds): void {
  const expected = asTyped(english, table);
  assert.equal(expected.kind, 'read', `${sentence}: the reader reads “${english}”`);
  assert.deepEqual(card(sentence, table), expected, sentence);
}

/** The sentence is left to the agent: not read, and told of in the person's own words. */
function left(sentence: string, table: TableHolds = holds): void {
  const read = card(sentence, table);
  assert.equal(read.kind, 'notRead', sentence);
  assert.deepEqual(read, asTyped(sentence, table), sentence);
}

describe('a filter typed in Chinese', () => {
  it('reads the comparisons of a number column', () => {
    reads('金额大于100', '金额 over 100');
    reads('只看金额大于100的', '金额 over 100');
    reads('把金额超过1万元的找出来', '金额 over 10000');
    reads('筛选出金额大于等于100的记录', '金额 at least 100');
    reads('显示金额不超过100元的行', '金额 at most 100');
    reads('金额100以上的', '金额 100 or more');
    reads('金额在50到200之间', '金额 between 50 and 200');
    reads('金额介于50和200之间的订单', '金额 between 50 and 200');
    reads('金额为负数的', '金额 under 0');
    reads('金额>100', '金额 over 100');
    reads('大于1,000的金额', 'over 1,000 金额');
  });

  it('reads tests of values, text and blanks, joined and left out', () => {
    reads('状态是已完成的行', '状态 is 已完成');
    reads('只看进行中的', '进行中');
    reads('状态不是已完成的', '状态 is not 已完成');
    reads('状态是已完成或进行中的', '状态 is 已完成 or 进行中');
    reads('金额大于100并且状态是进行中的', '金额 over 100 and 状态 is 进行中');
    reads('不看已完成的', 'not 已完成');
    reads('排除已完成和进行中的', 'not 已完成 or 进行中');
    reads('除了已完成以外的', 'not 已完成');
    reads('把已完成的去掉', 'not 已完成');
    reads('已完成的除外', 'not 已完成');
    reads('不想看进行中的', 'not 进行中');
    reads('不看状态是已完成的行', '状态 is not 已完成');
    reads('姓名以王开头的', '姓名 starts with 王');
    reads('姓名包含王的', '姓名 contains 王');
    reads('金额为空的', '金额 blank');
    reads('没有状态的', '状态 blank');
    reads('状态非空', '状态 not blank');
    reads('去掉金额为空的行', '金额 not blank');
  });

  it('reads ranks and dates', () => {
    reads('金额最大的3个', '金额 top 3');
    reads('最大的三个金额', '金额 top 3');
    reads('只看金额后两名', '金额 bottom 2');
    reads('金额最大的前3个', '金额 top 3');
    reads('金额排名前三', '金额 top 3');
    reads('截止日期在本月的', '截止日期 this month');
    reads('截止日期早于今天的', '截止日期 before today');
    reads('截止日期在2026年12月1日之后', '截止日期 after 2026-12-01');
    reads('截止日期未来7天内的', '截止日期 in the next 7 days');
    reads('只看逾期的任务', '截止日期 overdue');
    reads('下周到期的', '截止日期 next week');
    reads('7天内到期的', '截止日期 in the next 7 days');
    reads('已经过期的', '截止日期 overdue');
    reads('截止日期7天内', '截止日期 in the next 7 days');
    reads('截止日期过去30天内', '截止日期 in the last 30 days');
    reads('本月到期且金额大于100', '截止日期 this month and 金额 over 100');
    reads('金额大于100且逾期', '金额 over 100 and 截止日期 overdue');
    reads('到期超过30天', '截止日期 older than 30 days');
  });

  it('reads the order said, alone or after a filter', () => {
    reads('按金额从大到小排序', 'sort by 金额 descending');
    reads('按截止日期升序', 'sort by 截止日期 ascending');
    reads('金额从高到低', 'sort by 金额 descending');
    reads('按姓名排序', 'sort by 姓名');
    reads('把金额按从大到小排', 'sort by 金额 descending');
    reads('按金额降序、姓名升序排列', 'sort by 金额 descending, 姓名 ascending');
    reads('状态是进行中的，按金额从大到小排', '状态 is 进行中 sort by 金额 descending');
  });

  it('leaves a sentence it cannot read whole to the agent, and guesses nothing', () => {
    for (const sentence of [
      '把好看的找出来',
      '金额比较大的',
      '备注是紧急的',
      '张三的工资',
      '金额大于一百',
      '金额大于100以后再说',
      '金额大于100小于500',
      '最近的',
      '重复的姓名',
      '金额大于100的标红',
      '高亮金额大于100的行',
      '把金额大于100的标记出来',
      '按金额分组',
      '按金额排序并求和',
      '删除状态是已完成的行',
      '金额大于100或',
      '过滤已完成的',
      '还没到期的',
      '即将到期的',
      '金额大于100到期',
      // Ahead of today or behind it is not said.
      '7天内的',
      // A filter's field reads no column letters.
      '只看B列大于100的',
    ])
      left(sentence);
    // Two date columns, and neither is said: which one is due is not guessed.
    left('逾期的', { ...holds, columns: [...holds.columns, column('e', '到期日', 'date', [46300])] });
    left('amount over 100');
  });

  it('keeps a sentence still being typed on its way', () => {
    for (const sentence of ['金额大于', '状态是', '按金额从']) {
      const read = card(sentence);
      assert.equal(read.kind, 'notRead', sentence);
      assert.equal(read.kind === 'notRead' && read.isOnItsWay, true, sentence);
    }
  });

  it('takes a cell value over a word that could mean something else', () => {
    const table: TableHolds = { records: 6, columns: [column('s', '进度', 'fewWords', ['逾期', '正常', '重复'], 2)] };
    reads('只看逾期的', '逾期', table);
    reads('进度是重复的', '进度 is 重复', table);
  });
});

describe('a filter typed in Chinese in one column’s own field', () => {
  /** What the field of column `c` asks of its column, if the words are a filter. */
  const ask = (c: string, words: string, table: TableHolds = holds) => {
    const read = readTypedFilter(words, table, null, { ...situation, only: c });
    if (read.kind !== 'read') return null;
    const [first] = read.asked.filter?.allOf.flatMap(({ anyOf }) => anyOf) ?? [];
    return first === undefined || !('c' in first) ? null : first.asked;
  };
  const over = (number: number) => ({ kind: 'meets', condition: { kind: 'numberIs', comparison: 'greaterThan', operand: { kind: 'number', number } } });
  const value = (text: string) => ({ kind: 'text', value: text });

  it('reads a test of the column without its name', () => {
    assert.deepEqual(ask('m', '大于100'), over(100));
    assert.deepEqual(ask('m', '金额大于100的'), over(100));
    assert.deepEqual(ask('m', '为空'), { kind: 'isOneOf', values: [null] });
    assert.deepEqual(ask('s', '不是已完成'), { kind: 'isNoneOf', values: [value('已完成')] });
    assert.deepEqual(ask('s', '排除已完成'), { kind: 'isNoneOf', values: [value('已完成')] });
    assert.deepEqual(ask('m', '排除空白'), { kind: 'isNoneOf', values: [null] });
    // The field says which column is due, or ahead of what day.
    assert.equal(ask('d', '逾期')?.kind, 'meets');
    assert.equal(ask('d', '7天内')?.kind, 'meets');
  });

  it('leaves words that are part of a value to the search of the values', () => {
    const table: TableHolds = { records: 3, columns: [column('e', '备注', 'text', ['系统错误', '网络错误', '正常'])] };
    assert.equal(ask('e', '错误', table), null);
    assert.equal(ask('s', '完'), null);
    assert.deepEqual(ask('s', '进行中'), { kind: 'isOneOf', values: [value('进行中')] });
  });
});
