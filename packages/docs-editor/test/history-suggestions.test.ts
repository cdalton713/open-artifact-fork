/** A past version's open suggestions: read with the version, named from it, and shown as read-only cards. */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { type DiskDoc, committed, docFromDisk, proposalIds } from '@openartifactsai/docs-core';
import type { DocHistoryResponse, DocVersionResponse } from '@openartifactsai/runtime/doc-api';
import { isUndoKey, versionSuggestionsLabel } from '../src/history/version-suggestions.ts';
import { cardsOf } from '../src/suggest/model.ts';
import { sentenceText } from '../src/suggest/summary.ts';
import { type DocServer, startDocServer } from './harness.ts';

describe('suggestions in a past version', () => {
  let server: DocServer;
  before(async () => {
    server = await startDocServer('# Plan\n\nShip on Friday.');
    for (const [words, suggest] of [['A suggested line.', true], ['Plain words after it.', false]] as const) {
      const wrote = await server.action('update', {
        call: {
          ref: { object: 'node', id: server.node },
          payload: { ...(suggest ? { suggest: true } : {}), ops: [{ op: 'insert', target: { kind: 'root' }, side: 'end', with: { as: 'markdown', from: { kind: 'inline', content: words } } }] },
        },
      });
      assert.equal(wrote.ok, true, JSON.stringify(wrote));
    }
  });
  after(() => server.stop());

  const version = async (rev: number) => docFromDisk((await server.post<DocVersionResponse>('_api/doc/version', { tab: server.tab, rev })).doc as unknown as DiskDoc);

  it('reads a version with the suggestions it held, and who laid them', async () => {
    const { versions } = await server.post<DocHistoryResponse>('_api/doc/history', { tab: server.tab });
    const docs = await Promise.all(versions.map(item => version(item.rev)));
    const held = docs.filter(doc => proposalIds(doc.blocks).length > 0);
    assert.ok(held.length >= 1, 'a version holds the suggestion');
    const cards = cardsOf(held[0]!, null);
    assert.equal(cards.length, 1);
    assert.equal(cards[0]!.agent, true);
    assert.match(sentenceText(cards[0]!.sentence), /A suggested line\./);
    // The text compared and copied is the version as it stood, without them.
    assert.equal(proposalIds(committed(held[0]!).blocks).length, 0);
  });

  it('counts them for the button on narrow screens', () => {
    assert.equal(versionSuggestionsLabel(1), '1 suggestion in this version');
    assert.equal(versionSuggestionsLabel(3), '3 suggestions in this version');
  });

  it('keeps undo and redo from reaching the tab being edited', () => {
    assert.equal(isUndoKey({ key: 'z', metaKey: true, ctrlKey: false }), true);
    assert.equal(isUndoKey({ key: 'Z', metaKey: false, ctrlKey: true }), true);
    assert.equal(isUndoKey({ key: 'y', metaKey: false, ctrlKey: true }), true);
    assert.equal(isUndoKey({ key: 'z', metaKey: false, ctrlKey: false }), false);
  });
});
