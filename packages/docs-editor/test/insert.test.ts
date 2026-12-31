import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { useAnnouncer } from '@openartifactsai/editor-kit';
import type { DocEnum, DocEnumOption, DocFile } from '@openartifactsai/runtime/doc-api';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState, TextSelection, type Transaction } from 'prosemirror-state';
import { schema } from '../src/editor/schema.ts';
import { addMonths, dateFromWords, isoDate, monthGrid, parseIsoDate } from '../src/insert/dates.ts';
import {
  type Draft,
  addDraftOption,
  draftOf,
  emptyDraft,
  finishDraft,
  moveDraftOption,
  pickableOptions,
  resolveTyped,
  retiredByEdit,
  toastOptionName,
  canAddOption,
  shownOptions,
  templateRowLabel,
  unusedTemplates,
  enumOfTemplate,
  withOption,
} from '../src/insert/dropdown-model.ts';
import { emojiNamed, searchEmoji } from '../src/insert/emoji.ts';
import { languagesFor } from '../src/insert/languages.ts';
import { mentionOptions } from '../src/insert/mentions.ts';
import { activeTrigger, findTrigger, insertKey, insertMenusPlugin, insertState } from '../src/insert/plugin.ts';
import { FEATURED_COUNT, ORDERED_ITEMS, type SlashPlace, slashItems, slashPlace } from '../src/insert/slash-items.ts';

const { nodes, marks } = schema;
const para = (...content: (string | PMNode)[]) => nodes.paragraph!.create(null, content.map(part => (typeof part === 'string' ? schema.text(part) : part)));
const doc = (...blocks: PMNode[]) => nodes.doc!.create(null, blocks);

/** A state with the caret at the end of the first block's text. */
function caretAtEnd(block: PMNode): EditorState {
  const d = doc(block);
  return EditorState.create({ doc: d, selection: TextSelection.create(d, 1 + block.content.size) });
}

const trigger = (text: string) => findTrigger(caretAtEnd(para(text)));
const anywhere: SlashPlace = { inTable: false, inQuoteOrItem: false, canPickImage: true, canFootnote: true, canStartFormula: true };
const labels = (list: readonly { label: string }[]) => list.map(item => item.label);
const option = (name: string, order: number, disabled = false, color?: string): DocEnumOption => ({ name, order, disabled, ...(color ? { color } : {}) });

describe('typeahead triggers', () => {
  it('opens the slash menu at a word start only', () => {
    assert.deepEqual(trigger('/'), { kind: 'slash', from: 1, to: 2, query: '' });
    assert.deepEqual(trigger('see /tab'), { kind: 'slash', from: 5, to: 9, query: 'tab' });
    assert.equal(trigger('and/or'), null);
    assert.equal(trigger('a / '), null);
  });

  it('opens the slash menu after Chinese or Japanese text, which puts no space before it', () => {
    assert.deepEqual(trigger('本周进展/'), { kind: 'slash', from: 5, to: 6, query: '' });
    assert.equal(trigger('见下表/表格')?.query, '表格');
    for (const text of ['好的。/', '其中：/', '（一）/', '「结论」/', 'まとめ/', 'データ/', '𠮷/']) assert.equal(trigger(text)?.kind, 'slash', text);
  });

  it('keeps the slash shut inside English words, addresses and dates', () => {
    for (const text of ['and/or', 'https://example.com/docs/', '2026/12/22', 'price (USD)/', '第 3/', 'km/h']) assert.equal(trigger(text), null, text);
  });

  it('takes the Chinese keyboard’s `、` as `/` only where it cannot be a list comma: at the start of a line', () => {
    assert.deepEqual(trigger('、'), { kind: 'slash', from: 1, to: 2, query: '' });
    assert.equal(trigger('、表格')?.query, '表格');
    for (const text of ['苹果、', '苹果、香蕉', 'a 、', ' 、']) assert.equal(trigger(text), null, text);
    const long = '、'.padEnd(60, '好');
    assert.equal(trigger(long), null);
  });

  it('takes the full-width `／` as `/`', () => {
    assert.equal(trigger('／')?.kind, 'slash');
    assert.equal(trigger('本周进展／表格')?.query, '表格');
  });

  it('takes a few spaced words, as in `/code py`', () => {
    assert.equal(trigger('/code py')?.query, 'code py');
    assert.equal(trigger('/a b c d e'), null);
  });

  it('opens mentions, but not inside an email address', () => {
    assert.deepEqual(trigger('hi @ma'), { kind: 'mention', from: 4, to: 7, query: 'ma' });
    assert.equal(trigger('mail me@ex')?.kind, undefined);
  });

  it('opens emoji after a colon and two letters', () => {
    assert.deepEqual(trigger('nice :sm'), { kind: 'emoji', from: 6, to: 9, query: 'sm' });
    assert.equal(trigger('nice :s'), null);
    assert.equal(trigger('10:30'), null);
  });

  it('opens emoji right after scripts written without spaces, full-width signs, brackets, quotes and emoji', () => {
    for (const before of ['你好', 'こんにちは', 'カタカナ', 'ขอบคุณ', 'ຂອບໃຈ', 'អរគុណ', 'မင်္ဂလာပါ', '，', '！', '：', '(', '[', '{', '"', '“', '‘', "'", '😀', '❤️', '👍🏽', '🇫🇷', '']) {
      assert.equal(trigger(`${before}:smil`)?.query, 'smil', before);
    }
    for (const before of ['abc', 'a', 'é', '7', '한국어', ')', '.']) assert.equal(trigger(`${before}:smil`), null, before);
    const chip = nodes.date!.create({ ts: '2026-11-18' });
    assert.equal(findTrigger(caretAtEnd(para(chip, ':sm')))?.query, 'sm');
    assert.equal(trigger(`${'a'.repeat(30)}:${'b'.repeat(40)}`), null);
  });

  it('takes a name that starts with a number or a sign', () => {
    assert.equal(trigger('nice :+1')?.query, '+1');
    assert.equal(trigger('nice :100')?.query, '100');
  });

  it('is off in code', () => {
    const block = nodes.codeBlock!.create(null, schema.text('/'));
    assert.equal(findTrigger(caretAtEnd(block)), null);
    assert.equal(findTrigger(caretAtEnd(para(schema.text('a /', [marks.code!.create()])))), null);
  });

  it('takes the trigger typed last', () => {
    assert.equal(trigger('@ann /h')?.kind, 'slash');
    assert.equal(trigger('/x @an')?.kind, 'mention');
  });
});

describe('menu state', () => {
  const start = () => {
    const d = doc(para('a'));
    return EditorState.create({ doc: d, selection: TextSelection.create(d, 2), plugins: [insertMenusPlugin()] });
  };
  const type = (state: EditorState, text: string) => state.apply(state.tr.insertText(text));

  it('follows typing, resets the highlighted row as the query changes, and stays shut once dismissed', () => {
    let state = type(start(), ' /');
    assert.deepEqual(activeTrigger(state), { kind: 'slash', from: 3, to: 4, query: '' });
    state = state.apply(state.tr.setMeta(insertKey, { index: 2 }));
    assert.equal(insertState(state)?.index, 2);
    state = type(state, 'h');
    assert.equal(insertState(state)?.index, 0);
    state = state.apply(state.tr.setMeta(insertKey, { dismiss: true }));
    assert.equal(activeTrigger(state), null);
    state = type(state, 'e');
    assert.equal(activeTrigger(state), null);
    state = type(state, ' ');
    state = type(state, '/');
    assert.equal(activeTrigger(state)?.from, 7);
  });

  const near = (text: string, caret = text.length) => {
    const d = doc(para(text), para('end'));
    return EditorState.create({ doc: d, selection: TextSelection.create(d, 1 + caret), plugins: [insertMenusPlugin()] });
  };
  const caretTo = (state: EditorState, at: number) => state.apply(state.tr.setSelection(TextSelection.create(state.doc, at)));
  const query = (state: EditorState) => activeTrigger(state)?.query ?? null;

  it('opens emoji after Chinese, or for a number, only for someone typing it', () => {
    for (const text of ['你好:smil', '比分 :10', '比分 :+1']) {
      assert.equal(query(near(text)), null, `${text}, there from the start`);
      assert.equal(query(caretTo(near(text, 0), 1 + text.length)), null, `${text}, the caret put there`);
      const typed = [...text.slice(-2)].reduce(type, near(text.slice(0, -2)));
      assert.equal(query(typed), text.split(':')[1], `${text}, typed`);
      const pasted = near(text.slice(0, -2));
      assert.equal(query(pasted.apply(pasted.tr.insertText(text.slice(-2)).setMeta('paste', true).setMeta('uiEvent', 'paste'))), null, `${text}, pasted`);
      assert.equal(query(pasted.apply(pasted.tr.insertText(text.slice(-2)).setMeta('uiEvent', 'drop'))), null, `${text}, dropped`);
    }
    assert.equal(query(near('hi :smil')), 'smil');
  });

  it('keeps an emoji menu that typing opened: letters taken back, text changed before it, the caret back in place', () => {
    let state = type(type(near('你好:smi'), 'l'), 'e');
    state = state.apply(state.tr.delete(state.selection.from - 1, state.selection.from));
    assert.equal(query(state), 'smil');
    state = state.apply(state.tr.insertText('大家', 1));
    assert.equal(query(state), 'smil');
    const at = state.selection.from;
    state = caretTo(state, 2);
    assert.equal(query(state), null);
    assert.equal(query(caretTo(state, at)), 'smil');
    state = caretTo(state, 2);
    state = type(state, 'x');
    assert.equal(query(caretTo(state, at + 1)), null);
  });

  it('keeps an open picker on its chip as text moves it, and drops it with the chip', () => {
    let state = start();
    state = state.apply(state.tr.replaceSelectionWith(nodes.date!.create({ ts: '2026-11-18' })));
    state = state.apply(state.tr.setMeta(insertKey, { open: { kind: 'date', pos: 2 } }));
    state = state.apply(state.tr.insertText('xy', 1));
    assert.equal(insertState(state)?.picker?.pos, 4);
    state = state.apply(state.tr.delete(4, 5));
    assert.equal(insertState(state)?.picker, null);
  });
});

describe('slash items', () => {
  it('leads with headings, table and dropdown, then the rest A to Z', () => {
    assert.deepEqual(labels(ORDERED_ITEMS.slice(0, FEATURED_COUNT)), ['Heading 1', 'Heading 2', 'Heading 3', 'Table', 'Dropdown']);
    assert.deepEqual(labels(ORDERED_ITEMS.slice(FEATURED_COUNT)), ['Bulleted list', 'Checklist', 'Code block', 'Date', 'Divider', 'Embed a video link', 'Footnote', 'Image or video', 'Inline formula', 'Numbered list', 'Quote', 'Table of contents', 'Toggle list']);
  });

  it('lists everything for an empty query', () => {
    assert.deepEqual(labels(slashItems('', anywhere)), labels(ORDERED_ITEMS));
  });

  it('filters by label start and by keyword', () => {
    assert.deepEqual(labels(slashItems('he', anywhere)), ['Heading 1', 'Heading 2', 'Heading 3']);
    assert.deepEqual(labels(slashItems('todo', anywhere)), ['Checklist']);
    assert.deepEqual(labels(slashItems('hr', anywhere)), ['Divider']);
    assert.deepEqual(labels(slashItems('bullet list', anywhere)), ['Bulleted list']);
    assert.deepEqual(labels(slashItems('horizontal rule', anywhere)), ['Divider']);
    assert.deepEqual(slashItems('zzzz', anywhere), []);
  });

  it('offers the dropdown templates from three letters', () => {
    assert.deepEqual(labels(slashItems('st', anywhere)).includes('Dropdown · Status'), false);
    assert.deepEqual(labels(slashItems('sta', anywhere)), ['Dropdown · Status', 'Dropdown']);
    assert.deepEqual(labels(slashItems('prio', anywhere)), ['Dropdown · Priority']);
  });

  it('offers a code block in a named language', () => {
    assert.deepEqual(labels(slashItems('code py', anywhere)), ['Code block · Python']);
    assert.deepEqual(labels(slashItems('py', anywhere)), ['Code block · Python']);
    assert.ok(labels(slashItems('ts', anywhere)).includes('Code block · TypeScript'));
    assert.deepEqual(labels(slashItems('code', anywhere))[0], 'Code block');
  });

  it('leaves out what does not fit the place', () => {
    const inTable = labels(slashItems('', { ...anywhere, inTable: true }));
    for (const left of ['Heading 1', 'Table', 'Divider', 'Quote', 'Code block']) assert.ok(!inTable.includes(left), left);
    assert.ok(inTable.includes('Checklist'));
    assert.ok(!labels(slashItems('', { ...anywhere, canPickImage: false })).includes('Image or video'));
    // A video is found by its own words, and the one item picks pictures and videos alike.
    assert.deepEqual(labels(slashItems('movie', anywhere)), ['Image or video']);
    assert.ok(!labels(slashItems('', { ...anywhere, inQuoteOrItem: true })).includes('Quote'));
  });

  it('says what went in, and nothing when the page stayed as it was', () => {
    /** Runs an item at a caret after `text` (its last two characters the typed `/x`); answers what was said. */
    const run = (query: string, label: string, block: PMNode = para('/x')) => {
      useAnnouncer.setState({ message: '' });
      let state = caretAtEnd(block);
      const view = {
        get state() {
          return state;
        },
        dispatch(tr: Transaction) {
          state = state.apply(tr);
        },
        focus() {},
      };
      const end = state.selection.from;
      slashItems(query, anywhere).find(item => item.label === label)!.run(view as never, { from: end - 2, to: end });
      return useAnnouncer.getState().message;
    };
    assert.equal(run('toc', 'Table of contents'), 'Inserted Table of contents');
    assert.equal(run('he', 'Heading 2'), 'Inserted Heading 2');
    assert.equal(run('code py', 'Code block · Python'), 'Inserted Code block · Python');
    assert.equal(run('quote', 'Quote'), 'Quote on');
    assert.equal(run('date', 'Date'), 'Inserted Date');
    // Inside a code block no code block goes in: nothing is said.
    assert.equal(run('code', 'Code block', nodes.codeBlock!.create(null, schema.text('/x'))), '');
  });

  it('reads the place from the caret', () => {
    const cell = nodes.cell!.createAndFill()!;
    const table = nodes.table!.create(null, [nodes.tableRow!.create(null, [cell])]);
    const d = doc(table);
    let paraPos = -1;
    d.descendants((node, pos) => {
      if (paraPos < 0 && node.type === nodes.paragraph) paraPos = pos;
    });
    const state = EditorState.create({ doc: d, selection: TextSelection.create(d, paraPos + 1) });
    assert.equal(slashPlace(state).inTable, true);
    const quote = doc(nodes.blockquote!.create(null, [para('x')]));
    assert.equal(slashPlace(EditorState.create({ doc: quote, selection: TextSelection.create(quote, 3) })).inQuoteOrItem, true);
  });
});

describe('code languages', () => {
  it('needs two letters and finds aliases and slash words', () => {
    assert.deepEqual(languagesFor('p'), []);
    assert.deepEqual(
      languagesFor('ya').map(language => language.key),
      ['yaml'],
    );
    assert.deepEqual(
      languagesFor('js').map(language => language.key),
      ['javascript', 'json'],
    );
    assert.deepEqual(
      languagesFor('diag').map(language => language.key),
      ['mermaid'],
    );
  });
});

describe('emoji', () => {
  it('puts the exact name first, then names starting with it', () => {
    const hits = searchEmoji('smile');
    assert.equal(hits[0]?.code, 'smile');
    assert.equal(hits[0]?.emoji, '😄');
    assert.ok(searchEmoji('s').length <= 50);
    assert.deepEqual(searchEmoji(''), []);
  });

  it('then takes names with the word inside, unless that is all there is', () => {
    const codes = searchEmoji('smile').map(hit => hit.code);
    assert.deepEqual(codes.slice(0, 1), ['smile']);
    assert.ok(codes.indexOf('smile_cat') < codes.indexOf('sweat_smile'));
    assert.ok(codes.every(code => code.startsWith('smile') || code.includes('_smile')));
    assert.deepEqual(searchEmoji('mouth'), []);
  });

  it('lists the common ones first, and each emoji once', () => {
    assert.deepEqual(
      searchEmoji('hear')
        .slice(0, 3)
        .map(hit => hit.emoji),
      ['❤️', '😍', '♥️'],
    );
    const thumbs = searchEmoji('+1');
    assert.deepEqual(
      thumbs.map(hit => hit.emoji),
      ['👍'],
    );
    for (const query of ['sm', 'he', 'fla']) {
      const found = searchEmoji(query).map(hit => hit.emoji);
      assert.equal(new Set(found).size, found.length, query);
    }
  });
});

describe('emoji by the names other apps have for them', () => {
  it('says those names when several of an emoji match', () => {
    assert.deepEqual(searchEmoji('thin')[0], { code: 'thinking_face', emoji: '🤔' });
    assert.equal(searchEmoji('face').findIndex(hit => hit.code === 'face_with_monocle'), 1);
  });

  it('finds them in the menu and as a name typed out', () => {
    const names = { thinking_face: '🤔', face_with_monocle: '🧐', large_yellow_circle: '🟡', large_green_circle: '🟢', medal: '🏅', check: '✅', shipit: '🚢' };
    for (const [name, emoji] of Object.entries(names)) {
      assert.equal(emojiNamed(name), emoji);
      assert.deepEqual(searchEmoji(name)[0], { code: name, emoji });
    }
    assert.equal(emojiNamed('constructor'), null);
  });
});

describe('dates', () => {
  const wednesday = new Date(2026, 10, 18);

  it('keeps local days as YYYY-MM-DD', () => {
    assert.equal(isoDate(wednesday), '2026-11-18');
    assert.equal(isoDate(parseIsoDate('2026-02-01')!), '2026-02-01');
    assert.equal(parseIsoDate('2026-02-30'), null);
    assert.equal(parseIsoDate(null), null);
    assert.equal(isoDate(addMonths(new Date(2026, 0, 31), 1)), '2026-02-28');
  });

  it('lays out six weeks from the first day of the week', () => {
    const grid = monthGrid(2026, 10, 0, '2026-11-18');
    assert.equal(grid.length, 42);
    assert.equal(grid[0]!.iso, '2026-11-01');
    assert.equal(grid.filter(day => day.inMonth).length, 30);
    assert.deepEqual(
      grid.filter(day => day.isToday).map(day => day.iso),
      ['2026-11-18'],
    );
    const mondays = monthGrid(2026, 10, 1, '');
    assert.equal(mondays[0]!.iso, '2026-10-26');
  });

  it('reads the words people type', () => {
    assert.equal(dateFromWords('today', wednesday), '2026-11-18');
    assert.equal(dateFromWords('Tomorrow', wednesday), '2026-11-19');
    assert.equal(dateFromWords('yesterday', wednesday), '2026-11-17');
    assert.equal(dateFromWords('fri', wednesday), '2026-11-20');
    assert.equal(dateFromWords('wednesday', wednesday), '2026-11-25');
    assert.equal(dateFromWords('2027-01-05', wednesday), '2027-01-05');
    assert.equal(dateFromWords('fr', wednesday), null);
    assert.equal(dateFromWords('soon', wednesday), null);
  });
});

describe('dropdown lists', () => {
  const status: DocEnum = { id: 'e1', name: 'Status', options: [option('Todo', 1), option('Done', 2, false, 'olive'), option('Old', 0, true)] };

  it('shows options by order and keeps their positions', () => {
    assert.deepEqual(
      shownOptions(status.options).map(entry => entry.index),
      [2, 0, 1],
    );
    assert.deepEqual(
      pickableOptions(status.options, null, '').map(entry => entry.option.name),
      ['Todo', 'Done'],
    );
    assert.deepEqual(
      pickableOptions(status.options, 2, '').map(entry => entry.option.name),
      ['Old', 'Todo', 'Done'],
    );
    assert.deepEqual(
      pickableOptions(status.options, null, 'do').map(entry => entry.option.name),
      ['Todo', 'Done'],
    );
  });

  it('picks, adds, or refuses typed text', () => {
    assert.deepEqual(resolveTyped(status.options, ' done '), { kind: 'pick', index: 1 });
    assert.deepEqual(resolveTyped(status.options, 'Blocked'), { kind: 'add', name: 'Blocked' });
    // A retired name can be added again: it comes back rather than being picked.
    assert.deepEqual(resolveTyped(status.options, 'old'), { kind: 'add', name: 'old' });
    assert.deepEqual(resolveTyped(status.options, '  '), { kind: 'none' });
    // A name typed into the menu is kept to 80 characters.
    assert.deepEqual(resolveTyped(status.options, 'x'.repeat(100)), { kind: 'add', name: 'x'.repeat(80) });
    assert.equal(canAddOption(status.options, 'Old'), true);
    assert.equal(canAddOption(status.options, 'todo'), false);
  });

  it('brings a retired option back in its place, last in order', () => {
    const next = withOption(status, 'old');
    assert.equal(next.index, 2);
    assert.equal(next.options.length, 3);
    assert.deepEqual(next.options[2], { ...status.options[2], name: 'old', order: 3, disabled: false });
  });

  it('names the options an edit deleted, for its undo toast', () => {
    const retired = status.options.map((option, index) => (index === 0 ? { ...option, disabled: true } : option));
    assert.deepEqual(retiredByEdit(status.options, retired), [0]);
    assert.deepEqual(retiredByEdit(status.options, status.options), []);
    assert.deepEqual(retiredByEdit(status.options, status.options.map(option => ({ ...option, disabled: true }))), status.options.flatMap((option, index) => (option.disabled ? [] : [index])), 'every option an edit deleted');
    assert.equal(toastOptionName('Ready\u200f\u0007'), 'Ready');
    assert.equal(toastOptionName('x'.repeat(41)), `${'x'.repeat(39)}…`);
    assert.equal(toastOptionName('x'.repeat(40)), 'x'.repeat(40));
  });

  it('adds an option at the end, last in order', () => {
    const next = withOption(status, 'Blocked');
    assert.equal(next.index, 3);
    assert.equal(next.options.length, 4);
    assert.deepEqual(next.options[3], { name: 'Blocked', order: 3, disabled: false });
  });

  it('edits a draft without moving saved options', () => {
    let draft: Draft = draftOf(status);
    draft = addDraftOption(draft);
    draft.options[3]!.name = 'Blocked';
    draft = addDraftOption(draft);
    draft = moveDraftOption(draft, 3, 0);
    draft.options[0]!.name = '';
    const saved = finishDraft(draft, status);
    assert.deepEqual(
      saved.options.map(entry => entry.name),
      ['Todo', 'Done', 'Old', 'Blocked'],
    );
    assert.equal(saved.options[3]!.order, 0);
    assert.equal(saved.options[2]!.disabled, true);
    assert.equal(saved.name, 'Status');
  });

  it('saves a new option in the colour it was shown in, and leaves the others to their names', () => {
    let draft: Draft = { ...emptyDraft(), name: 'Verdict' };
    draft.options[0]!.name = 'Pass';
    draft = addDraftOption(draft);
    draft.options[1]!.name = ' Fail ';
    assert.deepEqual(finishDraft(draft, null), {
      name: 'Verdict',
      options: [
        { name: 'Pass', order: 0, disabled: false, color: 'olive' },
        { name: 'Fail', order: 1, disabled: false, color: 'poppy' },
      ],
    });
    const list: DocEnum = { id: 'e2', name: 'Verdict', options: [option('Pass', 0), option('Later', 1, false, 'green')] };
    assert.deepEqual(finishDraft(addDraftOption(draftOf(list)), list).options, [
      { name: 'Pass', order: 0, disabled: false },
      { name: 'Later', order: 1, disabled: false, color: 'olive' },
    ]);
  });

  it('offers the templates the doc has no list for', () => {
    assert.deepEqual(
      unusedTemplates([status]).map(template => template.name),
      ['Priority', 'Yes / No', 'Approval', 'Health', 'Size'],
    );
  });

  it('finds a list made from a template under its English name, whatever the reader’s language', () => {
    assert.equal(enumOfTemplate([status], { name: '状态', english: 'Status', options: [] }), status);
    assert.equal(enumOfTemplate([], { name: '状态', english: 'Status', options: [] }), null);
  });

  it('a template row says when its list is being made, and when making it failed', () => {
    assert.equal(templateRowLabel('Status', {}), 'Status');
    assert.equal(templateRowLabel('Status', { busy: 'Status' }), 'Creating…');
    assert.equal(templateRowLabel('Status', { failed: 'Status' }), 'Create failed — retry');
    assert.equal(templateRowLabel('Priority', { failed: 'Status' }), 'Priority', 'only the row that failed says so');
    assert.equal(templateRowLabel('Status', { busy: 'Status', failed: 'Status' }), 'Creating…', 'a retry under way says so');
  });
});

describe('mentions', () => {
  const tab = (id: string, name: string, order: string): DocFile => ({ id, name, order, rev: 1, content: { kind: 'node', id: `n-${id}`, engine: 'prose' } });
  const world = {
    people: [
      { id: 'u1', name: 'Mara Quinn' },
      { id: 'u2', name: 'Dev Patel' },
    ],
    files: [tab('t2', 'Notes', 'b'), tab('t1', 'Plan', 'a')],
    enums: [{ id: 'e1', name: 'Priority', options: [] }],
    today: new Date(2026, 10, 18),
  };

  it('lists people, the agent, dates and tabs for an empty query', () => {
    const all = mentionOptions('', world);
    assert.deepEqual(labels(all), ['Mara Quinn', 'Dev Patel', 'Agent', 'Date', "Today's date", "Tomorrow's date", "Yesterday's date", 'Plan', 'Notes']);
    assert.deepEqual([...new Set(all.map(entry => entry.section))], ['People', 'Agent', 'Dates', 'Tabs']);
  });

  it('puts Ask Agent first, in place of the plain Agent mention, when the agent can be asked', () => {
    const all = mentionOptions('', { ...world, askAgent: () => {} });
    assert.deepEqual(labels(all).slice(0, 3), ['Ask Agent', 'Mara Quinn', 'Dev Patel']);
    assert.equal(labels(all).filter(label => label === 'Agent').length, 0);
  });

  it('matches any word of a name', () => {
    assert.deepEqual(labels(mentionOptions('qu', world)), ['Mara Quinn']);
    assert.deepEqual(labels(mentionOptions('ag', world)), ['Agent']);
    assert.deepEqual(labels(mentionOptions('\u5c0f', { ...world, agentName: '\u5c0f\u5b9d' })), ['\u5c0f\u5b9d']);
    assert.deepEqual(labels(mentionOptions('ag', { ...world, agentName: '\u5c0f\u5b9d', askAgent: () => {} })), ['Ask \u5c0f\u5b9d']);
    assert.deepEqual(labels(mentionOptions('ag', { ...world, askAgent: () => {} })), ['Ask Agent']);
    assert.deepEqual(labels(mentionOptions('no', world)), ['Notes']);
  });

  it('finds dates and dropdowns by name', () => {
    assert.deepEqual(labels(mentionOptions('tom', world)), ["Tomorrow's date"]);
    assert.deepEqual(
      mentionOptions('fri', world).map(entry => entry.id),
      ['date-2026-11-20'],
    );
    assert.deepEqual(
      mentionOptions('pri', world).map(entry => entry.section),
      ['Dropdowns'],
    );
  });
});
