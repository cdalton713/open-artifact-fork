import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { schema } from '../src/editor/schema.ts';
import { preserveCase } from '../src/spelling/dictionary.ts';
import { analyzeDoc, analyzeText } from '../src/spelling/rules.ts';

const { nodes, marks } = schema;

describe('client-side spelling and mechanical quick fixes', () => {
  it('detects all mechanical rules with exact replacements', () => {
    const cases: Array<[string, string, string]> = [
      ['Done..', 'double-period', '.'],
      ['One,, two', 'double-comma', ','],
      ['Wait??', 'extra-punctuation', '?'],
      ['Too  wide', 'double-space', ' '],
      ['Hello , world', 'extra-space', ','],
      ['Done.Next', 'missing-space', '. N'],
      ['The the plan', 'repeated-word', 'The'],
      ['Done. next step', 'needs-capital', 'Next'],
      ['Buy a apple', 'article', 'an'],
      ['Buy an banana', 'article', 'a'],
      ['Thanks alot', 'joined-words', 'a lot'],
    ];
    for (const [text, expectedRule, expectedFix] of cases) {
      const issues = analyzeText(text, 1);
      const found = issues.find(i => i.rule === expectedRule);
      assert.ok(found, `expected rule ${expectedRule} for "${text}", got ${JSON.stringify(issues)}`);
      assert.equal(found.suggestions[0], expectedFix);
    }
  });

  it('handles article exceptions and skips ellipsis, abbreviations, and URLs', () => {
    assert.equal(analyzeText('Wait an hour for a university bus.', 1).length, 0);
    assert.equal(analyzeText('Wait... e.g. see https://teh.example.com/recieve', 1).length, 0);
  });

  it('catches common typos, preserves case, and respects ignore & personal dictionary', () => {
    const issues = analyzeText('Teh team will recieve TEH report.', 1);
    assert.deepEqual(
      issues.map(i => [i.word, i.suggestions[0]]),
      [
        ['Teh', 'The'],
        ['recieve', 'receive'],
        ['TEH', 'THE'],
      ],
    );
    assert.equal(preserveCase('Recieve', 'receive'), 'Receive');
    const filtered = analyzeText('Teh team will recieve it.', 1, new Set(['teh']), new Set(['recieve']));
    assert.equal(filtered.length, 0);
  });

  it('skips code blocks, inline code, links, and suggestions in analyzeDoc', () => {
    const doc = nodes.doc!.create(null, [
      nodes.paragraph!.create(null, [
        schema.text('Please '),
        schema.text('recieve', [marks.code!.create()]),
        schema.text(' and '),
        schema.text('seperate', [marks.suggestIns!.create({ suggestId: 's1' })]),
        schema.text(' teh doc.'),
      ]),
      nodes.codeBlock!.create(null, schema.text('teh recieve  ..')),
    ]);
    const issues = analyzeDoc(doc, new Set(), new Set());
    assert.deepEqual(
      issues.map(i => i.word),
      ['teh'],
    );
  });
});
