import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { looksLike } from '../src/code/detect-language.ts';
import { highlight, loadGrammar } from '../src/code/highlight.ts';

const detected = (code: string) => highlight(code, 'auto')?.detected ?? null;
const classed = (code: string, grammar: string) => highlight(code, grammar)!.ranges.map(range => [code.slice(range.from, range.to), range.classes.replaceAll('hljs-', '')]);

describe('the language of code that names none', () => {
  before(() => loadGrammar('auto'));

  it('is found where the text shows it', () => {
    assert.equal(detected('def greet(name):\n    return f"Hello, {name}!"'), 'python');
    assert.equal(detected('{"a": 1, "b": [true]}'), 'json');
    assert.equal(detected('export const total = (items: Item[]) => {\n  return items.reduce((sum, item) => sum + item.price, 0);\n};'), 'typescript');
    assert.equal(detected('<ul class="a"><li>One</li></ul>'), 'html');
    assert.equal(detected('.card { color: red; margin: 0; }'), 'css');
    assert.equal(detected('#!/bin/bash\nset -e\necho "$HOME"'), 'bash');
    assert.equal(detected('SELECT id, count(*) FROM users WHERE id > 10 GROUP BY id ORDER BY id;'), 'sql');
  });

  it('stays unknown for words, tables, empty and very long text', () => {
    for (const code of ['Just some words in a block.', '| a | b |\n|---|---|\n| 1 | 2 |', '', '   ', '[]', `const a = 1;\n${'x'.repeat(4096)}`]) assert.equal(detected(code), null, code.slice(0, 40));
  });

  it('needs more than a guess', () => {
    assert.ok(looksLike('sql', 'delete from t where id = 1'));
    assert.ok(!looksLike('sql', 'select the best option from the list'));
    assert.ok(!looksLike('yaml', 'Note: this is prose'));
    assert.ok(!looksLike('bash', '+---+---+\n| $a | b |\n+---+---+'));
  });
});

describe('grammars of our own', () => {
  it('reads Lean: nested comments, primes in names, commands and what is still missing', async () => {
    await loadGrammar('lean');
    const code = "theorem add' (n : Nat) : n = n := by\n  /- a /- b -/ c -/ sorry\n#eval 'x'";
    const ranges = classed(code, 'lean');
    assert.deepEqual(ranges.slice(0, 2), [['theorem', 'keyword'], ["add'", 'title function_']]);
    assert.ok(ranges.some(([text]) => text === 'c -/' || text === ' c -/' || text === '/- a /- b -/ c -/'));
    assert.ok(ranges.some(([text, classes]) => text === 'sorry' && classes === 'deletion'));
    assert.ok(ranges.some(([text, classes]) => text === '#eval' && classes === 'meta'));
    assert.ok(ranges.some(([text, classes]) => text === "'x'" && classes === 'string'));
  });

  it('takes a name after a dot in Python for an attribute', async () => {
    await loadGrammar('python');
    assert.deepEqual(classed('np.or(a)', 'python'), []);
    assert.deepEqual(classed('a or b', 'python'), [['or', 'keyword']]);
  });

  it('colours the script in a page', async () => {
    await loadGrammar('html');
    assert.ok(classed('<script>const a = 1;</script>', 'html').some(([text, classes]) => text === 'const' && classes!.includes('keyword')));
  });
});
