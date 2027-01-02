/**
 * A filter's words typed in Chinese, said again in the English the filter reader knows: `只看金额大于 100 的` reads as
 * `金额 over 100`, and `状态是进行中的，按金额从大到小` as `状态 is 进行中 sort by 金额 descending`. The sentence is cut as a
 * rule's is (`chinese-words.ts`). One with anything unknown in it, or that asks for more than which rows and in what
 * order, is left as typed, and nothing is guessed.
 */
import type { ColumnId } from '@openartifactsai/sheets-core';
import type { ColumnHolds, TableHolds } from '../state/initial-state.ts';
import { PHRASES, TAKE_A_VALUE, lexiconOf, namesOf, partsOf, phrases, testWords, type Lexicon, type Name, type Part } from './chinese-words.ts';

const LEXICON: Lexicon = {
  ...lexiconOf(
    new Map<string, Part>([
      ...PHRASES,
      // Asking for a look is not asking for rows.
      ...phrases(
        { kind: 'mark' },
        '突出显示|高亮显示|高亮|标记为|标记成|标记|标注为|标注成|标注|标示|标为|标成|标出|标上|标|涂成|涂为|涂上|涂|变成|变为|变|设置为|设置成|设置|设为|设成|显示为|显示成|上色|着色|染成|染',
      ),
      ...phrases(
        { kind: 'filler' },
        '只显示|只看|只要|只保留|只列出|只|仅显示|仅看|仅|保留|筛选出来|筛选出|筛选|筛出来|筛出|过滤出|找出来|找出|找到|查找|查询|列出来|列出|查看|看一下|看看|看|显示出来|显示出|我想看|想看|我要看|我要|给我|哪些|出来|条目|顺序',
      ),
      ...phrases({ kind: 'exclude' }, '排除掉|排除|剔除|去掉|去除|除掉|除去|除了|过滤掉|筛选掉|筛掉|隐藏|屏蔽|不想看|不看|别看|不显示|别显示|不要看|不要'),
      ...phrases({ kind: 'except' }, '以外|之外|除外'),
      ...phrases({ kind: 'without' }, '没有|无'),
      ...phrases({ kind: 'test', text: 'at most' }, '没有超过|没超过|未超过'),
      ...phrases({ kind: 'test', text: 'overdue' }, '已经逾期|已经过期|已经到期|已到期|已超期'),
      ...phrases({ kind: 'due' }, '到期'),
      ...phrases({ kind: 'by' }, '按照|按|依照|依|根据'),
      ...phrases({ kind: 'order', text: 'descending' }, '从大到小|从高到低|由大到小|由高到低|从新到旧|由新到旧|从晚到早|降序|倒序|逆序'),
      ...phrases({ kind: 'order', text: 'ascending' }, '从小到大|从低到高|由小到大|由低到高|从旧到新|由旧到新|从早到晚|升序|正序'),
      ...phrases({ kind: 'sort' }, '排个序|排序|排列|排一下|排'),
    ]),
  ),
  // A cell may hold 逾期, 重复 or 红色: the value is what is meant, unless the word is part of the sentence's grammar.
  yieldsToValue: (part) =>
    part.kind === 'color' ||
    part.kind === 'style' ||
    part.kind === 'mark' ||
    part.kind === 'scale' ||
    part.kind === 'due' ||
    (part.kind === 'test' && !TAKE_A_VALUE.has(part.text)),
};

/** A noun for the rows themselves at the end of a sentence: `…的订单`, `…的3个客户`. */
const ROW_NOUN_AT_END = /(?<=[的个名项条位笔])(?:订单|工单|记录|客户|任务|项目|员工|人员|产品|事项|数据|单子|人)们?(?=[\s。.!]*$)/u;
const DUE_NAME = /截止|到期|期限|交期|交付日|\bdue\b|deadline/iu;

/** Without the noun for its rows, unless a longer name of the table ends the sentence (`我的任务`). */
function withoutRowNoun(sentence: string, names: readonly Name[]): string {
  const noun = ROW_NOUN_AT_END.exec(sentence)?.[0];
  if (noun === undefined) return sentence;
  const ending = sentence.replace(/[\s。.!]*$/u, '').toLowerCase();
  return names.some(({ said }) => said.length > noun.length && ending.endsWith(said)) ? sentence : sentence.replace(ROW_NOUN_AT_END, '');
}

const isDue = (column: ColumnHolds) => column.kind === 'date' && DUE_NAME.test(column.name ?? '');

/** The column 到期 is said of: the date column whose own field this is, else the table's one due column. */
function dueColumnOf(holds: TableHolds, field: ColumnHolds | null): string | null {
  if (field?.kind === 'date') return field.name?.trim() || null;
  const [one, ...others] = holds.columns.filter(isDue);
  return others.length === 0 ? (one?.name?.trim() ?? null) : null;
}

const isDateColumn = (part: Part | undefined, holds: TableHolds) =>
  part?.kind === 'column' && holds.columns.some((column) => column.kind === 'date' && column.name?.trim() === part.text);

/** Where the words of when start, for the 到期 at `end`: `下周`, `7天内`, `2026-12-01之前`, `未来7天`. */
function startOfWhen(parts: Part[], end: number): number {
  const [third, second, first] = [parts[end - 3], parts[end - 2], parts[end - 1]];
  if (first?.kind === 'word' || first?.kind === 'date') return end - 1;
  if (first?.kind === 'follows' && (second?.kind === 'word' || second?.kind === 'date')) return end - 2;
  if (first?.kind !== 'days' || second?.kind !== 'number') return end;
  return first.text === 'unit' && third?.kind === 'days' ? end - 3 : end - 2;
}

/**
 * 到期 and 逾期 are said of the date something is due: of the date column named beside them, else of the one that
 * `dueColumnOf` finds. `null` where that is a guess.
 */
function withDueColumn(parts: Part[], holds: TableHolds, field: ColumnHolds | null): Part[] | null {
  const dues = parts.flatMap((part, at) => (part.kind === 'due' || (part.kind === 'test' && part.text === 'overdue') ? [at] : []));
  const [at] = dues;
  if (at === undefined) return parts;
  if (dues.length > 1) return null;
  const due = parts[at]!;
  const start = due.kind === 'due' ? startOfWhen(parts, at) : at;
  // 到期 alone says nothing: it needs a when before it, or a test after it (到期超过 30 天).
  if (due.kind === 'due' && start === at && parts[at + 1]?.kind !== 'test') return null;
  const said = due.kind === 'due' ? parts.toSpliced(at, 1) : parts;
  if (isDateColumn(said[start - 1], holds)) return said;
  // 逾期的截止日期: the reader names the column first.
  if (due.kind !== 'due' && isDateColumn(said[at + 1], holds)) return said.toSpliced(at, 2, said[at + 1]!, due);
  const name = dueColumnOf(holds, field);
  return name === null ? null : said.toSpliced(start, 0, { kind: 'column', text: name });
}

const isJoin = (part: Part | undefined) => part?.kind === 'join';
const isValue = (part: Part): part is Extract<Part, { kind: 'column' | 'value' }> => part.kind === 'value';

/**
 * 7 天内 is ahead of today for what is due and behind it for what was made: read as ahead only where 未来 says so, or
 * what it is said of is due.
 */
function saysWhichWay(typed: Part[], said: Part[], holds: TableHolds, field: ColumnHolds | null): boolean {
  if (!said.some((part, at) => part.kind === 'days' && part.text === 'within' && said[at - 2]?.kind !== 'days')) return true;
  if (typed.some((part) => part.kind === 'due') || (field !== null && isDue(field))) return true;
  return said.some((part) => part.kind === 'column' && isDateColumn(part, holds) && DUE_NAME.test(part.text));
}

/** Rows left out: values, a column's values, or the blanks of a column. */
function leftOutWords(parts: Part[]): string[] | null {
  const [first, second] = parts;
  if (first === undefined) return null;
  const isBlank = (part: Part | undefined) => part?.kind === 'test' && part.text === 'blank';
  if (parts.length === 1 && isBlank(first)) return ['not', 'blank'];
  const column = first.kind === 'column' && isBlank(second) ? first : second?.kind === 'column' && isBlank(first) ? second : null;
  if (column !== null && parts.length === 2) return [column.text, 'not', 'blank'];
  const rest = first.kind === 'column' ? parts.slice(second?.kind === 'test' && second.text === 'is' ? 2 : 1) : parts;
  const values = rest.filter(isValue);
  if (values.length === 0 || isJoin(rest[0]) || isJoin(rest.at(-1)) || rest.some((part) => !isValue(part) && !isJoin(part))) return null;
  const listed = values.flatMap((part, at) => (at === 0 ? [part.text] : ['or', part.text]));
  return first.kind === 'column' ? [first.text, 'is', 'not', ...listed] : ['not', ...listed];
}

/** Which rows, in the reader's English. */
function rowsWords(parts: Part[], holds: TableHolds, field: ColumnHolds | null): string[] | null {
  if (parts.length === 0) return [];
  // 排除已完成, 除了已完成以外, 已完成的除外.
  const leaving = parts.filter((part) => part.kind === 'exclude');
  const excepting = parts.filter((part) => part.kind === 'except');
  if (leaving.length > 0 || excepting.length > 0) {
    if (leaving.length > 1 || excepting.length > 1) return null;
    return leftOutWords(parts.filter((part) => part.kind !== 'exclude' && part.kind !== 'except'));
  }
  const [first, second] = parts;
  if (first?.kind === 'without') return parts.length === 2 && second?.kind === 'column' ? [second.text, 'blank'] : null;

  const dated = withDueColumn(parts, holds, field);
  if (dated === null || !saysWhichWay(parts, dated, holds, field)) return null;
  // 最大的前 3 个 says which end of the column twice.
  let said = dated.filter((part, at) => {
    const before = dated[at - 1];
    return !(part.kind === 'rank' && before?.kind === 'rank' && before.text === part.text);
  });
  // 重复, 出错 and the rest the reader refuses by itself. Below 0 it knows only as a comparison.
  said = said.flatMap((part): Part[] =>
    part.kind === 'test' && part.text === 'negative' ? [{ kind: 'test', text: 'under' }, { kind: 'number', text: '0' }] : [part],
  );
  // The reader names the column first: 逾期的截止日期, 最大的 3 个金额.
  const [one, two, three] = said;
  if (said.length === 3 && one?.kind === 'rank' && two?.kind === 'number' && three?.kind === 'column') said = [three, one, two];
  const words = testWords(said);
  return words.length === 0 || words.includes('?') ? null : words;
}

/** An order: `按金额从大到小`, `按金额降序、姓名升序排列`, `金额从高到低`. */
function orderWords(parts: Part[]): string[] | null {
  const words: string[] = [];
  let saysOrder = false;
  let at = 0;
  while (at < parts.length) {
    const part = parts[at]!;
    if (part.kind === 'by' || (isJoin(part) && words.length > 0)) at += 1;
    else if (part.kind === 'sort' && words.length > 0 && at === parts.length - 1) {
      saysOrder = true;
      at += 1;
    } else if (part.kind === 'column') {
      words.push(words.length === 0 ? 'sort by' : ',', part.text);
      const next = parts[at + 1];
      if (next?.kind === 'order') {
        words.push(next.text);
        saysOrder = true;
        at += 1;
      }
      at += 1;
    } else return null;
  }
  // 按金额 alone may yet be 按金额分组.
  return saysOrder && words.length > 0 && !isJoin(parts.at(-1)) ? words : null;
}

/** The sentence in the filter reader's English, or `null` to read it as typed. `only`: the column whose own field it is. */
export function chineseFilterWords(typed: string, holds: TableHolds, only?: ColumnId): string | null {
  if (!/\p{sc=Han}/u.test(typed)) return null;
  const names = namesOf(holds);
  const parts = partsOf(withoutRowNoun(typed.normalize('NFKC'), names), names, LEXICON);
  if (parts === null) return null;
  // The 按 of 金额按从大到小 names no column.
  const said = parts
    .filter((part) => part.kind !== 'filler' && part.kind !== 'rows')
    .filter((part, at, kept) => !(part.kind === 'by' && kept[at + 1]?.kind === 'order'));
  if (said.some((part) => part.kind === 'mark' || part.kind === 'color' || part.kind === 'paint' || part.kind === 'style' || part.kind === 'scale'))
    return null;
  // The order starts at its 按, or at the column a direction or 排序 follows.
  const marked = said.findIndex((part) => part.kind === 'by' || part.kind === 'order' || part.kind === 'sort');
  const start = marked === -1 ? said.length : said[marked]!.kind === 'by' ? marked : marked - 1;
  if (start < 0) return null;
  let asked = said.slice(0, start);
  const ordered = said.slice(start);
  // A sentence that ends in 或 or 并 is still being typed.
  if (ordered.length === 0 && isJoin(asked.at(-1))) return null;
  while (isJoin(asked.at(-1))) asked = asked.slice(0, -1);
  const rows = rowsWords(asked, holds, holds.columns.find(({ c }) => c === only) ?? null);
  const order = ordered.length === 0 ? [] : orderWords(ordered);
  if (rows === null || order === null || rows.length + order.length === 0) return null;
  // The space after the last word tells the reader it is finished.
  return [...rows, ...order].join(' ') + (/\s$/.test(typed) ? ' ' : '');
}
