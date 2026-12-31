import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sqlTokens, type SqlEscaping } from '../src/tables/sql-tokens.ts';

const kinds = (sql: string, escaping?: SqlEscaping) =>
  sqlTokens(sql, escaping)
    .filter((token) => token.kind !== 'space')
    .map((token) => [token.kind, token.text]);

describe('SQL tokens of a connected table', () => {
  it('reads # as a comment in the backslash dialects alone', () => {
    assert.deepEqual(kinds('# c'), [['comment', '# c']]);
    assert.deepEqual(kinds('# c', 'backslash'), [['comment', '# c']]);
    for (const escaping of ['spark', 'doubled'] as const)
      assert.deepEqual(kinds('# c', escaping), [
        ['punct', '#'],
        ['word', 'c'],
      ]);
  });

  it('finds a placeholder after a PostgreSQL operator that starts with #', () => {
    assert.deepEqual(kinds("payload #>> '{user,name}' = {{org}}", 'doubled'), [
      ['word', 'payload'],
      ['punct', '#'],
      ['punct', '>'],
      ['punct', '>'],
      ['string', "'{user,name}'"],
      ['punct', '='],
      ['placeholder', '{{org}}'],
    ]);
  });
});
