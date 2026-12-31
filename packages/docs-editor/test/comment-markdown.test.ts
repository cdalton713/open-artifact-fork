import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { COMMENT_MARKDOWN_LIMITS, inlineOnly, type MdBlock, type MdInline, parseCommentMarkdown, plainText, safeHref } from '../src/comments/markdown.ts';

const text = (value: string): MdInline => ({ t: 'text', text: value });
/** The inline nodes of a comment that is one paragraph. */
const inline = (source: string, mentions: string[] = []): MdInline[] => {
  const blocks = parseCommentMarkdown(source, mentions);
  assert.ok(blocks, `"${source}" is drawn`);
  const nodes = inlineOnly(blocks);
  assert.ok(nodes, `"${source}" is one paragraph`);
  return nodes;
};
const blocks = (source: string, mentions: string[] = [], typed = false): MdBlock[] => {
  const parsed = parseCommentMarkdown(source, mentions, typed);
  assert.ok(parsed);
  return parsed;
};

describe('comment Markdown: inline marks', () => {
  it('reads bold, italic, strike and code', () => {
    assert.deepEqual(inline('**bold** *it* _also_ ~~gone~~ `x < y`'), [
      { t: 'strong', c: [text('bold')] },
      text(' '),
      { t: 'em', c: [text('it')] },
      text(' '),
      { t: 'em', c: [text('also')] },
      text(' '),
      { t: 'del', c: [text('gone')] },
      text(' '),
      { t: 'code', text: 'x < y' },
    ]);
    assert.deepEqual(inline('***both***'), [{ t: 'em', c: [{ t: 'strong', c: [text('both')] }] }]);
    assert.deepEqual(inline('__strong__'), [{ t: 'strong', c: [text('strong')] }]);
  });

  it('keeps a backslash a person typed as part of a path, a pattern or a shrug, and reads an escape elsewhere', () => {
    const shown = (source: string, typed: boolean) => plainText(inlineOnly(parseCommentMarkdown(source, [], typed) ?? []) ?? []);
    for (const source of ['¯\\_(ツ)_/¯', 'C:\\Work\\*foo*', '\\\\server\\share\\*a*', 'use \\d+\\.\\d+ here', 'com\\.example\\.app', 'D:\\_new_', 'C:\\x \\[no\\]', 'C:\\x\\`code`']) {
      assert.equal(shown(source, true), source);
      assert.notEqual(shown(source, false), source, 'the agent writes Markdown');
    }
    for (const typed of [true, false]) {
      assert.equal(shown('see \\*literal\\* and a\\_b', typed), 'see *literal* and a_b');
      assert.equal(shown('`C:\\x` \\*y\\*', typed), 'C:\\x *y*', 'code says nothing of the rest of its line');
      assert.equal(shown('https://a.b/c\\_d', typed), 'https://a.b/c\\_d');
    }
    // Only the line it is on.
    assert.equal(shown('C:\\x \\*a\\*\n\\*b\\*', true), 'C:\\x \\*a\\*\n*b*');
    assert.equal(shown('C:\\a\\~b \\> c\\|d', true), 'C:\\a~b > c|d');
    assert.deepEqual(inlineOnly(parseCommentMarkdown('x C:\\Work\\*foo* and *bar*', [], true)!), [text('x C:\\Work\\*foo* and '), { t: 'em', c: [text('bar')] }]);
  });

  it('reads underscores to fill in as typed, and the rest as bold', () => {
    for (const blank of ['____name____', '____a b____', '_____a_____', '____a__', '__...__', '__(__', 'a __:__ b', 'Sign here ______', '____name____ ____x____']) assert.deepEqual(inline(blank), [text(blank)], blank);
    assert.deepEqual(inline('__name__'), [{ t: 'strong', c: [text('name')] }]);
    assert.deepEqual(inline('___name___'), [{ t: 'em', c: [{ t: 'strong', c: [text('name')] }] }]);
    assert.deepEqual(inline('__a____'), [{ t: 'strong', c: [text('a')] }, text('__')]);
  });

  it('leaves what is not a mark as typed', () => {
    assert.deepEqual(inline('snake_case_name, 2 * 3 * 4, ~5 min'), [text('snake_case_name, 2 * 3 * 4, ~5 min')]);
    assert.deepEqual(inline('**open only'), [text('**open only')]);
    assert.deepEqual(inline('\\*not em\\*'), [text('*not em*')]);
    assert.deepEqual(inline('`code with **stars**`'), [{ t: 'code', text: 'code with **stars**' }]);
    assert.deepEqual(inline('`unclosed'), [text('`unclosed')]);
  });

  it('marks Chinese and Japanese text, which has no spaces to tell by', () => {
    assert.deepEqual(inline('这是**“重点”**文字'), [text('这是'), { t: 'strong', c: [text('“重点”')] }, text('文字')]);
    assert.deepEqual(inline('中文**粗体**中文'), [text('中文'), { t: 'strong', c: [text('粗体')] }, text('中文')]);
    assert.deepEqual(inline('*字*后面'), [{ t: 'em', c: [text('字')] }, text('后面')]);
    assert.deepEqual(inline('（*强调*）'), [text('（'), { t: 'em', c: [text('强调')] }, text('）')]);
  });

  it('leaves the stars of a sum as typed, beside text that is marked', () => {
    assert.deepEqual(inline('*字*后面 3*4*5'), [{ t: 'em', c: [text('字')] }, text('后面 3*4*5')]);
    assert.deepEqual(inline('(1+2)*3*(4) 10%*$5*2'), [text('(1+2)*3*(4) 10%*$5*2')]);
    assert.deepEqual(inline('*3*4 = 12*'), [{ t: 'em', c: [text('3*4 = 12')] }]);
  });

  it('leaves stars inside words as typed unless they stand around letters alone', () => {
    assert.deepEqual(inline('a*b c*d'), [text('a*b c*d')]);
    assert.deepEqual(inline('w*h/2*n and **bold**'), [text('w*h/2*n and '), { t: 'strong', c: [text('bold')] }]);
    assert.deepEqual(inline('a*bc*d'), [text('a'), { t: 'em', c: [text('bc')] }, text('d')]);
    assert.deepEqual(inline('共*b c*项'), [text('共'), { t: 'em', c: [text('b c')] }, text('项')]);
  });

  it('leaves a sum, a path, a name with underscores and a reference to cells as typed', () => {
    for (const typed of ['3*4', 'C:\\dir\\new', 'a_b', 'a_b_c', '[data.xlsx#Sheet1!A1:B2]']) assert.deepEqual(inline(typed), [text(typed)]);
  });
});

describe('comment Markdown: links', () => {
  it('links http(s) and mailto, written or bare', () => {
    assert.deepEqual(inline('[the spec](https://example.com/spec "Spec")'), [{ t: 'link', href: 'https://example.com/spec', c: [text('the spec')] }]);
    assert.deepEqual(inline('see https://example.com/a_(b). Then www.example.org!'), [
      text('see '),
      { t: 'link', href: 'https://example.com/a_(b)', c: [text('https://example.com/a_(b)')] },
      text('. Then '),
      { t: 'link', href: 'http://www.example.org', c: [text('www.example.org')] },
      text('!'),
    ]);
    assert.deepEqual(inline('<mailto:ana@example.com>'), [{ t: 'link', href: 'mailto:ana@example.com', c: [text('mailto:ana@example.com')] }]);
    assert.deepEqual(inline('**https://example.com**'), [{ t: 'strong', c: [{ t: 'link', href: 'https://example.com', c: [text('https://example.com')] }] }]);
  });

  it('keeps a link to anything else, pictures and HTML as typed', () => {
    assert.deepEqual(inline('[click](javascript:alert(1))'), [text('[click](javascript:alert(1))')]);
    assert.deepEqual(inline('[x](data:text/html,hi) [y](/relative)'), [text('[x](data:text/html,hi) [y](/relative)')]);
    assert.deepEqual(inline('![chart](https://example.com/c.png)'), [text('![chart](https://example.com/c.png)')]);
    assert.deepEqual(inline('<img src=x onerror=alert(1)> <b>hi</b>'), [text('<img src=x onerror=alert(1)> <b>hi</b>')]);
  });

  it('opens only safe addresses', () => {
    assert.equal(safeHref('https://example.com'), 'https://example.com');
    assert.equal(safeHref('HTTP://EXAMPLE.COM'), 'HTTP://EXAMPLE.COM');
    assert.equal(safeHref('www.example.com'), 'http://www.example.com');
    assert.equal(safeHref('tel:+15551234'), 'tel:+15551234');
    for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'java\nscript:x', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', '/path', '#top', 'https://', 'https:///x', 'mailto:']) {
      assert.equal(safeHref(bad), null, bad);
    }
  });
});

describe('comment Markdown: mentions', () => {
  it('marks the @names given, not inside code or words', () => {
    assert.deepEqual(inline('@Ann Lee can you check, @Agent?', ['Ann', 'Ann Lee', 'Agent']), [
      { t: 'mention', text: '@Ann Lee' },
      text(' can you check, '),
      { t: 'mention', text: '@Agent' },
      text('?'),
    ]);
    assert.deepEqual(inline('`@Agent` mail ana@Agent.com', ['Agent']), [{ t: 'code', text: '@Agent' }, text(' mail ana@Agent.com')]);
    // As for who a message asks (mentionsIn): an @name starts the text or follows a space.
    assert.deepEqual(inline('**@Agent** please', ['Agent']), [{ t: 'strong', c: [text('@Agent')] }, text(' please')]);
  });

  it('marks @names in Chinese text, touching the words and full-width punctuation around them', () => {
    assert.deepEqual(inline('请@宝玉看，@Agent。', ['宝玉', 'Agent']), [text('请'), { t: 'mention', text: '@宝玉' }, text('看，'), { t: 'mention', text: '@Agent' }, text('。')]);
  });
});

describe('comment Markdown: blocks', () => {
  it('keeps the line breaks of a paragraph', () => {
    assert.deepEqual(blocks('one *two*\nthree'), [{ t: 'p', c: [text('one '), { t: 'em', c: [text('two')] }, text('\nthree')] }]);
  });

  it('reads lists, nested by indentation', () => {
    assert.deepEqual(blocks('- a\n- b\n  - c\n\n3. three\n4. four'), [
      {
        t: 'list',
        ordered: false,
        start: 1,
        items: [[{ t: 'p', c: [text('a')] }], [{ t: 'p', c: [text('b')] }, { t: 'list', ordered: false, start: 1, items: [[{ t: 'p', c: [text('c')] }]] }]],
      },
      { t: 'list', ordered: true, start: 3, items: [[{ t: 'p', c: [text('three')] }], [{ t: 'p', c: [text('four')] }]] },
    ]);
    // A number inside a sentence does not start a list.
    assert.equal(blocks('We need\n2. not a list').length, 1);
  });

  it('reads quotes, headings, code and rules', () => {
    assert.deepEqual(blocks('> quoted **text**\n> more'), [{ t: 'quote', c: [{ t: 'p', c: [text('quoted '), { t: 'strong', c: [text('text')] }, text('\nmore')] }] }]);
    assert.deepEqual(blocks('## Plan\nbody'), [
      { t: 'h', level: 2, c: [text('Plan')] },
      { t: 'p', c: [text('body')] },
    ]);
    assert.deepEqual(blocks('```ts\nconst a = `x`;\n  **not bold**\n```\nafter'), [
      { t: 'code', lang: 'ts', text: 'const a = `x`;\n  **not bold**' },
      { t: 'p', c: [text('after')] },
    ]);
    assert.deepEqual(blocks('above\n\n---\n\nbelow'), [{ t: 'p', c: [text('above')] }, { t: 'hr' }, { t: 'p', c: [text('below')] }]);
    assert.deepEqual(blocks('#hashtag'), [{ t: 'p', c: [text('#hashtag')] }]);
  });

  it('draws the plain text of its marks', () => {
    assert.equal(plainText(inline('**a** [b](https://x.y) `c` @Ann', ['Ann'])), 'a b c @Ann');
  });
});

describe('comment Markdown: what a person typed shows as typed', () => {
  const p = (value: string): MdBlock => ({ t: 'p', c: [text(value)] });
  const typed = (source: string) => blocks(source, [], true);

  it('keeps empty lines, within words and between other blocks', () => {
    assert.deepEqual(typed('a\n\nb\n\n\nc'), [p('a\n\nb\n\n\nc')]);
    assert.deepEqual(blocks('a\n\nb'), [p('a'), p('b')], 'the agent writes paragraphs');
    assert.deepEqual(typed('a\n\n- b\n\n- c\n\n\nd'), [
      p('a'),
      { t: 'blank', n: 1 },
      { t: 'list', ordered: false, start: 1, items: [[p('b'), { t: 'blank', n: 1 }], [p('c')]] },
      { t: 'blank', n: 2 },
      p('d'),
    ]);
    assert.deepEqual(typed('\n\na\n\n'), [p('a')], 'none before the first words or after the last');
    assert.deepEqual(typed('> a\n>\n> b'), [{ t: 'quote', c: [p('a'), p('b')] }], 'nor in a quote');
  });

  it('keeps the spaces between words, and none around a line', () => {
    for (const person of [true, false]) assert.deepEqual(blocks('a   b  \n   c ', [], person), [p('a   b\nc')]);
  });

  it('reads indented lines as words, and the agent\u2019s as code', () => {
    assert.deepEqual(typed('a\n\n    - b'), [p('a\n\n- b')]);
    assert.deepEqual(blocks('a\n\n    - b\n\n      c\n'), [p('a'), { t: 'code', lang: '', text: '- b\n\n  c' }]);
  });

  it('tells "more than 5" from a quote', () => {
    for (const compared of ['>5', '>=3', '>= 3', '>-5', '>$5 a head', '>.5', '>5\n>6', 'a\n>5']) assert.deepEqual(typed(compared), [p(compared)], compared);
    assert.deepEqual(typed('- >5'), [{ t: 'list', ordered: false, start: 1, items: [[p('>5')]] }]);
    assert.deepEqual(typed('> 5'), [{ t: 'quote', c: [p('5')] }]);
    assert.deepEqual(typed('> a\n>5'), [{ t: 'quote', c: [p('a\n5')] }], 'in a quote it goes on with it');
    assert.deepEqual(blocks('>5'), [{ t: 'quote', c: [p('5')] }]);
  });

  it('keeps the numbers of a list that does not simply count up', () => {
    const numbers = (source: string, person = true) => blocks(source, [], person).map(block => (block.t === 'list' ? (block.numbers ?? `from ${block.start}`) : block.t));
    assert.deepEqual(numbers('3. x\n5. y'), [[3, 5]]);
    assert.deepEqual(numbers('2. x\n1. y'), [[2, 1]]);
    assert.deepEqual(numbers('1. x\n2. y\n\n1. z'), [[1, 2, 1]]);
    for (const [source, from] of [['3. x\n4. y', 3], ['1. x\n1. y', 1], ['07. x\n08. y', 7], ['1) x\n2) y', 1]] as const) assert.deepEqual(numbers(source), [`from ${from}`], source);
    assert.deepEqual(numbers('3. x\n5. y', false), ['from 3']);
    assert.deepEqual(typed('see\n> 3. x'), [p('see'), { t: 'quote', c: [p('3. x')] }], 'right under words only a 1 starts a list');
  });
});

describe('comment Markdown: ends of lines and rarer marks', () => {
  it('ends a line at a backslash', () => {
    assert.deepEqual(inline('a\\\nb'), [text('a\nb')]);
    assert.deepEqual(inline('a\\'), [text('a\\')]);
    assert.deepEqual(blocks('C:\\dir\\\nnext', [], true), [{ t: 'p', c: [text('C:\\dir\\\nnext')] }], 'a path a person typed keeps it');
  });

  it('strikes with one tilde or two, but not from one "about" to the next', () => {
    assert.deepEqual(inline('a ~b~ c'), [text('a '), { t: 'del', c: [text('b')] }, text(' c')]);
    for (const kept of ['~5 min', '~~a~', '~~~a~~~', '~$5/~$10', 'a ~ b ~ c']) assert.deepEqual(inline(`x ${kept}`), [text(`x ${kept}`)], kept);
  });

  it('pairs underscores anew without the ones to fill in', () => {
    assert.deepEqual(inline('(____)_ (__'), [text('(____)_ (__')]);
    assert.deepEqual(inline('*C ~~*a'), [{ t: 'em', c: [text('C ~~')] }, text('a')]);
  });

  it('links an address that Chinese or Japanese words touch, without them', () => {
    const link = { t: 'link', href: 'https://a.b/c', c: [text('https://a.b/c')] } as const;
    assert.deepEqual(inline('参考https://a.b/c。然后'), [text('参考'), link, text('。然后')]);
    assert.deepEqual(inline('（https://a.b/c）'), [text('（'), link, text('）')]);
    assert.deepEqual(inline('https://a.b吧'), [{ t: 'link', href: 'https://a.b', c: [text('https://a.b')] }, text('吧')]);
  });

  it('goes on with a quote on a line without its mark, and reads an underlined line as a heading', () => {
    assert.deepEqual(blocks('> a\nb\n\nc'), [{ t: 'quote', c: [{ t: 'p', c: [text('a\nb')] }] }, { t: 'p', c: [text('c')] }]);
    assert.deepEqual(blocks('> # a\nb').length, 2);
    assert.deepEqual(blocks('Plan\n===\nbody'), [{ t: 'h', level: 1, c: [text('Plan')] }, { t: 'p', c: [text('body')] }]);
  });
});

describe('comment Markdown: what it takes to draw', () => {
  it('shows a comment too deep or too big as plain text', () => {
    assert.equal(parseCommentMarkdown(`${'>'.repeat(60)} deep`), null);
    assert.equal(parseCommentMarkdown(`${'  '.repeat(60)}- deep`.replace(/^/, '- '.repeat(55))), null);
    assert.equal(parseCommentMarkdown('x'.repeat(COMMENT_MARKDOWN_LIMITS.length + 1)), null);
    const nested = Array.from({ length: 60 }, (_, n) => `${'  '.repeat(n)}- level ${n}`).join('\n');
    assert.equal(parseCommentMarkdown(nested), null);
    // Within the limits it is drawn.
    assert.ok(parseCommentMarkdown(Array.from({ length: 10 }, (_, n) => `${'  '.repeat(n)}- level ${n}`).join('\n')));
  });

  it('leaves the delimiters past the limit as typed', () => {
    const many = '_a_ '.repeat(COMMENT_MARKDOWN_LIMITS.delimiters);
    const nodes = inline(many.trim());
    assert.equal(nodes.filter(node => node.t === 'em').length, COMMENT_MARKDOWN_LIMITS.delimiters / 2);
  });
});
