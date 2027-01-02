import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyMark, applyOps, type Block, blocksToMarkdown, blockXml, docFromDisk, docToDisk, docToJson, drawsAsFormula, FORMULA_MAX, formulasIn, formulaTyped, inStartedFormula, type Inline, isAtom, type Marks,
  marksWithChanges, newBlock, parseMarkdown, parseMarkdownInline, readFormatChanges, textToInline,
} from '../src/index.ts';

let serial = 0;
const ids = { take: () => `m.${++serial}` };
const spans = (line: string) => formulasIn(line).map(({ tex }) => tex);

/** A line as its runs: LaTeX in `⟨…⟩`, other words with their marks after them. */
function shown(inline: readonly Inline[]): string {
  let out = '';
  let open = '';
  const markOf = (marks: Marks | undefined) => Object.entries(marks ?? {}).map(([name, value]) => (value === true ? name : `${name}=${value}`)).sort().join('+');
  for (const item of inline) {
    const marks = isAtom(item) ? '' : markOf(item.marks);
    if (marks !== open) out += (open && `}${open}`) + (marks && '{');
    open = marks;
    out += isAtom(item) ? `<${item.atom}>` : item.ch;
  }
  return out + (open && `}${open}`);
}
const read = (markdown: string) => shown(parseMarkdownInline(markdown, ids));

function paragraph(...runs: Array<[string, Marks?]>): Block {
  const block = newBlock('paragraph', ids.take());
  block.inline = runs.flatMap(([text, marks]) => textToInline(text, ids, marks));
  return block;
}
const written = (...runs: Array<[string, Marks?]>) => blocksToMarkdown([paragraph(...runs)]);
const TEX = { code: 'latex' } as const;

describe('which dollar signs make a formula', () => {
  it('takes mathematics', () => {
    assert.deepEqual(spans('Let $x$ be in $\\mathbb{R}^n$, so $E = mc^2$.'), ['x', '\\mathbb{R}^n', 'E = mc^2']);
    assert.deepEqual(spans('其中$n$个，$x>0$。'), ['n', 'x>0']);
    assert.deepEqual(spans('$[0, 1)$ $]a, b]$ $P(A|B)$ $-5$ $\\{x \\mid x > 0\\}$ $x\\$y$'), ['[0, 1)', ']a, b]', 'P(A|B)', '-5', '\\{x \\mid x > 0\\}', 'x\\$y']);
    assert.deepEqual(spans('10$^{-3}$ m, $\\alpha$-decay'), ['^{-3}', '\\alpha']);
  });

  it('leaves money, words, names in code and patterns', () => {
    for (const line of [
      'It costs $5 and then $6 more', 'From $5–$10 a month', 'US$5 and A$6', '$100 USD$', '$10k-$20k', '$5/$6', 'echo $HOME $USER', '$HOME/bin and $PATH',
      '$price$', '$the cost of living$', '$x to y$', '$Id$', '$50%$', '$#a$', '$a & b$', '$...$', '$ x$', '$x $', '$$x$$', '\\$x$', '$x$y', '$[a-z]+$', '$\\w+$', '$foo->bar$', '$"x"$', '$x_$', '$(x$', '$\u200bx$', '$a\ufffcb$',
    ])
      assert.deepEqual(spans(line), [], line);
  });

  it('draws nothing empty, over long or with characters nobody sees', () => {
    assert.equal(drawsAsFormula(' '), false);
    assert.equal(drawsAsFormula('x\u200b'), false);
    assert.equal(drawsAsFormula('x\ty'), true);
    assert.equal(drawsAsFormula('\u{1d465}'.repeat(FORMULA_MAX)), true);
    assert.equal(drawsAsFormula('x'.repeat(FORMULA_MAX + 1)), false);
  });

  it('takes the one that was just closed, once something follows it', () => {
    assert.equal(formulaTyped('costs $5 or $x^2$', ' ')?.tex, 'x^2');
    assert.equal(formulaTyped('$a \\$ b$', '.')?.tex, 'a \\$ b');
    for (const [line, next] of [['$x^2$', 'a'], ['$x^2$', '('], ['$x^2', ' '], ['a$x$', ' '], ['$', ' '], ['', ' ']] as const) assert.equal(formulaTyped(line, next), null, line + next);
  });

  it('knows a formula that is being typed', () => {
    for (const line of ['$a*b', 'so $\\alpha_1', '$x_i']) assert.equal(inStartedFormula(line), true, line);
    for (const line of ['$5 *b', '$price *b', 'a$b', '$x$ *b', '\\$x']) assert.equal(inStartedFormula(line), false, line);
  });
});

describe('formulas in Markdown', () => {
  it('reads one between dollar signs, whatever signs of Markdown it holds', () => {
    assert.equal(read('So $a_1*b_1$ and $c_2*d_2$, **$x$ bold**'), 'So {a_1*b_1}code=latex and {c_2*d_2}code=latex, {x}bold+code=latex{ bold}bold');
    assert.equal(read('*a $x*y$ b*'), '{a }italic{x*y}code=latex+italic{ b}italic');
    assert.equal(read('[$[0, 1)$](https://a.b)'), '{[0, 1)}code=latex+link=https://a.b');
    assert.equal(read('It costs $5 or $6, `$x$` and \\$x$'), 'It costs $5 or $6, {$x$}code and $x$');
  });

  it('reads one in a table cell, bars and all', () => {
    const [table] = parseMarkdown('| a | $|x|$ | $P(A\\|B)$ |\n| - | - | - |\n| $5 | $6 | `a|b` |', ids);
    const cells = table!.children!.map(row => row.children!.map(cell => shown(cell.children![0]!.inline!)));
    assert.deepEqual(cells, [['a', '{|x|}code=latex', '{P(A|B)}code=latex'], ['$5', '$6', '{a|b}code']]);
    const again = parseMarkdown(blocksToMarkdown([table!]), ids)[0]!;
    assert.deepEqual(again.children!.map(row => row.children!.map(cell => shown(cell.children![0]!.inline!))), cells);
  });

  it('keeps the signs when the page makes the formulas itself', () => {
    assert.equal(shown(parseMarkdownInline('**a** $x_1 + y_1$ $`z`$', ids, {}, { keepDollars: true })), '{a}bold $x_1 + y_1$ {z}code=latex');
  });

  it('writes one between dollar signs, quoted where it would not be read as one', () => {
    assert.equal(written(['So '], ['a_1*b_1', TEX], ['.']), 'So $a_1*b_1$.');
    assert.equal(written(['x', TEX], ['s are']), '$`x`$s are');
    assert.equal(written(['speed', TEX]), '$`speed`$');
    assert.equal(read('$`speed`$ and $``a`b``$'), '{speed}code=latex and {a`b}code=latex');
  });

  it('leaves the dollar signs of the text alone, and escapes one that would open a formula', () => {
    assert.equal(written(['It costs $5 or $6 at $HOME']), 'It costs $5 or $6 at $HOME');
    assert.equal(written(['Type $x$ for ', undefined], ['x', TEX]), 'Type \\$x$ for $x$');
    assert.equal(read('Type \\$x$ for $x$'), 'Type $x$ for {x}code=latex');
  });

  it('reads back every line it writes', () => {
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    const pieces = ['$', '$', '$', 'x', 'y^2', '5', '10 ', ' ', 'word', '\\', '`', '*', '_', '|', '(', ')', ',', '=', '\\$', '中', '~', '<', ']', '['];
    const looks: Array<Marks | undefined> = [undefined, undefined, undefined, { bold: true }, { code: true }, { link: 'https://a.b' }];
    const text = (size: number) => Array.from({ length: 1 + random(size) }, () => pieces[random(pieces.length)]!).join('');
    for (let turn = 0; turn < 4000; turn++) {
      const line = Array.from({ length: 1 + random(4) }, (): [string, Marks?] => {
        const tex = random(3) === 0;
        const look = looks[random(looks.length)];
        const words = text(tex ? 3 : 8).trim() || 'x';
        return tex ? [words.replace(/[`\\]+$|^`+/g, '') || 'x', TEX] : [look?.code ? 'code' : words, look];
      });
      // A run of dollar signs alone is about dollar signs; the other signs have tests of their own.
      const block = paragraph(...line);
      const wrote = blocksToMarkdown([block]);
      const dollars = (inline: readonly Inline[]) => shown(inline).replace(/[^]*?(\{[^{}]*\}code=latex|\$|$)/g, '$1');
      assert.equal(dollars(parseMarkdownInline(wrote, ids)), dollars(block.inline!), `${JSON.stringify(line)} → ${wrote}`);
    }
  });
});

describe('a formula in the model', () => {
  const block = paragraph(['So '], ['x^2', { ...TEX, bold: true }], [' and '], ['x', { code: true }]);

  it('is a code mark with its language, on disk, in the view and in the page’s JSON', () => {
    const again = docFromDisk(JSON.parse(JSON.stringify(docToDisk({ rev: 1, blocks: [block] }))));
    assert.deepEqual(again.blocks[0], block);
    assert.match(blockXml(block), /<t id='[^']+' marks='bold code' language='latex'>x\^2<\/t>/);
    assert.match(blockXml(block), /<t id='[^']+' marks='code'>x<\/t>/);
    const [content] = (docToJson({ rev: 1, blocks: [block] }) as { content: Array<{ content: Array<{ marks?: unknown }> }> }).content;
    assert.deepEqual(content!.content.map(({ marks }) => marks), [undefined, [{ type: 'bold' }, { type: 'code', attrs: { language: 'latex' } }], undefined, [{ type: 'code' }]]);
  });

  it('comes from a mark that names LaTeX; code in any other language is code', () => {
    assert.deepEqual(applyMark(undefined, { type: 'code', attrs: { language: 'latex' } }, true), { code: 'latex' });
    assert.deepEqual(applyMark(undefined, { type: 'code', language: 'latex' }, true), { code: 'latex' });
    assert.deepEqual(applyMark(undefined, { type: 'code', attrs: { language: 'js' } }, true), { code: true });
    assert.equal(applyMark({ code: 'latex' }, { type: 'code' }, false), undefined);
  });

  it('takes the words an agent writes inside it, and gives way to those written over all of it', () => {
    const apply = (op: object, options: object = {}) => {
      const session = { sess: 'a0000000001', next: 1 };
      const start = { rev: 1, blocks: parseMarkdown('Energy $E = mc^2$.', { take: () => `${session.sess}.${session.next++}` }) };
      return applyOps(start, [op], session, options).doc.blocks;
    };
    const after = (op: object) => blocksToMarkdown(apply(op)).trim();
    const find = (text: string) => ({ kind: 'find', text });
    assert.equal(after({ op: 'replace', target: find('c^'), source: { text: 'd^' } }), 'Energy $E = md^2$.');
    assert.equal(after({ op: 'replace', target: find('c^'), source: { markdown: 'd^' } }), 'Energy $E = md^2$.');
    assert.equal(after({ op: 'insert', target: find('m'), source: { text: '_0' } }), 'Energy $E = m_0c^2$.');
    assert.equal(after({ op: 'replace', target: find('E = mc^2'), source: { text: 'is $5' } }), 'Energy is $5.');
    assert.equal(after({ op: 'replace', target: find('E = mc^2'), source: { markdown: '$F = ma$' } }), 'Energy $F = ma$.');
    const [suggested] = apply({ op: 'replace', target: find('mc'), source: { text: 'ab' } }, { suggest: { id: 'sg_1', info: { by: 'owner', at: '2026-12-27T00:00:00Z' } } });
    assert.match(blockXml(suggested!), /op='ins'><t id='[^']+' marks='code' language='latex'>ab<\/t>/);
  });

  it('can be a suggested change of format', () => {
    assert.deepEqual(marksWithChanges(undefined, readFormatChanges('fmt:+code=latex')!), { code: 'latex' });
    assert.equal(readFormatChanges('fmt:+code=js'), null);
  });
});
