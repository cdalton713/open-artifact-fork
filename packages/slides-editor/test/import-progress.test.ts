import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { importNotice, importPending, importUnfinished, type ImportFacts } from '../src/import/import-progress.ts';

const begun: ImportFacts = {
  index: { order: ['slide-1', 'slide-2', 'slide-3'], importing: { mark: 'a'.repeat(64), last: 'slide-3' } },
  slides: { 'slide-1': {} },
  stage: null,
};
const rest = 'This import didn\u2019t finish. Choose the same file to import the rest.';

describe('an import that stopped short', () => {
  it('is one whose last slide is listed but not there', () => {
    assert.equal(importUnfinished(begun), true);
    assert.equal(importUnfinished({ ...begun, slides: { 'slide-3': {} } }), false);
    assert.equal(importUnfinished({ ...begun, index: { ...begun.index, order: ['slide-1'] } }), false);
    assert.equal(importUnfinished({ ...begun, index: { order: begun.index.order } }), false);
  });

  it('keeps the missing slides from counting as the agent\u2019s, also while they arrive', () => {
    assert.equal(importPending(begun), true);
    const empty = { index: { order: [] }, slides: {} };
    assert.equal(importPending({ ...empty, stage: null }), false);
    assert.equal(importPending({ ...empty, stage: { phase: 'reading' } }), false);
    assert.equal(importPending({ ...empty, stage: { phase: 'uploading', done: 1, total: 4 } }), true);
    assert.equal(importPending({ ...empty, stage: { phase: 'saving' } }), true);
  });
});

describe('the notice of an import', () => {
  it('asks for the same file, also while one is read', () => {
    assert.deepEqual(importNotice(begun, false), { words: rest, button: true });
    assert.deepEqual(importNotice({ ...begun, stage: { phase: 'reading' } }, false), { words: rest, button: true });
  });

  it('turns short once slides are added, and the button shows how it goes', () => {
    const adding: ImportFacts = { ...begun, stage: { phase: 'uploading', done: 1, total: 8 } };
    assert.deepEqual(importNotice(adding, false), { words: '1 of 3 slides has been added.', button: true });
    assert.deepEqual(importNotice({ ...adding, slides: { 'slide-1': {}, 'slide-2': {} } }, true), { words: '2 of 3 slides have been added.', button: true });
    assert.deepEqual(importNotice({ index: { order: [] }, slides: {}, stage: { phase: 'saving' } }, false), { words: 'Adding slides\u2026', button: true });
  });

  it('has no button while the agent works', () => {
    assert.deepEqual(importNotice(begun, true), { words: '1 of 3 slides has been added.', button: false });
  });

  it('stays away from a deck with no import, or a first import still reading', () => {
    assert.equal(importNotice({ index: { order: [] }, slides: {}, stage: { phase: 'reading' } }, false), null);
    assert.equal(importNotice({ index: { order: ['slide-1'] }, slides: { 'slide-1': {} }, stage: null }, false), null);
  });
});
