/** The front matter of the skill in a plugin whose app takes only the Agent Skills format's keys. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { standardFrontMatter } from '../src/plugin-skill.ts';

test('keeps the keys of the Agent Skills format, with the lines that go on from them, and the body as it is', () => {
  const body = '\n\n# Make an artifact\n\nargument-hint: said in the text\n---\nmore\n';
  assert.equal(
    standardFrontMatter(`---\nname: open-artifacts\ndescription: >-\n  Makes pages.\n  And more.\nargument-hint: <type>\netag: abc\nmetadata:\n  a: b\n---${body}`),
    `---\nname: open-artifacts\ndescription: >-\n  Makes pages.\n  And more.\nmetadata:\n  a: b\n---${body}`,
  );
  assert.equal(standardFrontMatter('# No front matter\n'), '# No front matter\n');
});
