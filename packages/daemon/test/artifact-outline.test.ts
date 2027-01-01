/** `type.artifact.outline`: what a page that declares `artifacts` reads of another artifact without showing it. */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { DaemonState, TypeApiArtifactOutline } from '@openartifactsai/protocol';
import { OUTLINE_MAX_HEADINGS, OUTLINE_MAX_PARTS, bareOutline, docOutline } from '../src/artifact-outline.ts';
import { readDaemon } from '../src/client.ts';
import { startDaemon, type Daemon } from '../src/daemon.ts';

const BOOK = { id: 'art_outlinebook01', type: 'docs', title: 'Volume one' };

describe('a doc’s outline', () => {
  test('takes the tabs in the doc’s order, with each one’s rev and words, and the doc’s head as its version', () => {
    const answer = {
      ok: true,
      id: 'p1',
      name: 'Volume one',
      head: 12,
      updated: '2031-03-04T05:06:07.000Z',
      words: 7,
      tabs: [
        { id: 'a5c269d4-60e4', name: 'Chapter one', rev: 4, words: 3 },
        { id: 'b1f0c2d3-71a5', name: 'A scene', subtabOf: 'a5c269d4-60e4', rev: 9, words: 4 },
      ],
    };
    assert.deepEqual(docOutline(BOOK, answer), {
      ...BOOK,
      version: '12',
      updated: '2031-03-04T05:06:07.000Z',
      words: 7,
      parts: [
        { id: 'a5c269d4-60e4', name: 'Chapter one', rev: 4, words: 3 },
        { id: 'b1f0c2d3-71a5', name: 'A scene', parent: 'a5c269d4-60e4', rev: 9, words: 4 },
      ],
    });
  });

  test('passes on how many of the words are punctuation marks, when the doc tells it for every tab', () => {
    const tabs = [{ id: 'a', name: 'One', rev: 1, words: 7, punctuation: 4 }, { id: 'b', name: 'Two', rev: 1, words: 3, punctuation: 0 }];
    const read = docOutline(BOOK, { head: 3, words: 10, punctuation: 4, tabs });
    assert.deepEqual(read.parts?.map(part => part.punctuation), [4, 0]);
    assert.equal(read.punctuation, 4);
    assert.equal(docOutline(BOOK, { head: 3, tabs }).punctuation, 4, 'added up when the doc gives no total');
    // An older docs server tells words alone: nothing is made up.
    const older = docOutline(BOOK, { head: 3, tabs: [{ id: 'a', name: 'One', rev: 1, words: 7 }, tabs[1]] });
    assert.equal('punctuation' in older, false);
    assert.equal('punctuation' in older.parts![0]!, false);
  });

  test('leaves out a tab that is not one, adds the words up when the doc does not, and lists no more than the most', () => {
    const tabs = [{ id: 'a', name: 'One', rev: 1, words: 2 }, { id: 'b', name: 'No count', rev: 1 }, 'x', { id: 'c', name: 'Three', rev: 2, words: 5 }];
    const read = docOutline(BOOK, { head: 3, updated: 'yesterday', tabs });
    assert.deepEqual(read.parts?.map(part => part.id), ['a', 'c']);
    assert.equal(read.words, 7);
    assert.equal('updated' in read, false);
    const many = Array.from({ length: OUTLINE_MAX_PARTS + 5 }, (_, index) => ({ id: `t${index}`, name: 'Tab', rev: 1, words: 1 }));
    assert.equal(docOutline(BOOK, { head: 1, tabs: many }).parts?.length, OUTLINE_MAX_PARTS);
  });

  test('passes on each tab’s headings with the length under each, and none for a tab whose list is not one', () => {
    const headings = [
      { id: 'b.2', level: 1, text: 'Chapter one', words: 2, punctuation: 0, extra: 'dropped' },
      { id: 'b.5', level: 2, text: '雨夜'.repeat(100), words: 40, punctuation: 6 },
    ];
    const tabs = [
      { id: 'a', name: 'One', rev: 1, words: 50, punctuation: 6, headings },
      { id: 'b', name: 'Two', rev: 1, words: 3, punctuation: 0, headings: [] },
      { id: 'c', name: 'Three', rev: 1, words: 3, punctuation: 0 },
      { id: 'd', name: 'Four', rev: 1, words: 3, punctuation: 0, headings: [{ id: 'b.9', level: 7, text: 'Too deep', words: 1, punctuation: 0 }] },
      { id: 'e', name: 'Five', rev: 1, words: 3, punctuation: 0, headings: [{ id: '', level: 1, text: 'No id', words: 1, punctuation: 0 }] },
      { id: 'f', name: 'Six', rev: 1, words: 3, punctuation: 0, headings: [headings[0], 'x'] },
    ];
    const parts = docOutline(BOOK, { head: 3, tabs }).parts!;
    assert.deepEqual(parts[0]!.headings, [
      { id: 'b.2', level: 1, text: 'Chapter one', words: 2, punctuation: 0 },
      { id: 'b.5', level: 2, text: '雨夜'.repeat(60), words: 40, punctuation: 6 },
    ]);
    assert.deepEqual(parts[1]!.headings, []);
    assert.deepEqual(parts.slice(2).map(part => 'headings' in part), [false, false, false, false]);
  });

  test('lists no more headings than the most: a tab that would go past it carries none', () => {
    const many = (start: number, length: number) => Array.from({ length }, (_, index) => ({ id: `b.${start + index}`, level: 2, text: 'Scene', words: 1, punctuation: 0 }));
    const tabs = [
      { id: 'a', name: 'One', rev: 1, words: 1, headings: many(0, OUTLINE_MAX_HEADINGS - 1) },
      { id: 'b', name: 'Two', rev: 1, words: 1, headings: many(20_000, 2) },
      { id: 'c', name: 'Three', rev: 1, words: 1, headings: many(30_000, 1) },
    ];
    const parts = docOutline(BOOK, { head: 3, tabs }).parts!;
    assert.deepEqual(parts.map(part => part.headings?.length), [OUTLINE_MAX_HEADINGS - 1, undefined, 1]);
  });

  test('is the bare one when the type server answers something else', () => {
    for (const answer of [null, 'ok', [], {}, { ok: false, code: 'locked' }, { tabs: 'none' }]) assert.deepEqual(docOutline(BOOK, answer), bareOutline(BOOK));
    assert.deepEqual(bareOutline(BOOK), { ...BOOK, version: '' });
  });
});

describe('the route', () => {
  let daemon: Daemon;
  let state: DaemonState;
  const workspace = tempDir('oa-artifact-outline-ws-');

  before(async () => {
    daemon = await startDaemon({ port: 0, quiet: true, shellDir: tempDir('oa-shell-'), homeDir: tempDir('oa-home-') });
    state = (await readDaemon())!;
  });
  after(() => daemon.close());

  const make = (type: string, title: string): { id: string; root: string } => {
    const root = join(workspace, title.toLowerCase().replace(/\W+/g, '-'));
    return { id: daemon.store.create({ root, type, owner: null, title }).id, root };
  };
  const outline = (type: string, id: string, link: unknown): Promise<Response> =>
    fetch(`${state.url}/api/open-artifacts.type.artifact.outline`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${daemon.typeToken(type)}` },
      body: JSON.stringify({ id, link }),
    });

  test('tells the id, type and title of the artifact a link names, by any address of it', async () => {
    const desk = make('page', 'Desk');
    const deck = make('slides', 'Spring deck');
    const bare = { id: deck.id, type: 'slides', title: 'Spring deck', version: '' };
    for (const link of [`open-artifacts://artifact/${deck.id}`, `${state.url}/a/${deck.id}`, deck.root]) {
      const answer = (await (await outline('page', desk.id, link)).json()) as TypeApiArtifactOutline;
      assert.deepEqual(answer, { outline: bare }, link);
    }
  });

  test('names nothing for a link to no artifact here, and answers only an artifact of the asking type', async () => {
    const desk = make('page', 'Other desk');
    for (const link of ['open-artifacts://artifact/art_nowhere0001', 'https://example.com/a/art_nowhere0001', '', 42, 'x'.repeat(5000)]) {
      assert.deepEqual(await (await outline('page', desk.id, link)).json(), { outline: null }, String(link).slice(0, 40));
    }
    assert.equal((await outline('slides', desk.id, desk.id)).status, 404);
  });
});
