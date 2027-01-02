import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { namedPlaces, parseBoardContent, placesNamed, type NamedPlace } from '../src/index.ts';

const section = (id: string, heading: string, extra: Partial<NamedPlace> = {}): NamedPlace => ({ id, heading, text: '', section: true, box: { x: 0, y: 0, w: 400, h: 300 }, ...extra });
const ids = (places: readonly NamedPlace[], ...names: string[]): string[] => placesNamed(places, names).map((place) => place.id);

describe('the places words name on a board', () => {
  const plan = [section('goals', 'Goals'), section('risks', 'Risks we carry'), section('budget', 'Yearly Budget'), section('launch', 'Launch plan')];

  it('gives each of three words its own section', () => {
    assert.deepEqual(ids(plan, 'Goals', 'Risks', 'Budget'), ['goals', 'risks', 'budget']);
    assert.deepEqual(ids(plan, 'Budget', 'Goals', 'Launch'), ['budget', 'goals', 'launch']);
  });

  it('takes a section called exactly so before one that starts with the word', () => {
    const places = [section('later', 'Goals for next year'), section('now', 'Goals'), section('s3', 'Our risks'), section('s4', 'The budget')];
    assert.deepEqual(ids(places, 'Goals', 'Risks', 'Budget'), ['now', 's3', 's4']);
  });

  it('reads words that one title has together as that one place', () => {
    assert.deepEqual(ids(plan, 'launch', 'plan'), ['launch']);
    assert.deepEqual(ids(plan, 'launch plan'), ['launch']);
    assert.deepEqual(ids([...plan, section('all', 'Team review notes')], 'team', 'review', 'notes'), ['all']);
  });

  it('looks for one place with most of the words when two of them share a section', () => {
    const places = [section('s1', 'A plan to launch'), section('s2', 'Week one', { text: 'launch the plan with press' }), section('s3', 'Our press')];
    assert.deepEqual(ids(places, 'launching', 'plan', 'press'), ['s1'], 'a title counts more than what stands in a section');
    assert.deepEqual(ids(places.slice(1), 'launching', 'plan', 'press'), ['s2']);
  });

  it('finds each of two titles', () => {
    assert.deepEqual(ids(plan, 'Goals', 'Risks'), ['goals', 'risks']);
  });

  it('knows words by their start, in any case, without the small ones', () => {
    assert.deepEqual(ids(plan, 'the budgets of yearly'), ['budget']);
    assert.deepEqual(ids([section('w', 'What\u2019s next')], "what's next"), ['w']);
    assert.deepEqual(ids([section('n', 'Reach 12,000 people')], '12000 people'), ['n']);
    assert.deepEqual(ids([section('zh', '\u98ce\u9669\u548c\u5bf9\u7b56')], '\u98ce\u9669'), ['zh']);
  });

  it('falls back to what stands in a section, the smaller one first', () => {
    const places = [section('big', 'Everything', { text: 'press release draft', box: { x: 0, y: 0, w: 2000, h: 1600 } }), section('small', 'Week one', { text: 'press release draft' })];
    assert.deepEqual(ids(places, 'press release'), ['small']);
  });

  it('answers nothing for words the board does not have', () => {
    assert.deepEqual(ids(plan, 'kangaroo'), []);
    assert.deepEqual(ids(plan, '  ', ''), []);
    assert.deepEqual(ids([], 'Goals'), []);
  });
});

describe('the places of a board', () => {
  it('are its titled sections with what they hold, and its headings', () => {
    const { elements } = parseBoardContent({ elements: [
      { id: 'sec', type: 'container', x: 0, y: 0, w: 600, h: 400, text: 'Goals' },
      { id: 'plain', type: 'container', x: 900, y: 0, w: 300, h: 300, text: '' },
      { id: 'n1', type: 'note', x: 40, y: 80, w: 200, h: 200, text: 'Ship in May' },
      { id: 'far', type: 'note', x: 1400, y: 80, w: 200, h: 200, text: 'Elsewhere' },
      { id: 'h', type: 'text', x: 0, y: -200, text: 'Plan for May', size: 'title' },
      { id: 'b', type: 'text', x: 0, y: 700, text: 'A line of words', size: 'body' },
    ] });
    const places = namedPlaces(elements);
    assert.deepEqual(places.map(({ id, heading, text, section }) => ({ id, heading, text, section })), [
      { id: 'h', heading: 'Plan for May', text: '', section: false },
      { id: 'sec', heading: 'Goals', text: 'Ship in May', section: true },
    ]);
    assert.ok(places[1]!.box.y < 0, 'the title above the section is part of it');
  });
});
