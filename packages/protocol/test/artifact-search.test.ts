import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ARTIFACT_SEARCH_MAX_QUERY, ARTIFACT_SEARCH_PAGE, findArtifacts, mayFindArtifacts } from '../src/index.ts';

const some = (count: number, title = 'Report'): { id: string; title: string; type: string }[] =>
  Array.from({ length: count }, (_, i) => ({ id: `art_report${String(i).padStart(4, '0')}`, title: `${title} ${i}`, type: 'docs' }));

describe('finding an artifact by its title', () => {
  const list = [
    { id: 'art_menu000001', title: ' Spring menu deck ', type: 'slides' },
    { id: 'art_menu000002', title: 'Menu tasting notes', type: 'docs' },
    { id: 'art_blank00001', title: '  ', type: 'design' },
  ];

  it('takes titles with every word, in any case and order, as a card needs them', () => {
    assert.deepEqual(findArtifacts(list, 'MENU spring'), {
      results: [{ id: 'art_menu000001', href: 'open-artifacts://artifact/art_menu000001', title: 'Spring menu deck', type: 'slides' }],
    });
    assert.deepEqual(findArtifacts(list, 'pasta').results, []);
  });

  it('lists all of them for no words, but the one that asks and any without a title', () => {
    assert.deepEqual(findArtifacts(list, ' ', { except: 'art_menu000001' }).results.map((found) => found.id), ['art_menu000002']);
  });

  it('answers a page at a time', () => {
    const all = some(ARTIFACT_SEARCH_PAGE * 2 + 1);
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const answer = findArtifacts(all, 'report', { cursor });
      seen.push(...answer.results.map((found) => found.id));
      cursor = answer.cursor;
      pages += 1;
    } while (cursor);
    assert.equal(pages, 3);
    assert.deepEqual(seen, all.map((one) => one.id));
    assert.equal(findArtifacts(some(ARTIFACT_SEARCH_PAGE), '').cursor, undefined);
    assert.equal(findArtifacts(all, '', { cursor: 'x' }).results[0]?.id, all[0]?.id);
  });

  it('reads no more than the longest query', () => {
    const long = 'a'.repeat(ARTIFACT_SEARCH_MAX_QUERY);
    assert.equal(findArtifacts([{ id: 'art_long000001', title: long, type: 'docs' }], `${long} missing`).results.length, 1);
  });

  it('is for decks: not for a type whose artifacts run code of their own', () => {
    assert.equal(mayFindArtifacts('slides'), true);
    for (const type of ['design', 'design-system', 'page', 'kanban']) assert.equal(mayFindArtifacts(type), false, type);
  });
});
