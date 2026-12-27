import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diagramWidth } from '../src/code/diagram-size.ts';
import { grammarReady, highlight, htmlToRanges, loadGrammar } from '../src/code/highlight.ts';
import { findLanguage, grammarFor, languageLabel, liveKind } from '../src/code/languages.ts';
import { csvRows } from '../src/code/csv-cells.ts';
import { csvToHtml, markdownInline, markdownToHtml } from '../src/code/render-text.ts';

describe('code languages', () => {
  it('finds a language by key or alias and names its grammar', () => {
    assert.equal(findLanguage('PY')?.key, 'python');
    assert.equal(findLanguage('tsx')?.key, 'typescript');
    assert.equal(findLanguage('cobol'), null);
    assert.equal(grammarFor(null), 'auto');
    assert.equal(grammarFor('html'), 'html');
    assert.equal(grammarFor('plain'), null);
    assert.equal(grammarFor('lean'), 'lean');
    assert.equal(liveKind('tex'), 'latex');
    assert.equal(liveKind('python'), null);
  });

  it('labels the button by language, or auto with what was detected', () => {
    assert.equal(languageLabel('js'), 'JavaScript');
    assert.equal(languageLabel(null), 'auto');
    assert.equal(languageLabel(null, 'python'), 'auto (python)');
    assert.equal(languageLabel(null, 'html'), 'auto (html)');
    assert.equal(languageLabel('cobol'), 'cobol');
  });

});

describe('highlighting', () => {
  it('reads highlight.js HTML as ranges that tile the text, entities decoded', () => {
    const html = '<span class="hljs-keyword">if</span> a &lt; b &amp;&amp; <span class="hljs-string">&quot;x&#x27;<span class="hljs-subst">y</span>&quot;</span>';
    const text = 'if a < b && "x\'y"';
    const all = htmlToRanges(html, true);
    let at = 0;
    for (const range of all) {
      assert.equal(range.from, at);
      at = range.to;
    }
    assert.equal(at, text.length);
    const classed = htmlToRanges(html);
    assert.deepEqual(
      classed.map(range => [text.slice(range.from, range.to), range.classes]),
      [
        ['if', 'hljs-keyword'],
        ['"x\'', 'hljs-string'],
        ['y', 'hljs-string hljs-subst'],
        ['"', 'hljs-string'],
      ],
    );
  });

  it('highlights Python once its grammar is loaded, and detects it under auto', async () => {
    const code = 'def greet(name):\n    return f"hi {name}"  # say hi\n';
    assert.equal(await loadGrammar('python'), true);
    assert.ok(grammarReady('python'));
    const made = highlight(code, 'python')!;
    const words = made.ranges.map(range => [code.slice(range.from, range.to), range.classes]);
    assert.ok(words.some(([word, classes]) => word === 'def' && classes === 'hljs-keyword'));
    assert.ok(words.some(([word, classes]) => word === '# say hi' && classes === 'hljs-comment'));
    assert.equal(await loadGrammar('auto'), true);
    const auto = highlight('def greet(name):\n    """Say hi."""\n    return f"hi {name}"\n\nclass Thing(object):\n    def __init__(self):\n        self.x = None\n', 'auto')!;
    assert.equal(auto.detected, 'python');
    assert.equal(highlight('x', 'cobol'), null);
  });
});

describe('live CSV and Markdown', () => {
  it('reads CSV cells with the place each is written in', () => {
    const text = (source: string) => csvRows(source).map(row => row.map(cell => cell.text));
    assert.deepEqual(text('a,"b, c","say ""hi"""\r\n1,"two\nlines",3\n'), [
      ['a', 'b, c', 'say "hi"'],
      ['1', 'two\nlines', '3'],
    ]);
    assert.deepEqual(text(''), []);
    assert.deepEqual(text('a\n\nb'), [['a'], [''], ['b']]);
    assert.deepEqual(text(' "x, y",it"s'), [[' x, y', 'it"s']]);
    assert.deepEqual(csvRows('a,"b"\r\nc'), [
      [{ text: 'a', from: 0, to: 1 }, { text: 'b', from: 2, to: 5 }],
      [{ text: 'c', from: 7, to: 8 }],
    ]);
  });

  it('draws CSV as a table with a header row, escaped and padded', () => {
    assert.equal(csvToHtml('name,qty\n<b>,1,extra'), '<table><thead><tr><th>name</th><th>qty</th><th></th></tr></thead><tbody><tr><td>&lt;b&gt;</td><td>1</td><td>extra</td></tr></tbody></table>');
    assert.equal(csvToHtml(''), '');
  });

  it('draws inline Markdown, with links to the web, to mail and within the page', () => {
    assert.equal(markdownInline('**bold** and *it* and ~~gone~~ and `a*b*`'), '<strong>bold</strong> and <em>it</em> and <s>gone</s> and <code>a*b*</code>');
    assert.equal(markdownInline('[x](https://e.com/a_(b)?a=1&b=2)'), '<a href="https://e.com/a_(b)?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">x</a>');
    assert.equal(markdownInline('[up](#top)'), '<a href="#top">up</a>');
    assert.equal(markdownInline('[x](javascript:alert(1))'), '[x](javascript:alert(1))');
    assert.equal(markdownInline('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  });

  it('leaves the stars of products and footnotes alone', () => {
    for (const words of ['2*3*4', '3 *4 *5', 'a*b + c *d', 'price*, and tax*.', '$5*2 and $6*3']) assert.equal(markdownInline(words), words);
    assert.equal(markdownInline('so *very* good'), 'so <em>very</em> good');
  });

  it('draws Markdown blocks: headings, lists, tasks, quotes and tables', () => {
    const source = ['# Title', '', '- one', '  - nested', '- [x] done', '1. first', '', '> quoted', '> again', '', '| a | b |', '|:---|---:|', '| 1 \\| 2 |', '', '---', 'line one', 'line two'].join('\n');
    assert.equal(
      markdownToHtml(source),
      [
        '<h1>Title</h1>',
        '<ul><li>one<ul><li>nested</li></ul></li><li class="task"><input type="checkbox" disabled checked>done</li></ul><ol><li>first</li></ol>',
        '<blockquote>quoted</blockquote><blockquote>again</blockquote>',
        '<table><thead><tr><th style="text-align:left">a</th><th style="text-align:right">b</th></tr></thead><tbody><tr><td style="text-align:left">1 | 2</td><td style="text-align:right"></td></tr></tbody></table>',
        '<hr>',
        '<p>line one<br>line two</p>',
      ].join(''),
    );
  });

  it('numbers lists as they are written', () => {
    assert.equal(markdownToHtml('3. c\n4. d'), '<ol start="3"><li>c</li><li>d</li></ol>');
    assert.equal(markdownToHtml('1. a\n1. b'), '<ol><li>a</li><li>b</li></ol>');
    assert.equal(markdownToHtml('1. a\n\n2. b'), '<ol><li>a</li><li>b</li></ol>');
    assert.equal(markdownToHtml('1. a\n5) b'), `<ol><li value="1">a</li><li value="5" style="list-style-type:'5) '">b</li></ol>`);
    assert.equal(markdownToHtml('1. März\n1. April'), '<ol><li value="1">März</li><li value="1">April</li></ol>');
  });
});

describe('diagram size', () => {
  it('reads how wide a drawn diagram is at its full size, from its view box or else its style', () => {
    assert.equal(diagramWidth('0 0 2556.5 420', 'max-width: 900px;'), 2556.5);
    assert.equal(diagramWidth('-50,-10,1263,633', null), 1263);
    assert.equal(diagramWidth(null, 'max-width: 812.25px; background: none;'), 812.25);
    assert.equal(diagramWidth('0 0 0 0', null), null);
    assert.equal(diagramWidth(null, 'max-width: 100%;'), null);
  });
});
