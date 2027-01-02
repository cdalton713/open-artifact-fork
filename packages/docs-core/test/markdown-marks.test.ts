import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isAtom, type Marks, parseMarkdown, parseMarkdownInline } from '../src/index.ts';

let serial = 0;
const ids = { take: () => `m.${++serial}` };

/** `text` as its runs: `[words, marks]`. */
function runs(text: string, inline = parseMarkdownInline(text, ids)): [string, string][] {
  const out: [string, string][] = [];
  for (const item of inline) {
    if (isAtom(item)) continue;
    const marks = Object.keys((item.marks ?? {}) as Marks).sort().join('+');
    if (out.at(-1)?.[1] === marks) out.at(-1)![0] += item.ch;
    else out.push([item.ch, marks]);
  }
  return out;
}

describe('bold, italic and struck words in markdown', () => {
  it('ends bold that opens on code where it was closed, not at a later run', () => {
    assert.deepEqual(runs('**`.step`（跨 CAD 工业交换格式）**：可带入其他软件，不过**不会携带历史树**，也无法导出为 `STEP`。'), [
      ['.step', 'bold+code'],
      ['（跨 CAD 工业交换格式）', 'bold'],
      ['：可带入其他软件，不过', ''],
      ['不会携带历史树', 'bold'],
      ['，也无法导出为 ', ''],
      ['STEP', 'code'],
      ['。', ''],
    ]);
    assert.deepEqual(runs('特别提醒，**`STEP` 导出文件中可能残留底层数据**，建议改用 `STL` 或 `3MF`。').slice(0, 4), [['特别提醒，', ''], ['STEP', 'bold+code'], [' 导出文件中可能残留底层数据', 'bold'], ['，建议改用 ', '']]);
    assert.deepEqual(runs('*`a`* ~~`b`~~ ==`c`== `d`'), [['a', 'code+italic'], [' ', ''], ['b', 'code+strike'], [' ', ''], ['c', 'code+highlight'], [' ', ''], ['d', 'code']]);
    assert.deepEqual(runs('**``a`b`` c** and `d`'), [['a`b', 'bold+code'], [' c', 'bold'], [' and ', ''], ['d', 'code']]);
    const [item] = parseMarkdown('- **`.stl`（通用）**：几何\n- **`.step`（跨 CAD）**：带入，不过**不会**，为 `STEP`。', ids)[0]!.children!.slice(1);
    assert.deepEqual(runs('', item!.children![0]!.inline)[1], ['（跨 CAD）', 'bold']);
  });

  it('ends one that opens on an escaped character after it', () => {
    assert.deepEqual(runs('*\\*note* here'), [['*note', 'italic'], [' here', '']]);
    assert.deepEqual(runs('**\\`tick** and `code`'), [['`tick', 'bold'], [' and ', ''], ['code', 'code']]);
  });

  it('needs no space between bold and Chinese words or marks', () => {
    for (const [text, bold] of [
      ['这是**重点（说明）**后面', '重点（说明）'],
      ['他说**“可以”**然后走了', '“可以”'],
      ['前文**《书名》**后文', '《书名》'],
      ['**注意：**后面的话', '注意：'],
      ['价格是**￥100**元', '￥100'],
      ['한국어**강조(설명)**입니다', '강조(설명)'],
      ['これは**「強調」**です', '「強調」'],
    ] as const)
      assert.deepEqual(runs(text).filter(([, marks]) => marks).map(([words, marks]) => [words, marks]), [[bold, 'bold']], text);
  });

  it('leaves marks that open nothing as they were typed', () => {
    for (const text of ['2 ** 3', '****', '**', 'a ** b', '**`a`', '**`a']) assert.equal(runs(text).filter(([, marks]) => marks.includes('bold')).length, 0, text);
  });
});
