import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isMarkdownNotCode, readsAsMarkdown, talliedLines, worthAsking } from '../src/paste/reads-as-markdown.ts';

const told = (test: (text: string) => boolean, expected: boolean, ...texts: string[]) => {
  for (const text of texts) assert.equal(test(text), expected, JSON.stringify(text));
};

describe('text that was written as Markdown', () => {
  it('opens a line with what nobody writes by chance', () => {
    told(readsAsMarkdown, true, '## Title', '> said', '- [ ] milk', '* [x] milk', '---', '```\ncode\n```', 'a | b\n--|--\n1 | 2', 'see [x](https://a.com)', '# See [the notes](https://a.com)');
  });

  it('or shows a list, or a heading with room under it', () => {
    told(readsAsMarkdown, true, '- one\n- two', '1. a\n2. b', 'Steps\n1. a\n2. b', '- a\n  - b\n- c', '## a\n- b\n- c', '# Title\n\nText', 'text\n\n- a', '* a\n\ntext');
  });

  it('is not one line that may be anything', () => {
    told(readsAsMarkdown, false, 'just a sentence', '- one line', '# install the tools', '\n# **bold** title\n', '2026. 3. 5. meeting', '3. März 2026');
  });

  it('is not lines right under each other that go on as no list does', () => {
    told(readsAsMarkdown, false, '# Title\nText', '## Title\nText', '> q\ntext', '- one\ntext', '1. a\n3. b', 'see [x](https://a.com)\nmore');
  });

  it('is not told by signs around words, or by names with underscores', () => {
    told(readsAsMarkdown, false, 'see **this**', 'plain **bold** and _it_ here', 'call __init__ and __foo__(self) and a_b_c', 'def __init__(self):\n    self.x = 1', 'import __future__.x\n__bold words__');
  });

  it('reads the same with other line ends', () => {
    told(readsAsMarkdown, true, '- one\r\n- two', '- one\r- two');
  });
});

describe('sums added and taken off', () => {
  it('are no list', () => {
    assert.deepEqual([...talliedLines(['- $5', '+ $6'])], [0, 1]);
    assert.deepEqual([...talliedLines(['Rent', '- 5', '+ 6 EUR', 'total'])], [1, 2]);
    assert.equal(readsAsMarkdown('- $5\n+ $6'), false);
    assert.equal(worthAsking('- $5\n+ $6', false), false);
  });

  it('unless they are all of one kind, or words', () => {
    assert.equal(talliedLines(['- 5', '- 6']).size, 0);
    assert.equal(talliedLines(['- five', '+ 6']).size, 0);
  });
});

describe('text copied as code', () => {
  it('is Markdown when it says so more than once, or in a way code does not', () => {
    told(isMarkdownNotCode, true, '## Title', '- [ ] one', '> q', 'a | b\n--|--\n1 | 2', 'The first thing it does.\n\n- one\n- two\n\nThe second thing it does.');
  });

  it('is code when a program, a patch or settings look like that too', () => {
    told(isMarkdownNotCode, false, '# install\n\nnpm ci', '- one\n- two', '@@ -1 +1 @@\n- one\n- two', 'name: a\nsteps:\n- run: b\n\n## c', '## a {\n\nb;\n\nc }');
  });
});

describe('text to ask about', () => {
  it('has a line that would be more than words', () => {
    told(text => worthAsking(text, false), true, '# Title\nText', '- one line', '> q\ntext', '- one\ntext', '# install the tools');
    told(text => worthAsking(text, false), false, 'just a sentence', 'see **this**', '2026. 3. 5. meeting', '1. a\n3. b', '');
  });

  it('in a cell, where only lists are drawn, has one', () => {
    told(text => worthAsking(text, true), true, '- one line', '- one\ntext', '## a\n- b\n- c');
    told(text => worthAsking(text, true), false, '# Title\nText', '> q\ntext', '---', '```\n- a\n```');
  });
});
