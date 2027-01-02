/**
 * A rule's words typed in Chinese, said again in the English the rule reader knows: `金额大于 100 的整行标红` reads as
 * `highlight whole row 金额 over 100 red`. Chinese puts no spaces between words, so the sentence is cut by the table's own
 * column names and values and by the phrases below. Every character must be one of those, a number or a filler word:
 * a sentence with anything else in it is left as typed, and nothing is guessed. A filter's words are cut the same way,
 * with the phrases of `chinese-filter-words.ts` over these.
 */
import type { TableHolds } from '../state/initial-state.ts';

export type Part =
  /** A number, a date or a Latin word, as the English says it. */
  | { kind: 'number' | 'date' | 'word'; text: string }
  /** A column of the table, or a value. */
  | { kind: 'column' | 'value'; text: string }
  /** A test, said before its value (or with none: blank, duplicate). */
  | { kind: 'test'; text: string }
  /** Said after its value in Chinese and before it in English: `…之前`. */
  | { kind: 'follows'; text: 'before' | 'after' }
  | { kind: 'join'; text: 'and' | 'or' }
  | { kind: 'rank'; text: 'top' | 'bottom' }
  | { kind: 'days'; text: 'next' | 'last' | 'within' | 'ago' | 'unit' }
  | { kind: 'to' | 'between' | 'with' | 'starts' | 'ends' | 'rows' | 'scale' | 'filler' }
  /** Said of a filter only: formatting asked for, rows left out, an order, a due date, nothing in a column. */
  | { kind: 'mark' | 'exclude' | 'except' | 'by' | 'sort' | 'due' | 'without' }
  | { kind: 'order'; text: 'ascending' | 'descending' }
  | { kind: 'color'; text: string }
  | { kind: 'paint'; text: 'text' | 'fill' }
  | { kind: 'style'; text: 'bold' | 'italic' | 'underline' | 'strikethrough' };

export const phrases = (part: Part, said: string): [string, Part][] => said.split('|').map((phrase) => [phrase, part]);
const test = (text: string, said: string) => phrases({ kind: 'test', text }, said);
const color = (text: string, said: string) => phrases({ kind: 'color', text }, said);

export const PHRASES = new Map<string, Part>([
  ...test('at least', '大于等于|大于或等于|不小于|不少于|不低于|至少|最少|>=|≥'),
  ...test('at most', '小于等于|小于或等于|不大于|不超过|不多于|不高于|至多|最多|<=|≤'),
  ...test('over', '大于|超过|高于|多于|超出|>'),
  ...test('under', '小于|低于|少于|不足|不到|<'),
  ...test('or more', '或以上|及以上|以上'),
  ...test('or less', '或以下|及以下|以下'),
  ...test('is not', '不是|不等于|不为|≠|!='),
  ...test('is', '是|等于|为|='),
  ...test('does not contain', '不包含|不含有|不含'),
  ...test('contains', '包含|含有|含|带有'),
  ...test('blank', '为空白|为空|是空白|是空的|空白|空的|空着|缺失|未填写|没有填写|没填写|未填|没填'),
  ...test('not blank', '不为空|不是空的|非空白|非空|已填写|已填|有内容'),
  ...test('duplicate', '重复值|重复项|重复|出现多次|多次出现'),
  ...test('errors', '错误值|有错误|出错|报错|错误'),
  ...test('overdue', '已逾期|逾期|已过期|过期|超期'),
  ...test('negative', '为负数|是负数|负数|为负'),
  ...test('over 0', '为正数|是正数|正数|为正'),
  ...test('before', '早于'),
  ...test('after', '晚于'),
  ...phrases({ kind: 'follows', text: 'before' }, '之前|以前'),
  ...phrases({ kind: 'follows', text: 'after' }, '之后|以后'),
  ...phrases({ kind: 'word', text: 'today' }, '今天|今日'),
  ...phrases({ kind: 'word', text: 'yesterday' }, '昨天|昨日'),
  ...phrases({ kind: 'word', text: 'tomorrow' }, '明天|明日'),
  ...phrases({ kind: 'word', text: 'this week' }, '这个星期|本星期|本周|这周'),
  ...phrases({ kind: 'word', text: 'last week' }, '上个星期|上星期|上周'),
  ...phrases({ kind: 'word', text: 'next week' }, '下个星期|下星期|下周'),
  ...phrases({ kind: 'word', text: 'this month' }, '这个月|本月|当月'),
  ...phrases({ kind: 'word', text: 'last month' }, '上个月|上月'),
  ...phrases({ kind: 'word', text: 'next month' }, '下个月|下月'),
  ...phrases({ kind: 'word', text: 'this year' }, '今年'),
  ...phrases({ kind: 'word', text: 'last year' }, '去年'),
  ...phrases({ kind: 'word', text: 'next year' }, '明年'),
  ...phrases({ kind: 'days', text: 'next' }, '接下来|未来|今后'),
  ...phrases({ kind: 'days', text: 'last' }, '过去|最近'),
  ...phrases({ kind: 'days', text: 'within' }, '天以内|天之内|天内'),
  ...phrases({ kind: 'days', text: 'ago' }, '天以前|天之前|天前'),
  ...phrases({ kind: 'days', text: 'unit' }, '天'),
  ...phrases({ kind: 'rank', text: 'top' }, '最大的|最高的|最多的|排名前|最大|最高|前'),
  ...phrases({ kind: 'rank', text: 'bottom' }, '最小的|最低的|最少的|倒数|最后|最小|最低|后'),
  ...phrases({ kind: 'join', text: 'and' }, '并且|而且|同时|且|并|和|与'),
  ...phrases({ kind: 'join', text: 'or' }, '或者|或'),
  ...phrases({ kind: 'to' }, '到|至|~|-|—'),
  ...phrases({ kind: 'between' }, '之间|介于'),
  ...phrases({ kind: 'with' }, '以'),
  ...phrases({ kind: 'starts' }, '开头|打头|开始'),
  ...phrases({ kind: 'ends' }, '结尾|结束'),
  ...phrases({ kind: 'rows' }, '一整行|整一行|整行|整条记录|所在的行|所在行|对应行|那一行|这一行|行'),
  ...phrases({ kind: 'scale' }, '颜色渐变|渐变色|色阶'),
  ...color('red', '红色|红'),
  ...color('orange', '橙色|橘色|橙'),
  ...color('yellow', '黄色|黄'),
  ...color('green', '绿色|绿'),
  ...color('teal', '蓝绿色|青色|青'),
  ...color('blue', '蓝色|蓝'),
  ...color('purple', '紫色|紫'),
  ...color('magenta', '洋红色|洋红|品红|粉红色|粉红|粉色'),
  ...color('gray', '灰色|灰'),
  ...color('light', '浅|淡'),
  ...phrases({ kind: 'paint', text: 'text' }, '字体颜色|文字颜色|字体色|字体|文字|字色|字'),
  ...phrases({ kind: 'paint', text: 'fill' }, '背景颜色|背景色|背景|底色|填充色|填充|填|底'),
  ...phrases({ kind: 'style', text: 'bold' }, '加粗|粗体'),
  ...phrases({ kind: 'style', text: 'italic' }, '斜体|倾斜'),
  ...phrases({ kind: 'style', text: 'underline' }, '下划线'),
  ...phrases({ kind: 'style', text: 'strikethrough' }, '删除线|划掉'),
  ...phrases(
    { kind: 'filler' },
    '突出显示|高亮显示|高亮|标记为|标记成|标记|标注为|标注成|标注|标示|标为|标成|标出|标上|标|涂成|涂为|涂上|涂|变成|变为|变|设置为|设置成|设置|设为|设成|显示为|显示成|显示|上色|着色|染成|染|颜色|用|' +
      '请|帮我|帮忙|麻烦|把|将|给|让|对|所有|全部|这些|那些|里面|中|里|列|单元格|格子|数值|值|内容|数据|记录|的话|的|地|得|时候|时|就|则|那么|如果|当|若|凡是|只要|要|需要|都|也|一下|起来|其|该|在|从|了',
  ),
]);

/** The phrases a sentence is cut by. */
export interface Lexicon {
  phrases: ReadonlyMap<string, Part>;
  longest: number;
  /** Whether a cell value wins over this phrase of the same length. */
  yieldsToValue?: (part: Part) => boolean;
}
export const lexiconOf = (said: ReadonlyMap<string, Part>): Lexicon => ({
  phrases: said,
  longest: Math.max(...[...said.keys()].map((phrase) => phrase.length)),
});
export const RULE_LEXICON = lexiconOf(PHRASES);
/** The tests that take a value after them, which may be one no cell holds yet (`包含紧急`). */
export const TAKE_A_VALUE = new Set(['is', 'is not', 'contains', 'does not contain']);
const DIGITS: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const SCALES: Record<string, number> = { 千: 1e3, 万: 1e4, 亿: 1e8 };
const SKIPPED = /^[\s,;:、。!?()[\]《》【】…·.]+/u;
/** Counting words after a number, which English leaves out. */
const UNITS = /^(?:块钱|元|块|分|个|名|项|条|位|笔|次|人|件|岁)/u;

/** `十五` as 15; only short counts are written out in a rule. */
function countOf(said: string): number {
  const [tens, ones] = said.split('十');
  if (ones === undefined) return DIGITS[said] ?? 0;
  return (tens ? (DIGITS[tens] ?? 0) : 1) * 10 + (ones ? (DIGITS[ones] ?? 0) : 0);
}

export interface Name {
  said: string;
  part: Part;
}

/** The table's column names and the values its columns hold or offer, to cut the sentence by. */
export function namesOf(holds: TableHolds): Name[] {
  const named = (kind: 'column' | 'value', text: string | null): Name[] =>
    text?.trim() ? [{ said: text.trim().normalize('NFKC').toLowerCase(), part: { kind, text: text.trim() } }] : [];
  return holds.columns.flatMap((column) => [
    ...named('column', column.name),
    ...column.values.flatMap(({ value }) => (value?.kind === 'text' ? named('value', value.value) : [])),
    ...(column.optionsOfDropdown ?? []).flatMap((label) => named('value', label)),
  ]);
}

/** The sentence cut into its parts, or `null` where some of it is none of them. */
export function partsOf(sentence: string, names: Name[], lexicon: Lexicon = RULE_LEXICON): Part[] | null {
  const lowered = sentence.toLowerCase();
  const parts: Part[] = [];
  const last = () => parts.findLast((part) => part.kind !== 'filler');
  const phraseAt = (at: number): [number, Part] | null => {
    for (let length = Math.min(lexicon.longest, lowered.length - at); length > 0; length -= 1) {
      const part = lexicon.phrases.get(lowered.slice(at, at + length));
      if (part !== undefined) return [length, part];
    }
    return null;
  };
  const nameAt = (at: number): [number, Part] | null => {
    let found: Name | null = null;
    for (const name of names)
      if (
        lowered.startsWith(name.said, at) &&
        (found === null || name.said.length > found.said.length || (name.said.length === found.said.length && name.part.kind === 'column'))
      )
        found = name;
    return found === null ? null : [found.said.length, found.part];
  };
  for (let at = 0; at < sentence.length; ) {
    const rest = sentence.slice(at);
    const isAfterNumber = last()?.kind === 'number' || last()?.kind === 'date';
    const date = /^(\d{4})\s?[-/.年]\s?(\d{1,2})\s?[-/.月]\s?(\d{1,2})\s?日?/u.exec(rest);
    if (date) {
      parts.push({ kind: 'date', text: `${date[1]}-${date[2]!.padStart(2, '0')}-${date[3]!.padStart(2, '0')}` });
      at += date[0].length;
      continue;
    }
    const lettered = /^([a-z]{1,3})\s?列/iu.exec(rest);
    if (lettered) {
      parts.push({ kind: 'column', text: `column ${lettered[1]!.toUpperCase()}` });
      at += lettered[0].length;
      continue;
    }
    const quoted = /^["“「『]([^"“”「」『』]+)["”」』]/u.exec(rest);
    if (quoted) {
      parts.push({ kind: 'value', text: `"${quoted[1]}"` });
      at += quoted[0].length;
      continue;
    }
    const name = nameAt(at);
    const phrase = phraseAt(at);
    // The longer of the two; of a name and a phrase as long, a column, or a value where a test just asked for one.
    const before = last();
    const isValueDue = before?.kind === 'test' && TAKE_A_VALUE.has(before.text);
    const winsTie = name !== null && phrase !== null && (name[1].kind === 'column' || isValueDue || lexicon.yieldsToValue?.(phrase[1]) === true);
    if (name && (!phrase || name[0] > phrase[0] || (name[0] === phrase[0] && winsTie))) {
      parts.push(name[1]);
      at += name[0];
      continue;
    }
    // 三个, and 前三 with no counting word.
    const count = (before?.kind === 'rank' ? /^[一二两三四五六七八九十]{1,3}/u : /^[一二两三四五六七八九十]{1,3}(?=\s?(?:个|名|项|条|位|笔|天))/u).exec(rest);
    if (count) {
      parts.push({ kind: 'number', text: String(countOf(count[0])) });
      at += count[0].length;
      at += UNITS.exec(sentence.slice(at))?.[0].length ?? 0;
      continue;
    }
    // After a number a `-` is a range's, not a sign.
    const number = (isAfterNumber ? /^(\d+(?:,\d{3})*(?:\.\d+)?)([千万亿])?(%)?/u : /^(-?\d+(?:,\d{3})*(?:\.\d+)?)([千万亿])?(%)?/u).exec(rest);
    if (number) {
      const [said, digits, scale, percent] = number;
      const value = scale ? String(Number(digits!.replaceAll(',', '')) * SCALES[scale]!) : digits!;
      parts.push({ kind: 'number', text: value + (percent ?? '') });
      at += said.length;
      at += UNITS.exec(sentence.slice(at))?.[0].length ?? 0;
      continue;
    }
    if (phrase) {
      parts.push(phrase[1]);
      at += phrase[0];
      continue;
    }
    const skipped = SKIPPED.exec(rest);
    if (skipped) {
      at += skipped[0].length;
      continue;
    }
    const latin = /^[a-z][a-z0-9_'’-]*/iu.exec(rest);
    if (latin) {
      parts.push({ kind: 'word', text: latin[0] });
      at += latin[0].length;
      continue;
    }
    // A value no cell holds, where a test asks for one: up to the next thing that is known.
    if (!isValueDue && before?.kind !== 'with') return null;
    let end = at + 1;
    while (end < sentence.length && !phraseAt(end) && !nameAt(end) && !SKIPPED.test(sentence.slice(end))) end += 1;
    parts.push({ kind: 'value', text: sentence.slice(at, end) });
    at = end;
  }
  return parts;
}

type Amount = Extract<Part, { kind: 'number' | 'date' | 'word' }>;
type Thing = Amount | Extract<Part, { kind: 'column' | 'value' }>;
const isAmount = (part: Part | undefined): part is Amount => part?.kind === 'number' || part?.kind === 'date' || part?.kind === 'word';
const isThing = (part: Part | undefined): part is Thing => isAmount(part) || part?.kind === 'column' || part?.kind === 'value';

/** The words of the tests, in English order. */
export function testWords(parts: Part[]): string[] {
  const words: string[] = [];
  for (let at = 0; at < parts.length; at += 1) {
    const [part, next, after, last] = [parts[at]!, parts[at + 1], parts[at + 2], parts[at + 3]];
    // 介于 50 和 200 之间, 50 到 200
    const lead = part.kind === 'between' ? 1 : 0;
    const [from, joiner, to, tail] = [parts[at + lead], parts[at + lead + 1], parts[at + lead + 2], parts[at + lead + 3]];
    if (isAmount(from) && isAmount(to) && (joiner?.kind === 'to' || (joiner?.kind === 'join' && (lead === 1 || tail?.kind === 'between')))) {
      words.push('between', from.text, 'and', to.text);
      at += lead + 2 + (tail?.kind === 'between' ? 1 : 0);
      continue;
    }
    // 以王开头, 开头是王
    if (part.kind === 'with' && isThing(next) && (after?.kind === 'starts' || after?.kind === 'ends')) {
      words.push(after.kind, 'with', next.text);
      at += 2;
      continue;
    }
    if ((part.kind === 'starts' || part.kind === 'ends') && next?.kind === 'test' && next.text === 'is' && isThing(after)) {
      words.push(part.kind, 'with', after.text);
      at += 2;
      continue;
    }
    // 2026-01-01 之前, 今天以后
    if (isAmount(part) && next?.kind === 'follows') {
      words.push(next.text, part.text);
      at += 1;
      continue;
    }
    // 未来 7 天, 7 天内, 30 天前, 超过 30 天
    if (part.kind === 'days' && (part.text === 'next' || part.text === 'last') && next?.kind === 'number' && after?.kind === 'days') {
      words.push('in', 'the', part.text, next.text, 'days');
      at += 2;
      continue;
    }
    if (part.kind === 'number' && next?.kind === 'days' && (next.text === 'within' || next.text === 'ago')) {
      words.push(...(next.text === 'within' ? ['in', 'the', 'next', part.text, 'days'] : ['older', 'than', part.text, 'days']));
      at += 1;
      continue;
    }
    if (part.kind === 'test' && part.text === 'over' && next?.kind === 'number' && after?.kind === 'days' && after.text === 'unit' && last?.kind !== 'days') {
      words.push('older', 'than', next.text, 'days');
      at += 2;
      continue;
    }
    if (part.kind === 'join') {
      // Only between two tests: the 并 of 并标红 joins nothing.
      if (words.length && next !== undefined) words.push(part.text);
      continue;
    }
    if (part.kind === 'test' || part.kind === 'follows' || part.kind === 'rank' || isThing(part)) words.push(part.text);
    // What is left (到, 之间, 以, 开头, 天 alone) says nothing the reader knows.
    else words.push('?');
  }
  return words;
}

/** The words of the look: colors, with what they paint, and font styles. */
function lookWords(parts: Part[]): string[] {
  const words: string[] = [];
  let painted: 'text' | 'fill' | null = null;
  let isPale = false;
  let colorAt = -1;
  for (const part of parts) {
    if (part.kind === 'style') words.push(part.text);
    else if (part.kind === 'paint') {
      // 红字 names the color first; 字体标红 names it after.
      if (colorAt === words.length - 1 && colorAt >= 0 && painted === null) words.push(part.text);
      else painted = part.text;
      colorAt = -1;
    } else if (part.kind === 'color') {
      if (part.text === 'light') isPale = true;
      else {
        if (isPale) words.push('light');
        words.push(part.text);
        isPale = false;
        if (painted) words.push(painted);
        colorAt = painted ? -1 : words.length - 1;
        painted = null;
      }
    }
  }
  return words;
}

/** The sentence in the rule reader's English, or `null` to read it as typed. */
export function chineseRuleWords(typed: string, holds: TableHolds): string | null {
  if (!/\p{sc=Han}/u.test(typed)) return null;
  const parts = partsOf(typed.normalize('NFKC'), namesOf(holds));
  if (parts === null) return null;
  const said = parts.filter((part) => part.kind !== 'filler');
  const isLook = (part: Part) => part.kind === 'color' || part.kind === 'paint' || part.kind === 'style';
  const tests = said.filter((part) => !isLook(part) && part.kind !== 'rows' && part.kind !== 'scale');
  if (said.some((part) => part.kind === 'scale')) {
    const [column] = tests;
    return tests.length === 1 && column?.kind === 'column' ? `color scale on ${column.text}` : null;
  }
  const words = testWords(tests);
  if (words.length === 0 || words.includes('?')) return null;
  const rows = said.some((part) => part.kind === 'rows') ? ['highlight', 'whole', 'row'] : [];
  return [...rows, ...words, ...lookWords(said.filter(isLook))].join(' ');
}
