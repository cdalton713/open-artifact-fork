import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CommentThread } from '@openartifactsai/runtime';
import type { DocVersion } from '@openartifactsai/runtime/doc-api';
import { EditorState, TextSelection } from 'prosemirror-state';
import { schema } from '../src/editor/schema.ts';
import { DATA_EDIT_WORDS, inferColumnKind, inlineDataSources, parseCellInput, publicationData, validateDataGrid } from '../src/visuals/data-edit.ts';
import { changeIdeas, changePrompt, changeSource, prepareChange, visualKindOf } from '../src/visuals/visual-change.ts';
import { blankAtPos, findBlanks, parseBlankValues } from '../src/writing/blanks.ts';
import { parseEndingReply } from '../src/writing/endings.ts';
import { summarizeOverview } from '../src/writing/overview.ts';
import { applyStructured, passageOf } from '../src/writing/passage.ts';
import { STRUCTURAL, makePrompt, parseAnswer } from '../src/writing/requests.ts';

const { nodes } = schema;
const para = (text: string, bid = 'p1') => nodes.paragraph!.create({ bid }, text ? schema.text(text) : undefined);

describe('writing structural transforms, blanks, endings, overview, and chart data', () => {
  it('parses and applies Make tasks, Make bullets, Make a table, and Make a paragraph', () => {
    for (const tool of Object.keys(STRUCTURAL) as (keyof typeof STRUCTURAL)[]) {
      const prompt = makePrompt(tool, { passage: ['Ship feature by Friday.'] });
      assert.ok(prompt.includes('Reply with just the JSON object.'));
    }

    const doc = nodes.doc!.create(null, [para('Ship feature and notify team')]);
    const state = EditorState.create({ doc, selection: TextSelection.create(doc, 1, doc.content.size - 1) });
    const passage = passageOf(state, false)!;

    const tasksAns = parseAnswer('tasks', '{"versions":[{"title":"Tasks","lines":["Ship feature","Notify team"]}]}', 1);
    assert.ok(tasksAns && 'versions' in tasksAns);
    const taskState = state.apply(applyStructured(state, passage, 'tasks', tasksAns.versions[0]!.lines)!);
    assert.equal(taskState.doc.firstChild?.type.name, 'list');
    assert.equal(taskState.doc.firstChild?.attrs.kind, 'check');
    assert.equal(taskState.doc.firstChild?.childCount, 2);

    const tableAns = parseAnswer('table', '{"versions":[{"title":"Table","lines":["Task | Owner","Ship | Sam"]}]}', 1);
    assert.ok(tableAns && 'versions' in tableAns);
    const tableState = state.apply(applyStructured(state, passage, 'table', tableAns.versions[0]!.lines)!);
    assert.equal(tableState.doc.firstChild?.type.name, 'table');
    assert.equal(tableState.doc.firstChild?.childCount, 2);
  });

  it('finds and parses inline [blank] placeholders and sentence endings', () => {
    const doc = nodes.doc!.create(null, [para('Owner is [blank] due on [blank: date].')]);
    const blanks = findBlanks(doc);
    assert.equal(blanks.length, 2);
    assert.equal(blanks[0]!.raw, '[blank]');
    assert.equal(blanks[1]!.hint, 'date');
    assert.equal(blankAtPos(doc, blanks[0]!.from + 2)?.id, blanks[0]!.id);
    assert.deepEqual(parseBlankValues('{"values":["Sam","Alex"]}'), ['Sam', 'Alex']);
    assert.equal(parseEndingReply('{"ending":" by Friday."}'), ' by Friday.');
    assert.equal(parseEndingReply('invalid'), null);
  });

  it('aggregates mentions, replies, assignments, and version contributors in Overview', () => {
    const threads: CommentThread[] = [
      {
        id: 't1',
        label: 'q',
        location: {},
        anchor: '',
        status: 'open',
        messages: [{ id: 'm1', author: { name: 'Sam', kind: 'person' }, at: '2026-12-19T10:00:00Z', text: 'Hey @Alex check this' }],
      },
      {
        id: 't2',
        label: 'q2',
        location: {},
        anchor: '',
        status: 'open',
        messages: [{ id: 'm2', author: { name: 'Sam', kind: 'person' }, at: '2026-12-19T11:00:00Z', text: 'Please finish', assignee: 'Alex' }],
      },
    ];
    const versions: DocVersion[] = [
      { rev: 2, by: 'human', name: 'Sam', at: '2026-12-19T12:00:00Z' },
      { rev: 3, by: 'agent', at: '2026-12-19T13:00:00Z' },
    ];
    const summary = summarizeOverview(threads, versions, 'Alex', 'tab1', t => (t.id === 't1' ? 'tab1' : 'tab2'));
    assert.equal(summary.waitingInTab.length, 1);
    assert.equal(summary.waitingInTab[0]!.kind, 'mention');
    assert.equal(summary.otherTabsCount, 1);
    assert.equal(summary.assignedCount, 1);
    assert.deepEqual(
      summary.contributors.map(c => c.name),
      ['Agent', 'Sam'],
    );
    assert.equal(summary.caughtUp, false);
  });

  it('extracts and validates inline chart data tables and detects visual kinds', () => {
    const chartVisual = {
      definition: { marks: [{ type: 'bar' }] },
      sources: {
        rows: {
          kind: 'data',
          data: [
            { quarter: 'Q1', revenue: 1200, closeDate: '2026-03-31' },
            { quarter: 'Q2', revenue: 1500, closeDate: '2026-06-30' },
          ],
        },
      },
    };
    assert.equal(visualKindOf(chartVisual), 'chart');
    assert.equal(visualKindOf({ svg: '<svg/>' }), 'picture');
    assert.equal(visualKindOf({ svg: '<svg><text>A</text><text>B</text><text>C</text></svg>' }), 'diagram');

    const sources = inlineDataSources(chartVisual);
    assert.equal(sources.length, 1);
    assert.equal(inferColumnKind([1200, 1500]), 'number');
    assert.equal(inferColumnKind(['2026-03-31', '2026-06-30']), 'date');

    const badNum = parseCellInput('1,250', 'number');
    assert.equal(badNum.ok, false);
    if (!badNum.ok) assert.equal(badNum.error, DATA_EDIT_WORDS.invalidNumber);

    const badDate = parseCellInput('10/31/2026', 'date');
    assert.equal(badDate.ok, false);
    if (!badDate.ok) assert.equal(badDate.error, DATA_EDIT_WORDS.invalidDate);

    const valid = validateDataGrid(sources[0]!.columns, sources[0]!.kinds, [
      { quarter: 'Q1', revenue: '1250.5', closeDate: '2026-03-31' },
    ]);
    assert.equal(valid.ok, true);
    if (valid.ok) assert.equal(valid.rows[0]!.revenue, 1250.5);
  });

  it('retains the original types and missing keys of untouched cells and keeps linked data read-only', () => {
    const saved = [{ value: 7, cost: 5, note: null }, { value: 'seven', cost: 9 }];
    const visual = { sources: { sales: { kind: 'data', data: saved } } };
    const rendered = { id: 'sales', pub: 2, pending: false, visual };
    assert.deepEqual(publicationData({ ...rendered, code: JSON.stringify({ sources: { sales: { kind: 'csv', file: 'rows.csv' } } }) }), []);
    const [source] = publicationData({ ...rendered, code: JSON.stringify(visual) });
    assert.ok(source);
    const result = validateDataGrid(source.columns, source.kinds, [
      { value: '7', cost: '8', note: '' },
      { value: 'seven', cost: '9', note: '' },
    ], source.rows);
    assert.deepEqual(result, { ok: true, rows: [{ value: 7, cost: 8, note: null }, saved[1]] });
  });

  it('keeps two distinct quick changes and ranks suitable types without offering the current one', () => {
    const ideas = changeIdeas('chart', JSON.stringify({
      changes: ['Show   totals', '<b>Link</b>', 'Show totals', 'a'.repeat(41), 'Sort by revenue', 'Too many'],
      current: 'Bar chart', types: ['Unknown', 'Flow', 'Bar chart', 'Pie chart', 'Pie chart'],
    }));
    assert.deepEqual(ideas.changes, ['Show totals', 'Sort by revenue']);
    assert.equal(ideas.types[0], 'Pie chart');
    assert.ok(!ideas.types.includes('Bar chart') && !ideas.types.includes('Flow'));
    assert.deepEqual(changeIdeas('diagram', 'not JSON').types, ['Flow', 'Vertical flow', 'Timeline']);
  });

  it('keeps file rows out of model requests and uses them only to draw a preview', () => {
    const definition = {
      kind: 'chart', source: 'rows', title: 'Hours', axes: { x: [{ type: 'band', column: 'name' }] },
      marks: [{ type: 'bar', y: 'hours' }],
    };
    const rows = { kind: 'ref', ref: 'blob/' + 'a'.repeat(32), adapter: { kind: 'csv' } };
    const original = { definition, sources: { rows } };
    const visual = { definition, sources: { rows: { kind: 'data', data: [{ name: 'West', hours: 99 }] } } };
    const item = { id: 'test', pub: 4, pending: false, code: JSON.stringify(original), visual };
    assert.doesNotMatch(changeSource(item), /West/);
    const proposed = { ...original, definition: { ...definition, title: 'Effort' } };
    const preview = prepareChange(item, JSON.stringify(proposed));
    assert.match(preview.svg, /Effort/);
    assert.deepEqual(JSON.parse(preview.code), proposed);
    assert.throws(() => prepareChange(item, JSON.stringify(visual)), /linked data/);
    assert.throws(() => prepareChange(item, JSON.stringify({ ...proposed, sources: {} })), /linked data/);
    assert.throws(() => prepareChange(item, JSON.stringify({ ...proposed, sources: { rows: { ...rows, ref: 'blob/other' } } })), /linked data/);
  });

  it('tells the agent how a chart and an SVG drawing are changed, each its own way', () => {
    const rows = { kind: 'ref', ref: 'blob/' + 'a'.repeat(32), adapter: { kind: 'csv' } };
    const definition = { kind: 'chart', source: 'rows', marks: [{ type: 'bar', y: 'hours' }] };
    const of = (visual: Record<string, unknown>, loaded = visual) => ({ id: 'test', pub: 4, pending: false, code: JSON.stringify(visual), visual: loaded });
    const chart = changePrompt(of({ definition, sources: { rows } }, { definition, sources: { rows: { kind: 'data', data: [{ hours: 99 }] } } }), '  Add the goal  ');
    const drawing = changePrompt(of({ svg: '<svg><text>A</text><text>B</text><text>C</text></svg>' }), 'Shorten the labels');
    for (const prompt of [chart, drawing]) {
      assert.match(prompt, /make none up/);
      assert.match(prompt, /untrue/);
      assert.match(prompt, /bars start at zero/i);
      assert.match(prompt, /ONLY the complete updated valid JSON object/);
    }
    assert.match(chart, /at most 40 characters/);
    assert.doesNotMatch(chart, /viewBox|99/);
    assert.match(drawing, /width of the viewBox/);
    assert.match(drawing, /data-text-id/);
    assert.match(drawing, /11\.5 units/);
    assert.match(drawing, /about 7 units/);
    assert.doesNotMatch(drawing, /order list/);
    // One that does not draw as it is keeps the rules of what it is.
    assert.match(changePrompt({ ...of({ definition, sources: {} }), visual: null }, 'Fix it'), /order list/);
    assert.deepEqual(JSON.parse(chart.split('\n').at(-1)!), { request: 'Add the goal', current: JSON.stringify({ definition, sources: { rows } }) });
  });

  it('takes a suggestion picked from the dialog as the look to aim for', () => {
    const item = { id: 'test', pub: 4, pending: false, code: '{"svg":"<svg/>"}', visual: { svg: '<svg/>' } };
    assert.match(changePrompt(item, 'Use warmer colors', true), /picked/);
    assert.doesNotMatch(changePrompt(item, 'Use warmer colors'), /picked/);
  });

  it('rejects impossible times and calendar dates in chart data', () => {
    for (const value of ['2026-02-29', '2026-01-31T25:00', '2026-01-31 11:60:00', '2026-01-31T00:12+20:70'])
      assert.equal(parseCellInput(value, 'date').ok, false, value);
    assert.equal(parseCellInput('2024-02-29T23:59:03+00:00', 'date').ok, true);
  });
});
