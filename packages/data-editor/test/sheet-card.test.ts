import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Dataset } from '@openartifactsai/data-core';
import { describeSheetCells, getSheetCard } from '../src/sources/sheet-card.ts';
import { describeSavedWithShareNote } from '../src/sources/share-note.ts';

function sheet(url: string, range: Record<string, string> = {}, link?: string): Pick<Dataset, 'source' | 'link'> {
  const args = JSON.stringify({ action: 'call', name: 'read', url, args: { kind: 'readCells', ...range } });
  return { source: { kind: 'query', call: true, connector: 'files', tool: 'Artifact', args }, ...(link === undefined ? {} : { link }) } as unknown as Dataset;
}

describe('the card of a source that reads a Sheet', () => {
  const cells = { sheet: 'Budget', range: 'A1:C9' };

  it('opens the query\u2019s address, at the place the source\u2019s link points to', () => {
    assert.deepEqual(getSheetCard(sheet('https://example.com/b/7', cells)), { href: 'https://example.com/b/7', tab: 'Budget', range: 'A1:C9' });
    assert.equal(getSheetCard(sheet('http://localhost:4000/b/7', cells, 'https://example.org/x#gid=3'))?.href, 'http://localhost:4000/b/7#gid=3');
    assert.equal(getSheetCard(sheet('https://example.com/b/7#top', cells, 'https://example.org/x#gid=3'))?.href, 'https://example.com/b/7#gid=3');
    assert.equal(getSheetCard(sheet('https://example.com/b/7#top', cells, 'https://example.org/x'))?.href, 'https://example.com/b/7#top');
  });

  it('falls back to the source\u2019s link for an address a browser can\u2019t open', () => {
    for (const url of ['/shared/sheets/budget', 'open-artifacts://local/b7', 'file:///tmp/b7', 'javascript:alert(1)'])
      assert.equal(getSheetCard(sheet(url, cells, 'https://example.org/x#gid=3'))?.href, 'https://example.org/x#gid=3');
  });

  it('shows the tab and cells without a link, and nothing when there is none of the three', () => {
    assert.deepEqual(getSheetCard(sheet('/shared/sheets/budget', { sheet: 'Budget' })), { tab: 'Budget', range: '' });
    assert.deepEqual(getSheetCard(sheet('/shared/sheets/budget', { range: 'B2' })), { tab: '', range: 'B2' });
    assert.equal(getSheetCard(sheet('/shared/sheets/budget')), null);
    assert.deepEqual(getSheetCard(sheet('https://example.com/b/7')), { href: 'https://example.com/b/7', tab: '', range: '' });
  });

  it('is only for queries that read a Sheet', () => {
    const query = { source: { kind: 'query', call: true, connector: 'sales', tool: 'run', args: '{}' }, link: 'https://example.org/x' };
    assert.equal(getSheetCard(query as unknown as Dataset), null);
    assert.equal(describeSheetCells('A1:C9'), 'Cells A1:C9');
  });
});

describe('the note after a saved edit the share didn\u2019t follow', () => {
  const still = 'files may still run the earlier query with your access. To change that, click Share or pick Their access in the sources panel.';

  it('says the edit is saved, why, and what may still run', () => {
    assert.equal(describeSavedWithShareNote('files', null), `Saved. ${still}`);
    assert.equal(describeSavedWithShareNote('files', 'Sharing changed.'), `Saved. Sharing changed. ${still}`);
  });
});
