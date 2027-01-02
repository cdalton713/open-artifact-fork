import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseRetouchedRecord } from '@openartifactsai/motion-core';
import { sampleLayers } from '../src/runtime/retouch/samples.ts';
import { entriesOf, rulesText } from '../src/runtime/retouch/state.ts';

const record = parseRetouchedRecord({
  v: 1,
  layers: [
    { id: 'board:1/div', cls: 'card', kin: '0/1', at: 1, move: { was: '0 0', v: '0 -60' } },
    { id: 'board:2/path', cls: 'tri', kin: '0/1/p', at: 1, turn: { was: 0, v: 20 }, size: { was: 1, v: 1.2 }, tall: { was: 1, v: 0.5 } },
    { id: 'board:3/path', cls: 'tri', kin: '0/1/p', at: 1, points: { was: 'abc', v: '1 0 -15' } },
  ],
  copies: [{ id: 'board:4/div', cls: 'card', kin: '0/1', at: 1, move: { was: '0 0', v: '0 110' }, says: { '0.0': 'Hi' } }],
});

describe('a place set by hand', () => {
  const list = entriesOf(record);

  it('reads moves, turns, stretches, pulled points and duplicates', () => {
    assert.equal(list.length, 4);
    assert.deepEqual(
      list.map((e) => [e.copy, e.points?.v ?? null, Object.keys(e.pairs).sort().join()]),
      [
        [false, null, 'move'],
        [false, null, 'size,tall,turn'],
        [false, '1 0 -15', ''],
        [true, null, 'move'],
      ],
    );
    assert.equal(list[3]!.says.get('0.0'), 'Hi');
  });

  it('draws them as the translate, rotate and scale properties', () => {
    const rules = rulesText(list);
    assert.match(rules, /\[data-film-over="0"\]\[data-film-laid~="move"\]\{translate:0px -60px!important\}/);
    assert.match(rules, /\[data-film-laid~="turn"\]\{rotate:20deg!important\}/);
    assert.match(rules, /\[data-film-laid~="tall"\]\{scale:1\.2 0\.6!important\}/);
    // A part of an svg turns about its own middle.
    assert.match(rules, /\{transform-box:fill-box!important;transform-origin:center!important\}/);
    assert.match(rules, /\[data-film-over="3"\]\[data-film-laid~="move"\]\{translate:0px 110px!important\}/);
  });
});

describe('inline words', () => {
  it('inherits only properties selected for the whole line and protects superscripts and semantic colors', () => {
    const line = {
      id: 'board:2/h1', cls: 'title', kin: '0/1', at: 1,
      px: { was: 66, v: 72, all: 1 },
      weight: { was: 400, v: 700 },
      ink: { was: '#445566', v: '#445566', all: 1 },
      face: { was: 'sans', v: 'mono', all: 1 },
    };
    const rules = rulesText(entriesOf(parseRetouchedRecord({ v: 1, layers: [line] })));
    assert.match(rules, /sup.*font-size:inherit/);
    assert.match(rules, /mark.*color:inherit/);
    assert.match(rules, /fill:inherit/);
    assert.doesNotMatch(rules, /font-weight:inherit/);
    assert.match(rules, /code.*font-family:inherit/);
  });
});

describe('resized text', () => {
  it('applies a validated width to real lines and lets descendant words wrap', () => {
    const layer = { id: 'outro:1/p', cls: 'note', kin: '1/3', each: 1 as const, at: 2 };
    const entries = entriesOf({ layers: [{ ...layer, wide: { was: 'auto', v: '532 center' } }] });
    assert.equal(entries[0]?.each, true);
    const sheet = rulesText(entries);
    assert.match(sheet, /;width:532px!important;/);
    assert.match(sheet, /\*\{text-wrap:wrap!important/);
    assert.match(sheet, /min-width:min-content!important/);
    assert.equal(entriesOf({ layers: [{ ...layer, wide: { was: 'auto', v: '3 left; color:red' } }] }).length, 0);
  });
});

describe('sampling edits to alternating text', () => {
  it('protects a brief ink change between ordinary samples on the lines sharing an edit', () => {
    const visited = [0, 0, 0];
    const kept = [true, true, true];
    const rowSeen = new Set<number>();
    sampleLayers(0, 9, [0, 1, 2], (row) => row !== 1 && rowSeen.has(row), (time, rows) => {
      for (const row of rows) {
        visited[row] = visited[row]! + 1;
        if (row !== 2 && time > 4) rowSeen.add(row);
        const ink = Math.abs(time - 1.08) < 0.01 ? 'red' : 'blue';
        if (ink !== 'blue') kept[row] = false;
      }
      return true;
    });
    assert.deepEqual(visited, [30, 10, 10]);
    assert.deepEqual(kept, [false, true, true]);
  });

  it('stays in a short stretch and checks both edges even when another stretch supplied the edit', () => {
    const frames: number[] = [];
    sampleLayers(12, 12.05, [3], () => true, (time, rows) => {
      assert.deepEqual(rows, [3]);
      frames.push(time);
      return true;
    });
    assert.equal(frames[0], 12);
    assert.equal(frames[9], 12.05);
    assert.deepEqual(frames.slice(10, 20), Array(10).fill(12));
    assert.deepEqual(frames.slice(20), Array(10).fill(12.05));
  });

  it('ends an asynchronous render immediately and skips extra draws when no line has a verdict', () => {
    let count = 0;
    sampleLayers(0, 1, [0], () => false, () => ++count > 0);
    assert.equal(count, 10);
    count = 0;
    sampleLayers(0, 1, [0], () => true, () => ++count < 12);
    assert.equal(count, 12);
  });
});
