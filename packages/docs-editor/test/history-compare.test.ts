import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Block, DocState, Inline, Marks } from '@openartifactsai/docs-core';
import type { DocSuggestion, DocVersion } from '@openartifactsai/runtime/doc-api';
import { type Comparison, attrsSummary, compareVersions, hasChanges, marksSummary, nodeLabel, shortLink, stepChange, textSummary } from '../src/history/compare.ts';
import { diffSequences, tokensOf } from '../src/history/tokens.ts';
import { againstLabel, changesLabel, compareStatus, compareTarget, isFirstSaved } from '../src/history/compare-target.ts';
import { EditorState } from 'prosemirror-state';
import type { DecorationSet } from 'prosemirror-view';
import { changeAttrs, changesPlugin, blockDropped, previewDocOf } from '../src/history/preview-doc.ts';
import { afterCopy, copyMembers, copyName, safeTabName } from '../src/history/copy.ts';
import { learnNames } from '../src/app/people.ts';
import { discardSentence, restoreNote } from '../src/history/restore-note.ts';
import type { Preview } from '../src/history/store.ts';

let next = 0;
const chars = (text: string, sess = 'a', marks?: Marks): Inline[] => Array.from(text).map(ch => ({ id: `${sess}.${++next}`, ch, ...(marks ? { marks } : {}) }));
const para = (id: string, text: string | Inline[], attrs?: Record<string, unknown>): Block => ({ id, type: 'paragraph', ...(attrs ? { attrs } : {}), inline: typeof text === 'string' ? chars(text) : text });
const doc = (...blocks: Block[]): DocState => ({ rev: 1, blocks });

const BLOCK_SIGN = { ins: '+ ', del: '- ', chg: '* ', move: '> ', moved: '~ ', fmt: '' } as const;
const INLINE_SIGN = { ins: '+', del: '-', fmt: '=' } as const;

/** The compared doc as text: added words in [+…], dropped ones in [-…], reformatted in [=…], whole blocks prefixed. */
function shown(compared: Comparison): string[] {
  const look = (id: string | undefined) => (id ? compared.parts[id]?.look : undefined);
  const line = (block: Block): string => {
    const own = look(block.suggest?.id);
    const prefix = own ? BLOCK_SIGN[own] : '';
    if (block.children) return prefix + block.children.map(line).join(' | ');
    let out = '';
    let open: string | null = null;
    for (const item of block.inline ?? []) {
      const part = look(item.suggest?.id);
      const sign = part && part in INLINE_SIGN && !(own === 'ins' || own === 'del') ? INLINE_SIGN[part as keyof typeof INLINE_SIGN] : null;
      if (sign !== open) {
        if (open) out += ']';
        if (sign) out += `[${sign}`;
        open = sign;
      }
      out += 'ch' in item ? item.ch : '*';
    }
    if (open) out += ']';
    return prefix + out;
  };
  return compared.blocks.map(line);
}

const summaries = (compared: Comparison) => compared.changes.map(change => `${change.kind}: ${change.summary}`);

describe('comparing versions', () => {
  it('marks the words added and dropped inside a kept block, as one change', () => {
    const compared = compareVersions(doc(para('p1', 'The quick fox')), doc(para('p1', 'The slow brown fox')));
    assert.deepEqual(shown(compared), ['The [-quick][+slow brown] fox']);
    assert.deepEqual(summaries(compared), ['replace: Text replaced']);
  });

  it('compares Chinese and Japanese by word too, though nothing stands between the words', () => {
    const words = (was: string, now: string) => shown(compareVersions(doc(para('p1', was)), doc(para('p1', now))));
    assert.deepEqual(words('登录页面', '设置页面'), ['[-登录][+设置]页面']);
    assert.deepEqual(words('来週の予定', '来月の予定'), ['[-来週][+来月]の予定']);
    assert.deepEqual(words('来週', '来月'), ['[-来週][+来月]']);
    assert.deepEqual(words('データをサーバーに送る', 'データをサービスに送る'), ['データを[-サーバー][+サービス]に送る']);
    assert.deepEqual(words('API登录v2', 'API设置v2'), ['API[-登录][+设置]v2']);
    assert.deepEqual(words('ไปโรงเรียนวันนี้', 'ไปโรงเรียนพรุ่งนี้'), ['ไปโรงเรียน[-วัน][+พรุ่ง]นี้']);
  });

  it('takes an amount, a time, a contraction, an address and an emoji for one word each', () => {
    const split = (text: string) => {
      const items = chars(text);
      return tokensOf(items).map(token => items.slice(token.from, token.to).flatMap(item => ('ch' in item ? [item.ch] : [])).join(''));
    };
    assert.deepEqual(split('Up 3.5%, to $1,000.'), ['Up', ' ', '3.5%', ',', ' ', 'to', ' ', '$', '1,000', '.']);
    assert.deepEqual(split('don’t go at 10:30'), ['don’t', ' ', 'go', ' ', 'at', ' ', '10:30']);
    assert.deepEqual(split('https://example.com/a state-of-the-art'), ['https', ':', '/', '/', 'example.com', '/', 'a', ' ', 'state', '-', 'of', '-', 'the', '-', 'art']);
    assert.deepEqual(split('増加3.5%、1,000円'), ['増加', '3.5%', '、', '1,000', '円']);
    assert.deepEqual(split('👨‍👩‍👧👍🏽🇯🇵🇫🇷❤️'), ['👨‍👩‍👧', '👍🏽', '🇯🇵', '🇫🇷', '❤️']);
    assert.deepEqual(split('a  \n b'), ['a', '  \n ', 'b']);
    assert.deepEqual(split('x'.repeat(5000)).map(word => word.length), [...Array<number>(19).fill(256), 136]);
  });

  it('keeps what both sides of a change say after all', () => {
    const words = (was: string | Inline[], now: string | Inline[]) => shown(compareVersions(doc(para('p1', was)), doc(para('p1', now))));
    // One letter more, and the school is told into other words.
    assert.deepEqual(words('ไปโรงเรียนวันนี้', 'ไปโรงเรียนนวันนี้'), ['ไปโรงเรียน[-วัน][+นวัน]นี้']);
    assert.deepEqual(words('a   b', 'a b'), ['a [-  ]b']);
    assert.deepEqual(words([...chars('data'), { id: 'br', atom: 'hardBreak' }, ...chars('base')], 'database'), ['data[-*]base']);
    assert.deepEqual(words('a b c d', 'a x y d'), ['a [-b c][+x y] d']);
  });

  it('keeps a chip or a full stop between two words of Chinese out of either', () => {
    const chip: Inline = { id: 'chip', atom: 'date', attrs: { value: '2026-12-30' } };
    const compared = compareVersions(doc(para('p1', [...chars('登'), chip, ...chars('录。')])), doc(para('p1', [...chars('登'), chip, ...chars('录了。')])));
    assert.deepEqual(shown(compared), ['登*录[+了]。']);
  });

  it('compares whole words, and gives each change its own id', () => {
    const compared = compareVersions(doc(para('p1', 'Ship on Friday at noon')), doc(para('p1', 'Ship Monday at noon sharp')));
    assert.deepEqual(shown(compared), ['Ship [-on Friday][+Monday] at noon[+ sharp]']);
    assert.deepEqual(summaries(compared), ['replace: Text replaced', 'ins: Text added']);
    const ids = compared.changes.map(change => change.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  it('marks blocks added and dropped, in place, worded by their kind', () => {
    const before = doc(para('p1', 'one'), { id: 'hr', type: 'horizontalRule' }, para('p3', 'three'));
    const after = doc(para('p1', 'one'), para('p3', 'three'), para('p4', 'four', { heading: 2 }));
    const compared = compareVersions(before, after);
    assert.deepEqual(shown(compared), ['one', '- ', 'three', '+ four']);
    assert.deepEqual(summaries(compared), ['del: Divider deleted', 'ins: Heading 2 added']);
  });

  it('reads a paragraph written over whole (new ids) as its changed words', () => {
    const compared = compareVersions(doc(para('p1', 'keep'), para('p2', 'Ship on Friday')), doc(para('p1', 'keep'), para('n9', 'Ship on Monday')));
    assert.deepEqual(shown(compared), ['keep', 'Ship on [-Friday][+Monday]']);
  });

  it('names a table of contents added or dropped', () => {
    const contents: Block = { id: 'toc', type: 'codeBlock', attrs: { language: 'toc' }, inline: [] };
    assert.deepEqual(summaries(compareVersions(doc(para('p1', 'one')), doc(para('p1', 'one'), contents))), ['ins: Table of contents added']);
    assert.deepEqual(summaries(compareVersions(doc(para('p1', 'one'), contents), doc(para('p1', 'one')))), ['del: Table of contents deleted']);
  });

  it('draws a dropped table of contents as taken out, and words typed into one over its edits', () => {
    const contents: Block = { id: 'toc', type: 'codeBlock', attrs: { language: 'toc' }, inline: [] };
    const dropped = previewDocOf(compareVersions(doc(para('p1', 'one'), contents), doc(para('p1', 'one'))));
    assert.deepEqual(dropped.changes.map(range => [range.look, range.summary, range.noted]), [['del', 'Table of contents removed', undefined]]);
    // The card it is drawn as says so: no note over it. Its decoration tells the node view it was dropped; an added one's doesn't.
    assert.equal(changeAttrs(dropped.changes[0]!, false)['data-diff-note'], undefined);
    const plugin = changesPlugin(dropped.changes);
    const found = (plugin.props.decorations!.call(plugin, EditorState.create({ doc: dropped.doc, plugins: [plugin] })) as DecorationSet).find();
    assert.equal(blockDropped(found), true);
    const added = previewDocOf(compareVersions(doc(para('p1', 'one')), doc(para('p1', 'one'), contents)));
    const addedPlugin = changesPlugin(added.changes);
    assert.equal(blockDropped((addedPlugin.props.decorations!.call(addedPlugin, EditorState.create({ doc: added.doc, plugins: [addedPlugin] })) as DecorationSet).find()), false);

    const typed = compareVersions(doc(para('p1', 'one'), contents), doc(para('p1', 'one'), { ...contents, inline: chars('intro') }));
    assert.deepEqual(summaries(typed), ['ins: Text added']);
    const drawn = previewDocOf(typed);
    const note = drawn.changes.find(range => range.block)!;
    assert.deepEqual([note.look, note.summary, note.noted, note.change], ['chg', 'Text inside the table of contents changed — edits below', true, typed.changes[0]!.id]);
    // A code block's words changing say nothing more.
    const code: Block = { id: 'c1', type: 'codeBlock', attrs: { language: 'js' }, inline: chars('let a') };
    assert.equal(previewDocOf(compareVersions(doc(code), doc({ ...code, inline: chars('let b') }))).changes.some(range => range.block), false);
  });

  it('reads one block of a kind replaced by one of another kind in its place as one change', () => {
    const list: Block = { id: 'l1', type: 'list', attrs: { kind: 'bullet' }, children: [{ id: 'i1', type: 'listItem', children: [para('lp', 'first point')] }] };
    const contents: Block = { id: 'toc', type: 'codeBlock', attrs: { language: 'toc' }, inline: [] };
    const compared = compareVersions(doc(para('p1', 'one'), list, para('p3', 'three')), doc(para('p1', 'one'), contents, para('p3', 'three')));
    assert.deepEqual(summaries(compared), ['replace: Bulleted list replaced with table of contents']);
    const parts = Object.values(compared.parts).map(part => [part.look, part.summary, part.noted ?? false]);
    assert.deepEqual(parts, [
      ['del', 'Replaced by the table of contents below', true],
      ['ins', 'Bulleted list replaced with table of contents', false],
    ]);
    // Its words are drawn once, over the list, not over each item in it.
    assert.deepEqual(previewDocOf(compared).changes.filter(range => range.noted).map(range => range.summary), ['Replaced by the table of contents below']);
    // Among other blocks dropped and added: what was dropped comes first, so it points down.
    const quote: Block = { id: 'q1', type: 'blockquote', children: [para('qp', 'a quote')] };
    const table: Block = { id: 't1', type: 'table', children: [{ id: 'r1', type: 'tableRow', children: [{ id: 'c1', type: 'cell', children: [para('cp', 'cell')] }] }] };
    const amid = compareVersions(doc(para('p1', 'one'), para('p2', 'gone'), quote), doc(para('p1', 'one'), table, para('p9', 'new words here')));
    assert.ok(Object.values(amid.parts).some(part => part.summary === 'Replaced by the table below'), JSON.stringify(amid.parts));
    assert.ok(summaries(amid).includes('replace: Quote replaced with table'));
    // Two of each, or the same words: dropped and added. The same kind: compared inside.
    const items = (id: string, text: string): Block => ({ id, type: 'list', attrs: { kind: 'bullet' }, children: [{ id: `${id}i`, type: 'listItem', children: [para(`${id}p`, text)] }] });
    const asQuote = (id: string, text: string): Block => ({ id, type: 'blockquote', children: [para(`${id}p`, text)] });
    assert.deepEqual(summaries(compareVersions(doc(items('a', 'x')), doc(items('b', 'y')))), ['replace: Text replaced']);
    assert.deepEqual(summaries(compareVersions(doc(items('a', 'same words')), doc(asQuote('b', 'same words')))), ['del: Bulleted list deleted', 'ins: Quote added']);
    assert.deepEqual(summaries(compareVersions(doc(items('a', 'x'), items('b', 'y')), doc(contents))), ['del: Bulleted list deleted', 'del: Bulleted list deleted', 'ins: Table of contents added']);
  });

  /** The changes when new paragraphs (new ids) stand where the old ones did, between two that stayed. */
  const between = (was: string[], now: string[]) =>
    compareVersions(doc(para('p1', 'keep'), ...was.map((text, i) => para(`o${i}`, text)), para('p2', 'stay')), doc(para('p1', 'keep'), ...now.map((text, i) => para(`n${i}`, text)), para('p2', 'stay')));

  it('compares one paragraph with the one put in its place, however little they share', () => {
    const few = between(['Budget review'], ['Lunch at noon']);
    assert.deepEqual(shown(few), ['keep', '[-Budget review][+Lunch at noon]', 'stay']);
    assert.deepEqual(summaries(few), ['replace: Text replaced']);
    // Only the particles are left: still the changed words of one paragraph.
    assert.deepEqual(summaries(between(['今日は天気がいいです。'], ['明日は会議が長いです。'])), ['replace: Text replaced', 'replace: Text replaced', 'replace: Text replaced']);
  });

  it('strikes a paragraph written anew whole, with the new one after it, as one change', () => {
    const anew = between(['私たちのチームは来週の会議で新しい計画を発表する予定です。'], ['この製品の価格は昨年の秋に大きな変更を加えられた結果です。']);
    assert.deepEqual(shown(anew), ['keep', '- 私たちのチームは来週の会議で新しい計画を発表する予定です。', '+ この製品の価格は昨年の秋に大きな変更を加えられた結果です。', 'stay']);
    assert.deepEqual(summaries(anew), ['replace: Paragraph replaced']);
    assert.deepEqual(new Set(Object.values(anew.parts).map(part => part.change)).size, 1);
    assert.deepEqual(summaries(between(['今天的天气很好。'], ['会议在下午开始。'])), ['replace: Paragraph replaced']);
    // The same paragraph (the same id), all its words written over.
    assert.deepEqual(summaries(compareVersions(doc(para('p1', 'The weather is nice today.')), doc(para('p1', 'Budget cuts begin on Monday.')))), ['replace: Paragraph replaced']);
    assert.deepEqual(summaries(compareVersions(doc(para('p1', 'The weather is nice today.', { heading: 2 })), doc(para('p1', 'Budget cuts begin on Monday.', { heading: 2 })))), ['replace: Heading 2 replaced']);
  });

  it('pairs several paragraphs by what they say, not by their place or the particles they share', () => {
    assert.deepEqual(shown(between(['今日は天気がいいです。', '猫が庭で寝ている。'], ['会議は午後に始まります。', '予算が足りない。'])), [
      'keep',
      '- 今日は天気がいいです。',
      '- 猫が庭で寝ている。',
      '+ 会議は午後に始まります。',
      '+ 予算が足りない。',
      'stay',
    ]);
    assert.deepEqual(shown(between(['今日は天気がいいです。'], ['明日は会議が長いです。', '今日は天気がとてもいいです。'])), ['keep', '+ 明日は会議が長いです。', '今日は天気が[+とても]いいです。', 'stay']);
    assert.deepEqual(shown(between(['The team will present the plan next week.', 'Lunch at noon'], ['Budget cuts begin on Monday.', 'The team will present the budget next week.'])), [
      'keep',
      '+ Budget cuts begin on Monday.',
      'The team will present the [-plan][+budget] next week.',
      '- Lunch at noon',
      'stay',
    ]);
    // One that reads the same is itself, though its id is new: only the other one changed.
    assert.deepEqual(summaries(between(['same words here', 'gone for good now'], ['same words here'])), ['del: Paragraph deleted']);
  });

  it('leaves a paragraph that went somewhere else in the doc out of the pairs', () => {
    const quote = (...children: Block[]): Block => ({ id: 'q', type: 'blockquote', children });
    const compared = compareVersions(doc(para('p1', 'carry this over'), quote(para('qp', 'said'))), doc(para('n1', 'carry that over'), quote(para('qp', 'said'), para('p1', 'carry this over'))));
    assert.deepEqual(summaries(compared), ['del: Paragraph deleted', 'ins: Paragraph added', 'ins: Paragraph added']);
  });

  it('compares a list written again item by item', () => {
    const list = (id: string, ...texts: string[]): Block => ({ id, type: 'list', attrs: { kind: 'bullet' }, children: texts.map((text, i) => ({ id: `${id}${i}`, type: 'listItem', children: [para(`${id}${i}p`, text)] })) });
    const compared = compareVersions(doc(list('a', 'Milk and eggs', 'Bread')), doc(list('b', 'Oat milk and eggs', 'Bread', 'Butter')));
    assert.deepEqual(summaries(compared), ['replace: Text replaced', 'ins: List item added']);
  });

  it('compares inside kept containers', () => {
    const item = (id: string, text: string): Block => ({ id, type: 'listItem', children: [para(`${id}p`, text)] });
    const before = doc({ id: 'l', type: 'list', attrs: { kind: 'bullet' }, children: [item('i1', 'a'), item('i2', 'b')] });
    const after = doc({ id: 'l', type: 'list', attrs: { kind: 'bullet' }, children: [item('i1', 'a'), item('i3', 'c'), item('i2', 'b!')] });
    const compared = compareVersions(before, after);
    assert.deepEqual(shown(compared), ['a | + + c | b[+!]']);
    assert.deepEqual(summaries(compared), ['ins: List item added', 'ins: Text added']);
  });

  it('marks formatting-only changes as formatting, not as words dropped and added', () => {
    const before = doc(para('p1', [...chars('make '), ...chars('this'), ...chars(' bold')]));
    const after = doc(para('p1', [...chars('make '), ...chars('this', 'a', { bold: true }), ...chars(' bold')]));
    const compared = compareVersions(before, after);
    assert.deepEqual(shown(compared), ['make [=this] bold']);
    assert.deepEqual(summaries(compared), ['fmt: Bold added']);
  });

  it('words a block whose kind or settings changed', () => {
    const before = doc(para('p1', 'Title'), { id: 'l', type: 'list', attrs: { kind: 'bullet' }, children: [{ id: 'i', type: 'listItem', children: [para('ip', 'x')] }] });
    const after = doc(para('p1', 'Title', { heading: 1 }), { id: 'l', type: 'list', attrs: { kind: 'ordered' }, children: [{ id: 'i', type: 'listItem', children: [para('ip', 'x')] }] });
    const compared = compareVersions(before, after);
    assert.deepEqual(shown(compared), ['* Title', '* x']);
    assert.deepEqual(summaries(compared), ['chg: Paragraph → Heading 1', 'chg: Bulleted list → Numbered list']);
  });

  it('draws a moved block where it went, with a note where it was, as one change', () => {
    const before = doc(para('a', 'alpha'), para('b', 'beta'), para('c', 'gamma'));
    const after = doc(para('b', 'beta'), para('c', 'gamma'), para('a', 'alpha!'));
    const compared = compareVersions(before, after);
    assert.deepEqual(shown(compared), ['~ Moved ↓', 'beta', 'gamma', '> alpha[+!]']);
    assert.deepEqual(summaries(compared), ['move: Moved; Text added']);
    const [move] = compared.changes;
    assert.ok(Object.values(compared.parts).every(part => part.change === move!.id));
  });

  it('says when nothing changed', () => {
    const blocks = [para('p1', 'same')];
    assert.equal(hasChanges(compareVersions(doc(...blocks), doc(...blocks))), false);
    assert.equal(hasChanges(compareVersions(doc(...blocks), doc(para('p1', 'same!')))), true);
  });

  it('finds the longest common run', () => {
    const ops = diffSequences([...'abcdef'], [...'abxdeyf']).map(step => step.op[0]).join('');
    assert.equal(ops, 'ssdissis');
  });
});

describe('words for changes', () => {
  it('words text and inline items', () => {
    assert.equal(textSummary('ins', chars('hi')), 'Text added');
    assert.equal(textSummary('del', [{ id: 'm', atom: 'mention', attrs: { user: 'x' } }]), 'Mention deleted');
    assert.equal(textSummary('replace', [{ id: 'm', atom: 'media' }, { id: 'n', atom: 'media' }]), 'Image replaced');
    assert.equal(textSummary('ins', [{ id: 'm', atom: 'media' }, { id: 'n', atom: 'date' }]), 'Content added');
  });

  it('words formatting', () => {
    assert.equal(marksSummary(undefined, { bold: true, italic: true }), 'Bold added, Italic added');
    assert.equal(marksSummary({ strike: true }, undefined), 'Strikethrough removed');
    assert.equal(marksSummary(undefined, { highlight: '' }), 'Yellow highlight added');
    assert.equal(marksSummary({ highlight: 'yellow' }, { highlight: 'green' }), 'Highlight yellow → green');
    assert.equal(marksSummary(undefined, { textColor: 'red' }), 'Red text color added');
    assert.equal(marksSummary(undefined, { textColor: 'red#c53030' }), '#C53030 text color added');
    assert.equal(marksSummary({ highlight: 'yellow' }, { highlight: 'blue#103070' }), 'Highlight yellow → #103070');
    assert.equal(marksSummary(undefined, { link: 'https://example.com/a?b=1' }), 'Link added: https://example.com/a');
    assert.equal(marksSummary({ link: 'https://a.com' }, { link: 'https://b.com' }), 'Link changed: https://a.com → https://b.com');
    assert.equal(marksSummary({ bold: true }, { bold: true }), null);
    assert.equal(shortLink('mailto:me@example.com'), 'mailto:me@example.com');
  });

  it('words a size, a font and raised or lowered text', () => {
    assert.equal(marksSummary(undefined, { fontSize: '14' }), 'Font size 14 added');
    assert.equal(marksSummary({ fontSize: '10.5' }, undefined), 'Font size 10.5 removed');
    assert.equal(marksSummary({ fontSize: '11' }, { fontSize: '18' }), 'Font size 11 → 18');
    assert.equal(marksSummary(undefined, { fontSize: 'huge' }), 'Font size added');
    assert.equal(marksSummary({ fontSize: '11' }, { fontSize: '10.3' }), 'Font size changed');
    assert.equal(marksSummary(undefined, { fontFamily: 'times' }), 'Times New Roman font added');
    assert.equal(marksSummary({ fontFamily: 'helvetica' }, { fontFamily: 'mono' }), 'Font Helvetica → Mono');
    assert.equal(marksSummary({ fontFamily: 'comic' }, undefined), 'Font removed');
    assert.equal(marksSummary(undefined, { baseline: 'super' }), 'Superscript added');
    assert.equal(marksSummary({ baseline: 'sub' }, undefined), 'Subscript removed');
    assert.equal(marksSummary({ baseline: 'super' }, { baseline: 'sub' }), 'Superscript → Subscript');
    assert.equal(marksSummary(undefined, { bold: true, fontSize: '12', baseline: 'sub' }), 'Bold added, Font size 12 added, Subscript added');
  });

  it('names a changed table look and paragraph spacing when comparing versions', () => {
    const cell = (id: string, text: string): Block => ({ id, type: 'cell', children: [para(`${id}p`, text)] });
    const table = (attrs?: Record<string, unknown>): Block => ({ id: 't', type: 'table', ...(attrs ? { attrs } : {}), children: [{ id: 'r', type: 'tableRow', children: [cell('c1', 'a'), cell('c2', 'b')] }] });
    const compared = compareVersions(doc(para('p', 'Hello'), table()), doc(para('p', 'Hello', { lineSpacing: 150 }), table({ align: 'full', borders: 'none' })));
    assert.deepEqual(summaries(compared), ['chg: Line spacing: default → 1.5', 'chg: Table alignment: none → full page width; Table borders: all → none']);
  });

  it('words block settings', () => {
    assert.equal(attrsSummary({ type: 'codeBlock' }, { type: 'codeBlock', attrs: { language: 'js' } }), 'Code language: plain → js');
    assert.equal(attrsSummary({ type: 'codeBlock', attrs: { language: 'js' } }, { type: 'codeBlock', attrs: { language: 'toc' } }), 'Code block → Table of contents');
    assert.equal(attrsSummary({ type: 'codeBlock', attrs: { language: 'toc' } }, { type: 'codeBlock' }), 'Table of contents → Code block');
    assert.equal(attrsSummary({ type: 'listItem', attrs: { checked: false } }, { type: 'listItem', attrs: { checked: true } }), 'Checked');
    assert.equal(attrsSummary({ type: 'cell', attrs: { colspan: 1 } }, { type: 'cell', attrs: { colspan: 2, header: true } }), 'Made header cell; Merged cells');
    assert.equal(attrsSummary({ type: 'embed', attrs: { src: 'a' } }, { type: 'embed', attrs: { src: 'b' } }), 'Embed changed');
    assert.equal(attrsSummary({ type: 'paragraph', attrs: {} }, { type: 'paragraph' }), null);
    assert.equal(attrsSummary({ type: 'paragraph' }, { type: 'paragraph', attrs: { align: 'justify', lineSpacing: 115 } }), 'Text alignment: none → justified; Line spacing: default → 1.15');
    assert.equal(attrsSummary({ type: 'paragraph', attrs: { lineSpacing: 100, indent: 36 } }, { type: 'paragraph', attrs: { lineSpacing: 200, indent: 40 } }), 'Indent: 1 → 40 pt; Line spacing: single → double');
    assert.equal(attrsSummary({ type: 'paragraph', attrs: { spaceBefore: 0 } }, { type: 'paragraph', attrs: { spaceBefore: 12, spaceAfter: 6 } }), 'Space before: default → 12 pt; Space after: default → 6 pt');
    assert.equal(attrsSummary({ type: 'table' }, { type: 'table', attrs: { align: 'full', borders: 'horizontal' } }), 'Table alignment: none → full page width; Table borders: all → row lines only');
    assert.equal(attrsSummary({ type: 'table', attrs: { borders: 'none' } }, { type: 'table', attrs: { borders: 'odd' } }), 'Table changed');
  });
});

describe('stepping through changes', () => {
  it('goes to the first change first, and wraps at either end', () => {
    assert.equal(stepChange(-1, 3, 1), 0);
    assert.equal(stepChange(2, 3, 1), 0);
    assert.equal(stepChange(-1, 3, -1), 2);
    assert.equal(stepChange(0, 3, -1), 2);
    assert.equal(stepChange(1, 3, -1), 0);
    assert.equal(stepChange(-1, 0, 1), -1);
  });

  it('counts the changes since or in the version', () => {
    assert.equal(changesLabel(1, 'previous'), '1 change in this version');
    assert.equal(changesLabel(4, 'current'), '4 changes since this version');
    assert.equal(changesLabel(2, 'restored'), '2 changes in this version');
  });
});

describe('what a preview is compared with', () => {
  const versions: DocVersion[] = [
    { rev: 9, by: 'human', user: 'u', at: '2026-11-18T10:00:00Z' },
    { rev: 7, by: 'human', user: 'u', at: '2026-11-18T09:00:00Z', restoredFrom: 3 },
    { rev: 5, by: 'agent', at: '2026-11-18T08:00:00Z' },
  ];
  const preview = (rev: number, base: number | null, current = false): Preview => ({ tab: 't', rev, base, at: '', current, count: 1, row: `r${rev}` });

  it('compares with the previous version, the current one, or the version a restore brought back', () => {
    assert.deepEqual(compareTarget(preview(5, null), versions, 'previous', 'previous'), { against: 'previous', before: null, after: 5, restore: false, restoredFrom: null, firstSaved: false });
    assert.deepEqual(compareTarget(preview(5, null), versions, 'current', 'previous'), { against: 'current', before: 5, after: 9, restore: false, restoredFrom: null, firstSaved: false });
    assert.deepEqual(compareTarget(preview(7, 5), versions, 'current', 'restored'), { against: 'restored', before: 3, after: 7, restore: true, restoredFrom: 3, firstSaved: false });
    assert.equal(compareTarget(preview(9, 7, true), versions, 'current', 'previous').against, 'previous');
  });

  it('says where the comparison stands', () => {
    const target = compareTarget(preview(7, 5), versions, 'previous', 'restored');
    assert.equal(compareStatus(target, { kind: 'shown', count: 0 }), 'Identical to the restored version');
    assert.equal(compareStatus(compareTarget(preview(5, 3), versions, 'current', 'previous'), { kind: 'shown', count: 0 }), 'Identical to the current version');
    assert.equal(compareStatus(compareTarget(preview(5, 3), versions, 'previous', 'previous'), { kind: 'shown', count: 0 }), 'No changes');
    assert.equal(compareStatus(target, { kind: 'none' }), 'Nothing earlier to compare');
    assert.equal(compareStatus(target, { kind: 'failed' }), 'Couldn’t compare');
    assert.equal(compareStatus(compareTarget(preview(7, 5), versions, 'previous', 'previous'), { kind: 'shown', count: 2 }), 'Compared with the version before the restore');
    assert.equal(compareStatus(target, { kind: 'off' }), null);
  });

  it('compares the oldest version of a tab that started blank with the tab as first saved', () => {
    const oldest = compareTarget(preview(5, 1), versions, 'previous', 'previous');
    assert.deepEqual(oldest, { against: 'previous', before: 1, after: 5, restore: false, restoredFrom: null, firstSaved: true });
    assert.equal(compareStatus(oldest, { kind: 'shown', count: 2 }), 'Compared with the tab as first saved');
    assert.equal(compareStatus(oldest, { kind: 'shown', count: 0 }), 'No changes');
    assert.equal(againstLabel(oldest), 'vs first saved version');
    assert.equal(againstLabel(compareTarget(preview(5, 1), versions, 'current', 'previous')), 'vs current version');
    // A version kept at rev 1 is an ordinary previous version.
    const kept: DocVersion[] = [...versions, { rev: 1, by: 'system', at: '2026-11-18T07:00:00Z' }];
    assert.equal(compareTarget(preview(5, 1), kept, 'previous', 'previous').firstSaved, false);
    assert.equal(isFirstSaved(versions, 1), true);
    assert.equal(isFirstSaved(kept, 1), false);
    assert.equal(isFirstSaved(versions, 5), false);
  });
});

describe('drawing a compared version', () => {
  it('turns the change marks into ranges with their change ids, and leaves no suggestion behind', () => {
    const compared = compareVersions(doc(para('p1', 'The quick fox'), para('p2', 'gone')), doc(para('p1', 'The slow fox')));
    const { doc: drawn, changes } = previewDocOf(compared);
    assert.equal(drawn.textContent, 'The quickslow foxgone');
    assert.deepEqual(
      changes.map(change => [change.look, change.block, drawn.textBetween(change.from, change.to)]),
      [
        ['del', false, 'quick'],
        ['ins', false, 'slow'],
        ['del', true, 'gone'],
        ['del', false, 'gone'],
      ],
    );
    const [replaced, deleted] = compared.changes;
    assert.deepEqual(
      changes.map(change => change.change),
      [replaced!.id, replaced!.id, deleted!.id, deleted!.id],
    );
    let leftovers = 0;
    drawn.descendants(node => {
      if (node.attrs.suggestId || node.marks.some(mark => mark.type.name.startsWith('suggest'))) leftovers++;
    });
    assert.equal(leftovers, 0);
  });

  it('keeps a version’s own suggestions, and draws formatting changes with their summary', () => {
    const own: Inline[] = chars('kept').map(item => ({ ...item, suggest: { id: 's1', op: 'ins' } }));
    const compared = compareVersions(doc(para('p1', [...own, ...chars(' x')])), doc(para('p1', [...own, ...chars(' x', 'a', { italic: true })])));
    const { doc: drawn, changes } = previewDocOf(compared);
    assert.deepEqual(
      changes.map(change => [change.look, change.summary, drawn.textBetween(change.from, change.to)]),
      [['fmt', 'Italic added', ' x']],
    );
    let real = 0;
    drawn.descendants(node => {
      if (node.marks.some(mark => mark.attrs.suggestId === 's1')) real++;
    });
    assert.equal(real, 1);
  });
});

describe('restoring a version', () => {
  const suggestion = (id: string, by: string, extra: Partial<DocSuggestion> = {}): DocSuggestion => ({ id, by, at: '', mine: false, asOf: '', ...extra });
  const holding = (...ids: string[]) => doc(para('p1', ids.flatMap(id => chars('w').map(item => ({ ...item, suggest: { id, op: 'ins' as const } })))));

  it('says which open suggestions it discards, and by whom', () => {
    assert.equal(discardSentence(1, [], 0), 'Restoring will discard 1 open suggestion.');
    assert.equal(discardSentence(5, ['you', 'Agent'], 2), 'Restoring will discard 5 open suggestions, by you, Agent and 2 others.');
    const ana = { name: 'Ana' };
    const open = [suggestion('a', 'u_ana', ana), suggestion('b', 'me', { mine: true }), suggestion('c', 'agent', { via: 'agent' }), suggestion('d', 'u_bo', { name: 'Bo' }), suggestion('k', 'u_ana', ana)];
    assert.equal(restoreNote(open, holding('k')), 'Restoring will discard 4 open suggestions, by you, Ana and 2 others. 1 more will stay open as it stood in this version; anything added to it since is discarded.');
  });

  it('names people by name, never by their id', () => {
    assert.equal(restoreNote([suggestion('a', 'u_7f3a')], holding()), 'Restoring will discard 1 open suggestion.');
    learnNames({ u_7f3a: 'Dee' });
    assert.equal(restoreNote([suggestion('a', 'u_7f3a')], holding()), 'Restoring will discard 1 open suggestion, by Dee.');
  });

  it('names no one when it can’t tell who laid one', () => {
    assert.equal(restoreNote([suggestion('a', ''), suggestion('b', 'bo')], holding()), 'Restoring will discard 2 open suggestions.');
  });

  it('says when suggestions decided since come back', () => {
    assert.equal(restoreNote([], holding('old')), 'Suggestions that were open in this version are open again, even if someone accepted or rejected them since.');
    assert.equal(restoreNote([], holding()), null);
    assert.match(restoreNote([suggestion('a', 'ana')], null)!, /are open again/);
  });
});

describe('copying a version', () => {
  it('names the copy for its tab and time, as a tab name the doc takes', () => {
    assert.match(copyName('Plan', new Date(2026, 10, 18, 15, 4).toISOString(), 'en-US'), /^Plan \(version of Nov 18, 2026, 3:04\sPM\)$/);
    assert.equal(safeTabName(' a/b\tc '), 'a-b c');
    assert.equal(safeTabName('   '), 'Copy');
  });

  it('sends the blocks without their ids', () => {
    const members = copyMembers('Plan (copy)', doc(para('p1', 'Hello')));
    assert.equal(members.length, 2);
    assert.equal(JSON.stringify(members).includes('"bid"'), false);
    assert.equal(JSON.stringify(members).includes('p1'), false);
  });
});

describe('after a version is copied', () => {
  const from = { tab: 't', rev: 5, row: 'r5', count: 1 };

  it('opens the copy when its version is still shown', () => {
    assert.deepEqual(afterCopy(from, { tab: 't', rev: 5, row: 'r5' }), { open: true, title: 'Copy opened in a new tab' });
    assert.deepEqual(afterCopy({ ...from, row: 'g3', count: 3 }, { tab: 't', rev: 5, row: 'g3' }), { open: true, title: 'Opened a copy of the newest of 3 versions' });
  });

  it('only says it is made once the person went on to something else', () => {
    assert.deepEqual(afterCopy(from, null), { open: false, title: 'Copy created' });
    assert.deepEqual(afterCopy(from, { tab: 't', rev: 7, row: 'r7' }), { open: false, title: 'Copy created' });
    assert.deepEqual(afterCopy(from, { tab: 'u', rev: 5, row: 'r5' }), { open: false, title: 'Copy created' });
    assert.deepEqual(afterCopy({ ...from, row: 'g3', count: 3 }, { tab: 't', rev: 5, row: 'r5' }), { open: false, title: 'Copied the newest of 3 versions' });
  });
});

describe('naming blocks in a comparison', () => {
  it('calls a picture with its caption a captioned block', () => {
    assert.equal(nodeLabel({ type: 'figure' }), 'Captioned block');
    assert.equal(nodeLabel({ type: 'paragraph', attrs: { heading: 2 } }), 'Heading 2');
  });
});

describe('toggles in a change', () => {
  it('names a list of toggles and says when an item became one', () => {
    const item = (toggle?: true) => ({ id: 'i', type: 'listItem' as const, ...(toggle ? { attrs: { toggle } } : {}), children: [] });
    assert.equal(nodeLabel({ type: 'list', attrs: { kind: 'bullet' }, children: [item(true), item(true)] }), 'Toggle list');
    assert.equal(nodeLabel({ type: 'list', attrs: { kind: 'bullet' }, children: [item(true), item()] }), 'Bulleted list');
    assert.equal(attrsSummary(item(), item(true)), 'Made toggle');
    assert.equal(attrsSummary(item(true), item()), 'Made bullet');
  });
});
