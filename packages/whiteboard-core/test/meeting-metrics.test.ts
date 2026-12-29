import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkBoardDocuments, composeBoard, decomposeBoard, elementLayoutBox, parseBoardContent, type DocumentValue } from '../src/index.ts';
import { metricValue, scaleMetrics } from '../src/meeting-metrics.ts';

describe('meeting metrics', () => {
  it('reads signed amounts, percentages, prefixes and multipliers', () => {
    const cases = ['50%', '2.5K', '60m', '11M', '-$2.5m', 'from 7 to \u20ac9bn', 'lost \u22122 thousand', '?'];
    assert.deepEqual(cases.map(metricValue), [50, 2500, 60, 11e6, -2.5e6, 9e9, -2000, undefined]);
  });

  it('shares decimal punctuation and a baseline across a chart', () => {
    assert.deepEqual(scaleMetrics(['12,5%', '50%', '0%', 'not polled']), { zero: 0, bars: [0.125, 0.5, 0, undefined] });
    assert.deepEqual(scaleMetrics(['-12.5', '+37.5']), { zero: 0.25, bars: [-0.25, 0.75] });
    assert.deepEqual(scaleMetrics(['1,200', '2,400']), { zero: 0, bars: [0.5, 1] });
    assert.equal(scaleMetrics(['10 km', '25 min']), undefined);
  });

  it('checks step names without treating pause as a step', () => {
    const docs = new Map<string, DocumentValue>([['board/meta', { v: 1, title: 'Travel', order: [] }]]);
    for (const id of ['1', '123456789', 'paused', 'debug', '1234567890']) docs.set('layout/' + id, {});
    assert.deepEqual(checkBoardDocuments(docs).filter(item => item.path.startsWith('layout/')).map(item => item.path).sort(),
      ['layout/1234567890', 'layout/debug']);
  });

  it('checks the files on disk without reporting unsaved meeting projections as orphan elements', () => {
    const records = new Map<string, DocumentValue>([
      ['board/meta', { v: 1, title: 'Open house', order: ['desk'] }],
      ['elements/desk', { type: 'text', text: 'Registration', x: 10, y: 30 }],
      ['layout/1', { cover: { title: 'Schedule' }, next: [{ who: 'Pat', text: 'Order signs' }] }],
    ]);
    assert.ok(composeBoard(records, true).content.elements.length > 1);
    assert.deepEqual(checkBoardDocuments(records), []);
    records.set('elements/map', { type: 'text', text: 'Map', x: 30, y: 60 });
    assert.deepEqual(checkBoardDocuments(records).map(item => item.path), ['elements/map']);
  });

  it('reads pause by presence alone without changing the stored projection', () => {
    const steps = new Map<string, DocumentValue>([
      ['layout/1', { cover: { title: 'Quarterly review' } }],
      ['layout/paused', { active: false }],
    ]);
    const initial = composeBoard(steps);
    assert.equal(initial.content.meeting?.paused, true);
    const editable = { title: initial.title, content: parseBoardContent(initial.content) };
    const saved = decomposeBoard(editable, steps);
    const stored = saved.get('board/layout')!;
    assert.equal('paused' in stored, false);
    assert.equal(saved.get('layout/paused'), steps.get('layout/paused'));
    assert.equal(composeBoard(saved).content.meeting?.paused, true);
    assert.equal(composeBoard(saved, false).content.meeting?.paused, undefined);
    saved.delete('layout/paused');
    const resumed = composeBoard(saved);
    assert.equal(resumed.content.meeting?.paused, undefined);
    assert.equal(resumed.content.meeting?.digest, initial.content.meeting?.digest);
    assert.deepEqual(parseBoardContent(resumed.content).elements, editable.content.elements);
    saved.set('board/layout', { ...stored, paused: true });
    assert.equal(composeBoard(saved).content.meeting?.paused, undefined);
  });

  it('shares a signed scale across nested answers and highlights marked values', () => {
    const items = [{ text: 'East', value: '-30', kids: [{ text: 'West', value: '70', mark: '!' }] }];
    const docs = new Map<string, DocumentValue>([['layout/1', { stops: [{ title: 'Change', blocks: [{ form: 'bars', items }] }] }]]);
    const elements = composeBoard(docs).content.elements;
    const bars = elements.filter(item => item.type === 'shape');
    assert.equal(bars.length, 2);
    assert.ok(Math.abs(bars[0]!.x + bars[0]!.w - bars[1]!.x) <= 1);
    assert.equal(bars[1]!.color, 'peach');
    assert.ok(elements.some(item => item.type === 'text' && item.text === '70' && item.size === 32));
  });

  it('shows labels, values and owners only when projecting recorded steps', () => {
    const docs = new Map<string, DocumentValue>([['layout/1', {
      cover: { title: 'May arrivals', line: 'All locations' }, names: { next: 'Follow through' },
      stops: [{ title: 'Transit', blocks: [{ head: 'Mode', form: 'bars', items: [
        { text: 'Rail', value: '25%' }, { text: 'Ferry', value: '50%' },
      ] }] }], next: [{ who: 'Robin', text: 'Print timetables' }],
    }]]);
    assert.deepEqual(composeBoard(docs, false).content.elements, []);
    const { elements } = composeBoard(docs).content;
    const cover = elementLayoutBox(elements[0]!)!;
    const line = elementLayoutBox(elements[1]!)!;
    assert.ok(cover.y + cover.h <= line.y);
    const labels = elements.flatMap(item => 'text' in item ? [item.text] : []).join(' ');
    for (const expected of ['May arrivals', 'All locations', 'Mode', 'Rail', '25%', 'Ferry', '50%', 'Follow through', 'Robin']) {
      assert.ok(labels.includes(expected), expected);
    }
    const bars = elements.flatMap(item => item.type === 'shape' && item.h === 36 ? [item.w] : []);
    assert.equal(bars.length, 2);
    assert.ok(Math.abs(bars[0]! * 2 - bars[1]!) <= 1);
    assert.ok(bars[1]! < 300);
  });
});
