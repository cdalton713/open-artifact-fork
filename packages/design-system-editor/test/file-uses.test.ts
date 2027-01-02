import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ListedFile } from '../src/sync/files.ts';
import { deletionUses, fileSection, heldDuringSetup, setupRemoval, type ListedSection } from '../src/files/file-uses.ts';

const listed: ListedSection[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'colors', label: 'Colors' },
  { id: 'typography', label: 'Typography' },
  { id: 'family:motion', label: 'Motion' },
  { id: 'components', label: 'Components' },
  { id: 'assets', label: 'Assets' },
];

describe('what deleting a file changes on the page', () => {
  it('names the one section that shows it', () => {
    for (const [path, label] of [
      ['README.md', 'Overview'],
      ['docs/voice.md', 'Overview'],
      ['components/Cover/preview.html', 'Overview'],
      ['components/Button/preview.html', 'Components'],
      ['components/bundle.js', 'Components'],
      ['fonts/Inter.woff2', 'Typography'],
      ['assets/Marks/tide.svg', 'Assets'],
    ] as const) assert.deepEqual(deletionUses([path], listed, false), { kind: 'one', label }, path);
  });

  it('opens the first populated token section or the page named by an HTML file', () => {
    assert.equal(fileSection('tokens.json', listed)?.id, 'colors');
    assert.equal(fileSection('tokens.json', listed.slice(2))?.id, 'typography');
    assert.equal(fileSection('tokens.json', []), undefined);
    const guide = { id: 'own:book.html', label: 'Writing for the web' } as const;
    assert.equal(fileSection('book.html', [...listed, guide]), guide);
    assert.equal(fileSection('tokens.css', listed), undefined);
  });

  it('names every token section for the token file, in the sidebar order', () => {
    assert.deepEqual(deletionUses(['tokens.json'], listed, false), { kind: 'many', labels: ['Colors', 'Typography', 'Motion'] });
    assert.deepEqual(deletionUses(['tokens.json'], listed.slice(0, 2), false), { kind: 'one', label: 'Colors' });
  });

  it('sends a file with a page of its own to that page only', () => {
    const own: ListedSection[] = [...listed, { id: 'own:components/Button/preview.html', label: 'Button' }];
    assert.deepEqual(deletionUses(['components/Button/preview.html'], own, false), { kind: 'one', label: 'Button' });
  });

  it('only says that the page uses some of a folder or of several files', () => {
    assert.deepEqual(deletionUses(['assets/Marks/tide.svg'], listed, true), { kind: 'some' });
    assert.deepEqual(deletionUses(['assets/Marks/tide.svg', 'README.md'], listed, true), { kind: 'some' });
  });

  it('says nothing about a file the page does not show', () => {
    for (const path of ['notes.txt', 'components/src/Button.tsx', 'archived/old.svg', 'tokens.css']) {
      assert.deepEqual(deletionUses([path], listed, false), { kind: 'none' }, path);
    }
    assert.deepEqual(deletionUses(['fonts/Inter.woff2'], [], false), { kind: 'none' }, 'the section is not listed');
    assert.deepEqual(deletionUses(['notes.txt', 'archived/old.svg'], listed, true), { kind: 'none' });
  });

  it('holds only the guide while setup is unfinished', () => {
    assert.equal(heldDuringSetup('README.md'), true);
    for (const path of ['tokens.json', 'assets/Marks/README.md', 'docs/voice.md']) assert.equal(heldDuringSetup(path), false, path);
  });
});

describe('a deletion requested while setting up', () => {
  const index = 'design-system.json';
  const listing: Record<string, ListedFile> = {
    [index]: { hash: 'index', size: 12 },
    'logo.svg': { hash: 'saved', size: 41 },
    'story.md': { hash: 'story', size: 13 },
  };
  const current = { listing, readOnlyReason: 'off', preview: null } as const;
  const disk = (path: string) => current.listing[path]?.hash;
  const files = ['logo.svg', 'story.md'];

  it('keeps a replacement even when the editor has not heard about the change yet', () => {
    assert.deepEqual(setupRemoval(files, listing, current, path => path === 'logo.svg' ? 'updated' : disk(path)),
      { remove: ['story.md'], kept: ['logo.svg'] });
  });

  it('keeps replacements reported while listing, and never publishes a delete for a missing file', () => {
    const replacement = { ...listing, 'story.md': { hash: 'different', size: 13 } };
    assert.deepEqual(setupRemoval(files, listing, { ...current, listing: replacement }, disk),
      { remove: ['logo.svg'], kept: ['story.md'] });
    assert.deepEqual(setupRemoval(files, listing, current, path => path === 'story.md' ? undefined : disk(path)),
      { remove: ['logo.svg'], kept: [] });
  });

  it('refuses the whole request on a change of index or mode', () => {
    assert.equal(setupRemoval(files, listing, current, path => path === index ? 'changed' : disk(path)), null);
    assert.equal(setupRemoval(files, listing, { ...current, listing: { ...listing, [index]: { hash: 'changed', size: 12 } } }, disk), null);
    assert.equal(setupRemoval(files, listing, { ...current, readOnlyReason: null }, disk), null);
    assert.equal(setupRemoval(files, listing, { ...current, preview: 1 }, disk), null);
  });
});
