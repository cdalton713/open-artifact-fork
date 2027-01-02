import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { saveFailureMessage } from '../src/drafts/save-failure.ts';

const LOST = 'You may no longer be able to edit this artifact.';

describe('what a failed save says', () => {
  it('says editing may be gone once the document is read-only, whatever the code', () => {
    for (const code of ['unavailable', 'conflict', 'too_large', 'invalid', 'not_writer']) assert.equal(saveFailureMessage(code, false), LOST, code);
  });

  it('says it too for a refusal of the role while the document still looks writable', () => {
    for (const code of ['not_writer', 'not_granted', 'readonly']) assert.equal(saveFailureMessage(code, true), LOST, code);
  });

  it('keeps other failures apart', () => {
    assert.notEqual(saveFailureMessage('unavailable', true), LOST);
    assert.equal(saveFailureMessage('unavailable', true), saveFailureMessage('conflict', true));
    assert.notEqual(saveFailureMessage('invalid', true), saveFailureMessage('unavailable', true));
  });
});
