import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { readSheetCall } from '../src/sheet-calls.ts';

const url = 'http://127.0.0.1:4100/a/budget';
const query = (args: unknown, tool = 'Artifact') => ({ tool, args: JSON.stringify(args) });
const read = (args: unknown) => ({ action: 'call', name: 'read', url, args });

describe('a query that reads a Sheet', () => {
  it('gives the Sheet, its tab and its range', () => {
    assert.deepEqual(readSheetCall(query(read({ kind: 'readCells', sheet: 'Plan', range: 'A1:C9' }))), { url, tab: 'Plan', range: 'A1:C9' });
    assert.deepEqual(readSheetCall(query(read({ kind: 'readCells' }))), { url, tab: '', range: '' });
  });

  it('is null for another read, action, tool or address', () => {
    assert.equal(readSheetCall(query(read({ kind: 'readSheets' }))), null);
    assert.equal(readSheetCall(query({ ...read({ kind: 'readCells' }), action: 'open' })), null);
    assert.equal(readSheetCall(query({ ...read({ kind: 'readCells' }), url: ' ' })), null);
    assert.equal(readSheetCall(query(read({ kind: 'readCells' }), 'readCells')), null);
    assert.equal(readSheetCall({ tool: 'Artifact', args: 'not json' }), null);
  });
});
