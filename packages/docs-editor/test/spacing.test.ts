/** Spaces between Chinese or Japanese and Latin letters or digits: where they are missing, and how they are written in a doc. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Mark, Node as PMNode } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { schema } from '../src/editor/schema.ts';
import { hasCjk, missingSpaces, missingSpacesIn, writeSpaces } from '../src/spacing/rules.ts';

const { nodes, marks } = schema;

function spaced(text: string): string {
  let out = '';
  let from = 0;
  for (const at of missingSpaces(text)) {
    out += `${text.slice(from, at)} `;
    from = at;
  }
  return out + text.slice(from);
}

const run = (text: string, ...on: Mark[]) => schema.text(text, on);
const line = (...content: PMNode[]) => nodes.paragraph!.create(null, content);
const docOf = (...blocks: PMNode[]) => nodes.doc!.create(null, blocks);

function spacedDoc(doc: PMNode): PMNode {
  const { tr } = EditorState.create({ doc });
  const after = writeSpaces(tr, missingSpacesIn(doc)).doc;
  after.check();
  assert.deepEqual(missingSpacesIn(after), [], 'a second run adds nothing');
  return after;
}

describe('spaces around Latin text', () => {
  it('adds the missing ones, and none the second time', () => {
    const cases: Array<[string, string]> = [
      ['用AI智能体', '用 AI 智能体'],
      ['hello你好', 'hello 你好'],
      ['于3月10日开始', '于 3 月 10 日开始'],
      ['增长10%左右', '增长 10% 左右'],
      ['用C++和C#写', '用 C++ 和 C# 写'],
      ['去café坐坐', '去 café 坐坐'],
      ['支持iOS/安卓App和Web', '支持 iOS/安卓 App 和 Web'],
      ['新しいAIの機能', '新しい AI の機能'],
      ['12月にサーバーAPIをテスト', '12 月にサーバー API をテスト'],
      ['𠮷野家A套餐', '𠮷野家 A 套餐'],
      ['已经 OK 了', '已经 OK 了'],
      ['你好，AI。好的（API）！', '你好，AI。好的（API）！'],
      ['Plain English, 100% of it.', 'Plain English, 100% of it.'],
    ];
    for (const [text, want] of cases) {
      assert.equal(spaced(text), want);
      assert.equal(spaced(want), want, `again: ${want}`);
    }
  });

  it('keeps addresses, paths, placeholders and Korean as they are', () => {
    const cases: Array<[string, string]> = [
      ['详见https://example.com/页面a.html。看AI', '详见 https://example.com/页面a.html。看 AI'],
      ['看https://ios.com链接', '看 https://ios.com 链接'],
      ['打开docs/设计v2.md看', '打开 docs/设计v2.md 看'],
      ['在/Users/me/文档v2/里', '在/Users/me/文档v2/里'],
      ['内容带有%s的内容', '内容带有%s的内容'],
      ['见guide.md#标题', '见 guide.md#标题'],
      ['AI가 大韓A 좋다', 'AI가 大韓 A 좋다'],
      ['2박3일', '2박3일'],
      ['日本語AIテストと2026年、한국어test（韩文保持不变）', '日本語 AI テストと 2026 年、한국어test（韩文保持不变）'],
      ['用AI学한국어', '用 AI 学한국어'],
      ['中文里提到한국어还有AI功能', '中文里提到한국어还有 AI 功能'],
      ['中文里出现AI가时', '中文里出现 AI가时'],
      ['请看한국어test说明', '请看한국어test 说明'],
    ];
    for (const [text, want] of cases) {
      assert.equal(spaced(text), want);
      assert.equal(spaced(want), want, `again: ${want}`);
    }
  });

  it('reads a long paragraph with no spaces in good time', () => {
    const text = '用智能体写一段很长的话AI'.repeat(4000);
    const from = performance.now();
    assert.equal(missingSpaces(text).length, 7999);
    assert.ok(performance.now() - from < 2000);
  });

  it('formats a space as the text on both sides is, and leaves code alone', () => {
    const bold = marks.bold!.create();
    const code = marks.code!.create();
    const after = spacedDoc(
      docOf(
        line(run('用'), run('AI智能体', bold), run('写')),
        line(run('先用'), run('npm装', code), run('再跑'), run('run()', code), run('即可')),
        nodes.codeBlock!.create(null, schema.text('// 用AI写')),
      ),
    );
    assert.equal(after.textBetween(0, after.content.size, '\n'), '用 AI 智能体写\n先用 npm装再跑 run() 即可\n// 用AI写');
    const first = after.child(0);
    assert.deepEqual([0, 1, 2, 3].filter(index => index < first.childCount).map(index => [first.child(index).text, first.child(index).marks.length]), [['用 ', 0], ['AI 智能体', 1], ['写', 0]]);
    const second = after.child(1);
    const inCode: string[] = [];
    second.forEach(child => void (child.marks.length && inCode.push(child.text!)));
    assert.deepEqual(inCode, ['npm装', 'run()']);
  });

  it('spaces a link’s words, but never inside a linked address', () => {
    const link = marks.link!.create({ href: 'https://a.com/x' });
    const after = spacedDoc(docOf(line(run('见'), run('AI指南', link), run('和'), run('https://a.com/页x', link), run('的说明'))));
    assert.equal(after.textContent, '见 AI 指南和 https://a.com/页x 的说明');
    const linked: string[] = [];
    after.child(0).forEach(child => void (child.marks.length && linked.push(child.text!)));
    assert.deepEqual(linked, ['AI 指南', 'https://a.com/页x']);
  });

  it('works in lists and tables, and leaves open suggestions as they are', () => {
    const added = marks.suggestIns!.create({ suggestId: 's1' });
    const cell = nodes.cell!.create(null, line(run('共3行')));
    const after = spacedDoc(
      docOf(
        nodes.list!.create(null, nodes.listItem!.create(null, line(run('第1项')))),
        nodes.table!.create(null, nodes.tableRow!.create(null, cell)),
        line(run('用'), run('AI写', added), run('B稿')),
        nodes.paragraph!.create({ suggestId: 's2', suggestOp: 'ins' }, run('用AI')),
      ),
    );
    assert.equal(after.textBetween(0, after.content.size, '\n'), '第 1 项\n共 3 行\n用AI写B 稿\n用AI');
  });

  it('is offered for text with Chinese or Japanese only', () => {
    assert.deepEqual(['plain', '한국어', '中', 'か', '，'].map(hasCjk), [false, false, true, true, false]);
  });
});
