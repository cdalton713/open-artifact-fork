import assert from 'node:assert/strict';
import { it } from 'node:test';
import { shownInArtifact } from '../src/host/embedded.ts';

it('drops the page\u2019s own bar only in a view-only frame', () => {
  assert.equal(shownInArtifact(true, '?open_artifacts_embed=1&open_artifacts_card=read'), true);
  assert.equal(shownInArtifact(true, '?open_artifacts_card=read'), true);
  assert.equal(shownInArtifact(true, '?open_artifacts_embed=1'), false, 'one that may be edited keeps its tools');
  assert.equal(shownInArtifact(true, '?open_artifacts_card=edit'), false);
  assert.equal(shownInArtifact(true, ''), false, 'the Shell frames every page');
  assert.equal(shownInArtifact(false, '?open_artifacts_card=read'), false, 'a tab of its own');
});
