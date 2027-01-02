/** A doc as an article for a site with a look of its own: HTML in tags alone, and the same text as Markdown. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { marked } from 'marked';
import { type Article, type ArticleRequest, type Block, blocksToMarkdown, type DrawnCode, type ExportSource, type Inline, isCodePicture, languageOf, linkAnchors, type Marks, renderArticle } from '../src/index.ts';

let serial = 0;
const id = () => `t.${++serial}`;
const words = (text: string, marks?: Marks): Inline[] => Array.from(text, ch => ({ id: id(), ch, ...(marks ? { marks } : {}) }));
const atom = (kind: string, attrs: Record<string, unknown> = {}, marks?: Marks): Inline => ({ id: id(), atom: kind as 'media', attrs, ...(marks ? { marks } : {}) });
const p = (inline: string | Inline[], attrs?: Record<string, unknown>): Block => ({ id: id(), type: 'paragraph', inline: typeof inline === 'string' ? words(inline) : inline, ...(attrs ? { attrs } : {}) });
const h = (level: number, text: string | Inline[], attrs: Record<string, unknown> = {}): Block => p(text, { heading: level, ...attrs });
const box = (type: Block['type'], children: Block[], attrs?: Record<string, unknown>): Block => ({ id: id(), type, children, ...(attrs ? { attrs } : {}) });
const code = (text: string, language?: string): Block => ({ id: id(), type: 'codeBlock', inline: words(text), ...(language ? { attrs: { language } } : {}) });
const list = (kind: string, items: Block[][], attrs: Record<string, unknown> = {}): Block => box('list', items.map(children => box('listItem', children)), { kind, ...attrs });
const task = (checked: boolean, ...children: Block[]): Block => box('listItem', children, { checked });
const cell = (text: string | Block[], attrs?: Record<string, unknown>): Block => box('cell', typeof text === 'string' ? [p(text)] : text, attrs);
const table = (...rows: Block[][]): Block => box('table', rows.map(cells => box('tableRow', cells)));

const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAFCAYAAAB8ZH1oAAAAEklEQVR4nGP8z8Dwn4EIwDiqEADzkgT8cYjzpwAAAABJRU5ErkJggg==', 'base64'));
const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" viewBox="0 0 40 20"><rect width="40" height="20"/></svg>';
const PHOTO = 'blob/0123456789abcdef0123456789abcdef';
const DRAWN = 'blob/fedcba9876543210fedcba9876543210';
const CLIP = 'blob/00000000000000000000000000000001';
const LONG_CLIP = 'blob/00000000000000000000000000000002';
const CHART = { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="9" height="9"/></svg>', width: 200, height: 100, title: 'Sales "A" <B>' };
const YOUTUBE = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

const photo = (attrs: Record<string, unknown> = {}, marks?: Marks): Inline => atom('media', { blob: PHOTO, dims: { w: 10, h: 5 }, ...attrs }, marks);
const clip = (name: string, blob = CLIP): Inline => atom('media', { blob, mime: 'video/mp4', name });

function sourceOf(blocks: Block[] | { name: string; blocks: Block[] }[], over: Partial<ExportSource> = {}): ExportSource {
  const given = blocks.length && 'name' in blocks[0]! ? (blocks as { name: string; blocks: Block[] }[]) : [{ name: 'Tab 1', blocks: blocks as Block[] }];
  const { tabs, anchors } = linkAnchors(given.map((tab, index) => ({ id: `0000000${index}-0000`, ...tab })));
  return {
    title: 'The plan', rev: 1, paper: 'a4', tabs, anchors, enums: {}, names: {}, refs: {}, fonts: { headings: 'serif', text: 'sans' }, theme: null, language: languageOf(tabs),
    blob: ref => (ref === PHOTO ? PNG : ref === DRAWN ? new TextEncoder().encode(SVG_TEXT) : null),
    visual: ref => (ref === 'node/chart' ? CHART : null),
    ...over,
  };
}

type Site = Article & { markdown: string };
const site = (blocks: Parameters<typeof sourceOf>[0], request: Partial<ArticleRequest> = {}, over: Partial<ExportSource> = {}): Site =>
  renderArticle(sourceOf(blocks, over), { links: 'keep', look: 'plain', markdown: true, ...request }) as Site;
/** The same with every diagram and formula drawn. */
function drawn(blocks: Block[], request: Partial<ArticleRequest> = {}): Site {
  const found = site(blocks, request).pictures.filter(isCodePicture);
  return site(blocks, { ...request, drawn: new Map(found.map(({ key }): [string, DrawnCode] => [key, { width: 76.4, height: 18.2, title: '' }])) });
}
const video = (ref: string) => (ref === CLIP ? { key: ref.slice(5), mime: 'video/mp4', bytes: 9 } : null);

/** What both texts are, for one kind of block after the other: nothing but this is in them. */
const ROWS: [what: string, blocks: Block[], html: string, markdown: string][] = [
  ['headings under the title', [h(2, 'Two'), h(6, 'Six')], '<h2>Two</h2><h6>Six</h6>', '## Two\n\n###### Six\n'],
  ['headings with a first level, all one down', [h(1, 'One'), h(2, 'Two'), h(5, 'Five'), h(6, 'Six')], '<h2>One</h2><h3>Two</h3><h6>Five</h6><h6>Six</h6>', '## One\n\n### Two\n\n###### Five\n\n###### Six\n'],
  ['numbered headings', [h(2, 'A', { numbered: 1 }), h(3, 'B', { numbered: 1 })], '<h2>1. A</h2><h3>1.1 B</h3>', '## 1. A\n\n### 1.1 B\n'],
  ['paragraphs, and none for an empty one', [p('One'), p(''), p('  '), p([atom('hardBreak')]), p('Two')], '<p>One</p><p>Two</p>', 'One\n\nTwo\n'],
  ['a line break', [p([...words('a'), atom('hardBreak'), ...words('b')])], '<p>a<br>b</p>', 'a\\\nb\n'],
  ['alignment, colours, fonts and sizes left out', [p([...words('a', { textColor: 'red' }), ...words('b', { fontSize: '20', fontFamily: 'serif' })], { align: 'center', indent: 24 })], '<p>ab</p>', 'ab\n'],
  ['marks', [p([...words('b', { bold: true }), ...words(' '), ...words('i', { italic: true }), ...words(' '), ...words('s', { strike: true }), ...words(' '), ...words('c<', { code: true })])], '<p><strong>b</strong> <em>i</em> <del>s</del> <code>c&lt;</code></p>', '**b** *i* ~~s~~ `c<`\n'],
  ['marks inside one another', [p([...words('all ', { bold: true }), ...words('of', { bold: true, italic: true }), ...words(' it', { bold: true })])], '<p><strong>all </strong><strong><em>of</em></strong><strong> it</strong></p>', '**all *of* it**\n'],
  ['one run where only a colour changes', [p([...words('re', { bold: true }), ...words('d', { bold: true, textColor: 'red' })])], '<p><strong>red</strong></p>', '**red**\n'],
  ['a highlight and a line under', [p([...words('high', { highlight: 'yellow' }), ...words(' under', { underline: true })])], '<p><mark>high</mark><u> under</u></p>', 'high under\n'],
  ['raised and lowered', [p([...words('10'), ...words('6', { baseline: 'super' }), ...words(' H'), ...words('2', { baseline: 'sub' }), ...words(' 1'), ...words('st', { baseline: 'super' })])], '<p>10<sup>6</sup> H<sub>2</sub> 1<sup>st</sup></p>', '10⁶ H₂ 1st\n'],
  ['links', [p([...words('a "b"', { link: 'https://example.com/?a=1&b=(2)' }), ...words(' '), ...words('inside', { link: '#nowhere' }), ...words(' '), ...words('mail', { link: 'mailto:me@example.com' })])], '<p><a href="https://example.com/?a=1&amp;b=(2)">a "b"</a> inside <a href="mailto:me@example.com">mail</a></p>', '[a "b"](https://example.com/?a=1&b=\\(2\\)) inside [mail](mailto:me@example.com)\n'],
  ['a quote', [box('blockquote', [p('Said'), box('blockquote', [p('Before')])])], '<blockquote><p>Said</p><blockquote><p>Before</p></blockquote></blockquote>', '> Said\n>\n> > Before\n'],
  ['a line across', [p('a'), { id: id(), type: 'horizontalRule' }, p('b')], '<p>a</p><hr><p>b</p>', 'a\n\n___\n\nb\n'],
  ['a list in a list', [list('bullet', [[p('A'), list('ordered', [[p('B')]])], [p('C')]])], '<ul><li>A<ol><li>B</li></ol></li><li>C</li></ul>', '- A\n  1. B\n- C\n'],
  ['a list that starts at 3', [list('ordered', [[p('A')], [p('B')]], { start: 3 })], '<ol start="3"><li>A</li><li>B</li></ol>', '3. A\n4. B\n'],
  ['more under an item', [list('ordered', [[p('A'), p('more'), code('x', 'js')]])], '<ol><li>A<p>more</p><pre><code class="language-js">x</code></pre></li></ol>', '1. A\n\n   more\n\n   ```js\n   x\n   ```\n'],
  ['tasks', [box('list', [task(true, p('Done')), task(false, p('Open'))], { kind: 'check' })], '<ul><li><input type="checkbox" disabled checked> Done</li><li><input type="checkbox" disabled> Open</li></ul>', '- [x] Done\n- [ ] Open\n'],
  ['two lists, one after the other', [list('bullet', [[p('A')]]), list('bullet', [[p('B')]]), list('ordered', [[p('C')]]), list('ordered', [[p('D')]])], '<ul><li>A</li></ul><ul><li>B</li></ul><ol><li>C</li></ol><ol><li>D</li></ol>', '- A\n\n* B\n\n1. C\n\n1) D\n'],
  ['code', [code('if (a < b) {\n\tc();\n}', 'ts'), code('x'), code('y', 'bad "name"'), code('z', 'c++')], '<pre><code class="language-ts">if (a &lt; b) {\n\tc();\n}</code></pre><pre><code>x</code></pre><pre><code>y</code></pre><pre><code class="language-c++">z</code></pre>', '```ts\nif (a < b) {\n\tc();\n}\n```\n\n```\nx\n```\n\n```\ny\n```\n\n```c++\nz\n```\n'],
  ['code with backticks', [code('```\nx\n```', 'md2'), p(words('a`b', { code: true }))], '<pre><code class="language-md2">```\nx\n```</code></pre><p><code>a`b</code></p>', '````md2\n```\nx\n```\n````\n\n``a`b``\n'],
  ['code that shows as a table', [code('a,b\n1,2', 'csv')], '<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>', '| a | b |\n| --- | --- |\n| 1 | 2 |\n'],
  ['a table', [table([cell('H', { header: true }), cell('I', { header: true })], [cell('a|b'), cell('', { align: 'right', background: '#102030' })])], '<table><thead><tr><th>H</th><th>I</th></tr></thead><tbody><tr><td>a|b</td><td></td></tr></tbody></table>', '| H | I |\n| --- | --- |\n| a\\|b |  |\n'],
  ['a table with its headings at the side', [table([cell('H', { header: true }), cell('a')], [cell('I', { header: true }), cell('b')])], '<table><tbody><tr><th>H</th><td>a</td></tr><tr><th>I</th><td>b</td></tr></tbody></table>', '| H | a |\n| --- | --- |\n| I | b |\n'],
  ['a cell of several blocks', [table([cell([p('one'), p('two'), list('bullet', [[p('x')], [p('y')]])])])], '<table><tbody><tr><td><p>one</p><p>two</p><ul><li>x</li><li>y</li></ul></td></tr></tbody></table>', '| one two • x • y |\n| --- |\n'],
  ['a picture alone', [p([photo({ alt: 'A "photo" [1]', width: 'small', align: 'center' })])], '<figure><img src="oa-picture:p1" alt="A &quot;photo&quot; [1]" width="10" height="5"></figure>', '![A "photo" \\[1\\]](oa-picture:p1)\n'],
  ['a picture among words', [p([...words('see '), photo({ alt: 'it' }), ...words('.')])], '<p>see <img src="oa-picture:p1" alt="it" width="10" height="5">.</p>', 'see ![it](oa-picture:p1).\n'],
  ['a picture that goes somewhere', [p([photo({ alt: 'it' }, { link: 'https://example.com/' })])], '<figure><a href="https://example.com/"><img src="oa-picture:p1" alt="it" width="10" height="5"></a></figure>', '[![it](oa-picture:p1)](https://example.com/)\n'],
  ['a picture with a caption', [box('figure', [p([photo({ alt: 'it' })]), p([...words('A '), ...words('caption', { bold: true })]), p('More')])], '<figure><img src="oa-picture:p1" alt="it" width="10" height="5"><figcaption>A <strong>caption</strong><br>More</figcaption></figure>', '![it](oa-picture:p1)\n\n*A **caption***\n\n*More*\n'],
  ['a cropped picture and a drawing', [p([photo({ alt: 'Part', crop: { x: 0.5, y: 0, w: 0.5, h: 1 } })]), p([atom('media', { blob: DRAWN, alt: 'Drawn' })])], '<figure><img src="oa-picture:p1" alt="Part" width="5" height="5"></figure><figure><img src="oa-picture:p2" alt="Drawn" width="40" height="20"></figure>', '![Part](oa-picture:p1)\n\n![Drawn](oa-picture:p2)\n'],
  ['a chart', [{ id: id(), type: 'embed', attrs: { ref: 'node/chart', caption: 'Up <again>', width: 'medium', align: 'center' } }], '<figure><img src="oa-picture:p1" alt="Sales &quot;A&quot; &lt;B&gt;" width="200" height="100"><figcaption>Up &lt;again&gt;</figcaption></figure>', '![Sales "A" \\<B>](oa-picture:p1)\n\n*Up \\<again>*\n'],
  ['a YouTube video without its picture', [p([atom('media', { src: YOUTUBE, alt: 'Song' })])], `<p><a href="${YOUTUBE}">▶ Song</a></p>`, `[▶ Song](${YOUTUBE})\n`],
  ['chips', [p([atom('date', { ts: '2026-12-21' }), ...words(', '), atom('mention', { principal: 'x', name: 'Ann' }), ...words(', '), atom('dropdown', { enum: 'state', index: 1 })])], '<p>Dec 21, 2026, @Ann, Draft</p>', 'Dec 21, 2026, @Ann, Draft\n'],
  ['a table of contents, its heading and a section nobody wrote yet', [h(2, 'Contents'), code('', 'toc'), { id: id(), type: 'pending' }, h(2, 'A')], '<h2>A</h2>', '## A\n'],
];

describe('a doc for a site with a look of its own', () => {
  for (const [what, blocks, html, markdown] of ROWS) {
    it(what, () => {
      const made = site(blocks, {}, { enums: { state: ['Done', 'Draft'] } });
      assert.equal(made.html, html);
      assert.equal(made.markdown, markdown);
    });
  }

  const everything = (): Block[] => [...ROWS.flatMap(([, blocks]) => blocks), p([clip('a <b>.mp4')]), p([...words('x'), atom('footnote', { footnote: 7 })]), p(words('E = mc^2', { code: 'latex' })), code('graph TD; a-->b', 'mermaid'), p('The note.', { footnote: 7 })];

  it('no style, no class or id but those of code and footnotes, no address of the doc, and no tag in the Markdown', () => {
    for (const links of ['keep', 'notes'] as const) {
      const { html, markdown } = drawn(everything(), { links, video });
      const attributes = [...html.matchAll(/<[a-z][^>]*>/g)].flatMap(([tag]) => [...tag.matchAll(/ ([a-z]+)="([^"]*)"/g)]);
      assert.deepEqual([...new Set(attributes.map(([, name]) => name))].sort(), ['alt', 'class', 'height', 'href', 'id', 'preload', 'src', 'start', 'type', 'width']);
      for (const [, name, value] of attributes) {
        if (name === 'class') assert.match(value!, /^(?:language-[\w+#.-]+|footnotes)$/);
        if (name === 'id') assert.match(value!, /^(?:fn|fnref)-\d+$/);
      }
      assert.doesNotMatch(html + markdown, /blob\//);
      assert.doesNotMatch(markdown.replace(/^( *)(`{3,})[^`]*\n[\s\S]*?\n\1\2$|(`+)[^`]+\3/gm, ''), /(?<!\\)<[a-z/!?]/i);
    }
  });

  it('both texts name the same pictures and videos, whichever look the HTML has', () => {
    const namesIn = (text: string) => [...new Set(text.match(/oa-(?:picture|video):\w+/g))].sort();
    for (const look of ['plain', 'styled'] as const) {
      const made = drawn(everything(), { look, video, hasStill: () => true });
      assert.deepEqual(namesIn(made.markdown), namesIn(made.html));
      assert.deepEqual(namesIn(made.html), [...made.pictures.map(({ name }) => `oa-picture:${name}`), ...made.videos!.map(({ name }) => `oa-video:${name}`)].sort());
    }
  });

  it('a styled article is as it was, with none of the new fields', () => {
    const made = renderArticle(sourceOf(everything()), { links: 'keep' });
    assert.deepEqual(Object.keys(made), ['title', 'digest', 'language', 'html', 'characters', 'pictures', 'notes']);
    assert.equal(made.html, renderArticle(sourceOf(everything()), { links: 'keep', look: 'styled' }).html);
    assert.match(made.html, /^<section style="/);
  });

  it('the Markdown reads back as the HTML', () => {
    // What marked writes otherwise, and what a picture alone is: a paragraph to it.
    const alike = (html: string) =>
      html
        .replace(/<input ([^>]*)>/g, (_, attrs: string) => `<input${attrs.includes('checked=') || / checked/.test(` ${attrs}`) ? ' checked' : ''}>`)
        .replace(/<\/?(?:figure|p)>/g, '')
        .replace(/ (?:width|height)="\d+"/g, '')
        .replace(/&(?:quot|amp);/g, entity => (entity === '&quot;' ? '"' : '&'))
        .replace(/\s*\n\s*/g, '');
    const same = ROWS.filter(([what]) => !/highlight|raised|caption|chart|several blocks|at the side|inside one another/.test(what));
    for (const [what, blocks] of same) {
      const made = site(blocks, {}, { enums: { state: ['Done', 'Draft'] } });
      assert.equal(alike(marked.parse(made.markdown, { async: false })), alike(made.html), what);
    }
    assert.ok(same.length > 25);
  });

  it('several tabs, their names as headings, with everything one level down', () => {
    const { html, markdown } = site([{ name: 'The plan', blocks: [p('One')] }, { name: 'Costs *', blocks: [h(2, 'Rent')] }]);
    assert.equal(html, '<p>One</p><h2>Costs *</h2><h3>Rent</h3>');
    assert.equal(markdown, 'One\n\n## Costs \\*\n\n### Rent\n');
  });

  it('links as a list at the end have the same numbers in both', () => {
    const { html, markdown } = site([p([...words('docs', { link: 'https://example.com/a' }), ...words(' and '), ...words('more', { link: 'https://example.com/b' })])], { links: 'notes' });
    assert.equal(html, '<p>docs<sup>[1]</sup> and more<sup>[2]</sup></p><p><strong>Links</strong></p><p>[1] docs: https://example.com/a</p><p>[2] more: https://example.com/b</p>');
    assert.equal(markdown, 'docs\\[1\\] and more\\[2\\]\n\n**Links**\n\n\\[1\\] docs: https://example.com/a\n\n\\[2\\] more: https://example.com/b\n');
  });
});

describe('text that Markdown would take for something else', () => {
  /** What is shown for a paragraph, by a reader of CommonMark and GFM. */
  const shown = (markdown: string) => marked.parse(markdown, { async: false }).trim();

  it('reads as itself', () => {
    const texts = ['# not a heading', '- not a list', '+ nor this', '1. nor this', '12) nor this', '> no quote', '---', '===', '***', '| a | b |', '```', '~~~', '<b>no tag</b>', '<!-- none -->', '&amp; &copy; AT&T', '[no](link)', '![no](picture)', '[^1]: no note', '*a* **b** _c_ ~~d~~ `e`', 'a\\b \\* c', 'snake_case_name _x', '{{ no }} {% no %}', '$a$ and $5', '[ ] no box', '1986. A year'];
    for (const text of texts) {
      const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const { html, markdown } = site([p(text)]);
      assert.equal(html, `<p>${escaped}</p>`);
      assert.equal(shown(markdown), `<p>${escaped}</p>`, markdown);
      // The same in a list, a heading and a cell, and as the second line of a paragraph.
      assert.equal(shown(site([list('bullet', [[p(text)]])]).markdown), `<ul>\n<li>${escaped}</li>\n</ul>`);
      assert.equal(shown(site([h(2, text)]).markdown), `<h2>${escaped}</h2>`);
      assert.match(shown(site([table([cell(text)])]).markdown), new RegExp(`<th>${escaped.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</th>`));
      assert.equal(shown(site([p([...words('a'), atom('hardBreak'), ...words(text)])]).markdown), `<p>a<br>${escaped}</p>`);
    }
  });

  it('an address by itself stays one, and one with words against it does not take them', () => {
    assert.equal(site([p('See https://example.com/a?b=1&c=2 now')]).markdown, 'See https://example.com/a?b=1&c=2 now\n');
    assert.equal(site([p('见https://example.com/a，然后')]).markdown, '见https\\://example.com/a，然后\n');
    const { markdown } = site([p([...words('https://example.com/a'), ...words('重点', { bold: true })])]);
    assert.match(shown(markdown), /<strong>重点<\/strong>/);
    // The backslash of a line break is no part of it either.
    assert.equal(site([p([...words('https://example.com/a'), atom('hardBreak'), ...words('b')])]).markdown, 'https://example.com/a \\\nb\n');
  });

  it('bold beside Chinese punctuation is bold: what may not stand at its edge stands outside', () => {
    const bold = (before: string, text: string, after: string) => site([p([...words(before), ...words(text, { bold: true }), ...words(after)])]).markdown.trim();
    assert.equal(bold('这是', '“重点”', '的内容'), '这是“**重点**”的内容');
    assert.equal(bold('', '重点：', '后面'), '**重点**：后面');
    assert.equal(bold('他说', '（注意）', '。'), '他说（**注意）**。');
    assert.equal(bold('', '“重点”', ''), '**“重点”**');
    assert.equal(bold('a', ' b ', 'c'), 'a **b** c');
    assert.equal(bold('a', '...', 'c'), 'a...c');
    for (const line of ['这是“**重点**”的内容', '**重点**：后面', '他说（**注意）**。', '**“重点”**']) assert.match(shown(line), /<strong>[^*]+<\/strong>/);
  });

  it('two that touch are not run together', () => {
    const { markdown } = site([p([...words('one', { bold: true }), ...words('two', { italic: true })])]);
    assert.equal(markdown, '**one**two\n');
  });

  it('code in a cell keeps its pipes, and is words where it can’t', () => {
    const inCell = (text: string) => shown(site([table([cell([p(words(text, { code: true }))])])]).markdown);
    assert.match(inCell('a|b'), /<code>a\|b<\/code>/);
    assert.match(inCell('a\\|b'), /<th>a\\\|b<\/th>/);
  });

  it('the names of pictures and videos close no bracket', () => {
    const { html, markdown } = site([p([clip('a <b> ](x) *y*|.mp4')]), p([photo({ alt: 'x](y) ![z' })])], { video });
    assert.equal(html, '<figure><video src="oa-video:v1" controls preload="metadata"><a href="oa-video:v1">▶ a &lt;b&gt; ](x) *y*|.mp4</a></video></figure><figure><img src="oa-picture:p1" alt="x](y) ![z" width="10" height="5"></figure>');
    assert.equal(markdown, '[▶ a \\<b> \\](x) \\*y\\*|.mp4](oa-video:v1)\n\n![x\\](y) !\\[z](oa-picture:p1)\n');
    assert.equal(shown(markdown), '<p><a href="oa-video:v1">▶ a &lt;b&gt; ](x) *y*|.mp4</a></p>\n<p><img src="oa-picture:p1" alt="x](y) ![z"></p>');
  });
});

describe('merged cells', () => {
  const merged = [table([cell('Wide', { header: true, colspan: 2 }), cell('C', { header: true })], [cell('Tall', { rowspan: 2 }), cell('1'), cell('2')], [cell('3'), cell('4')])];

  it('stay so in HTML; in Markdown the first has the words and the others are empty, which a note says', () => {
    const { html, markdown, notes } = site(merged);
    assert.equal(html, '<table><thead><tr><th colspan="2">Wide</th><th>C</th></tr></thead><tbody><tr><td rowspan="2">Tall</td><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></tbody></table>');
    assert.equal(markdown, '| Wide |  | C |\n| --- | --- | --- |\n| Tall | 1 | 2 |\n|  | 3 | 4 |\n');
    assert.deepEqual(notes, [{ code: 'kept_as_text', what: 'merged cells (Markdown)', count: 2 }]);
    assert.deepEqual(site(merged, { markdown: false }).notes, []);
  });

  it('a heading cell that goes on below the headings leaves no head to a table', () => {
    const { html } = site([table([cell('A', { header: true, rowspan: 2 }), cell('B', { header: true })], [cell('1')])]);
    assert.equal(html, '<table><tbody><tr><th rowspan="2">A</th><th>B</th></tr><tr><td>1</td></tr></tbody></table>');
  });
});

describe('footnotes', () => {
  const ref = (key: number) => atom('footnote', { footnote: key });

  it('are linked both ways in HTML and are `[^1]` in Markdown, in the order they are first named', () => {
    const { html, markdown } = site([p([...words('A'), ref(9), ...words(' B'), ref(4), ...words(' A'), ref(9)]), p('Four.', { footnote: 4 }), p('Nine.', { footnote: 9 }), p('More.', { footnote: 9 })]);
    assert.equal(
      html,
      '<p>A<sup><a href="#fn-1" id="fnref-1">1</a></sup> B<sup><a href="#fn-2" id="fnref-2">2</a></sup> A<sup><a href="#fn-1" id="fnref-1-2">1</a></sup></p>' +
        '<section class="footnotes"><ol><li id="fn-1"><p>Nine.</p><p>More. <a href="#fnref-1">↩</a> <a href="#fnref-1-2">↩</a></p></li><li id="fn-2"><p>Four. <a href="#fnref-2">↩</a></p></li></ol></section>',
    );
    assert.equal(markdown, 'A[^1] B[^2] A[^1]\n\n[^1]: Nine.\n\n    More.\n\n[^2]: Four.\n');
  });

  it('are counted through all the tabs, and one that says nothing is left out with its number', () => {
    const { html, markdown } = site([{ name: 'The plan', blocks: [p([...words('A'), ref(1), ref(2)]), p('One.', { footnote: 1 }), p('', { footnote: 2 })] }, { name: 'B', blocks: [p([...words('B'), ref(1)]), p('Two.', { footnote: 1 })] }]);
    assert.deepEqual([...html.matchAll(/<li id="([^"]+)"/g)].map(([, name]) => name), ['fn-1', 'fn-2']);
    assert.equal(markdown, 'A[^1]\n\n## B\n\nB[^2]\n\n[^1]: One.\n\n[^2]: Two.\n');
  });
});

describe('diagrams and formulas', () => {
  const formula = words('E = mc^2', { code: 'latex' });
  const blocks = [p([...words('So '), ...formula, ...words('.')]), table([cell([p(words('E = mc^2', { code: 'latex' }))], { background: '#000000' })]), code('graph TD; a-->b', 'mermaid')];

  it('are pictures; a formula in a line is as tall as the words, and one picture wherever it stands', () => {
    const { html, markdown, pictures, notes } = drawn(blocks);
    assert.equal(html, '<p>So <img src="oa-picture:p1" alt="E = mc^2" width="77" height="19">.</p><table><tbody><tr><td><img src="oa-picture:p1" alt="E = mc^2" width="77" height="19"></td></tr></tbody></table><figure><img src="oa-picture:p2" alt="Mermaid diagram" width="77" height="19"></figure>');
    assert.equal(markdown, 'So ![E = mc^2](oa-picture:p1).\n\n| ![E = mc^2](oa-picture:p1) |\n| --- |\n\n![Mermaid diagram](oa-picture:p2)\n');
    assert.deepEqual([pictures.length, notes], [2, []]);
  });

  it('are their source where nothing can draw them, counted once', () => {
    const { html, markdown, notes } = site(blocks, { drawn: new Map() });
    assert.equal(html, '<p>So <code>E = mc^2</code>.</p><table><tbody><tr><td><code>E = mc^2</code></td></tr></tbody></table><pre><code class="language-mermaid">graph TD; a--&gt;b</code></pre>');
    assert.equal(markdown, 'So `E = mc^2`.\n\n| `E = mc^2` |\n| --- |\n\n```mermaid\ngraph TD; a-->b\n```\n');
    assert.deepEqual(notes, [{ code: 'kept_as_text', what: 'formula (its source)', count: 2 }, { code: 'kept_as_text', what: 'diagram (its source)', count: 1 }]);
  });
});

describe('videos', () => {
  const tag = (name: string, line: string) => `<video src="oa-video:${name}" controls preload="metadata"><a href="oa-video:${name}">▶ ${line}</a></video>`;

  it('go along where they are taken: alone, over a caption, in a sentence, in a list and in a cell, each file once', () => {
    const made = site([p([clip('one.mp4')]), box('figure', [p([clip('two.mp4')]), p('Its caption')]), p([...words('See '), clip('three.mp4'), ...words('.')]), list('bullet', [[p([clip('four.mp4')])]]), table([cell([p([clip('five.mp4')])])])], { video });
    assert.equal(made.html, `<figure>${tag('v1', 'one.mp4')}</figure><figure>${tag('v1', 'two.mp4')}<figcaption>Its caption</figcaption></figure><p>See ${tag('v1', 'three.mp4')}.</p><ul><li>${tag('v1', 'four.mp4')}</li></ul><table><tbody><tr><td>${tag('v1', 'five.mp4')}</td></tr></tbody></table>`);
    assert.equal(made.markdown, '[▶ one.mp4](oa-video:v1)\n\n[▶ two.mp4](oa-video:v1)\n\n*Its caption*\n\nSee [▶ three.mp4](oa-video:v1).\n\n- [▶ four.mp4](oa-video:v1)\n\n| [▶ five.mp4](oa-video:v1) |\n| --- |\n');
    assert.deepEqual(made.videos, [{ name: 'v1', key: CLIP.slice(5), ref: CLIP, mime: 'video/mp4', bytes: 9, title: 'one.mp4' }]);
    assert.deepEqual(made.notes, []);
  });

  it('one that does not go along is a line of text, and counted', () => {
    const blocks = [p([clip('long.mp4', LONG_CLIP)]), p([clip('one.mp4')])];
    const made = site(blocks, { video });
    assert.equal(made.html, `<p>▶ long.mp4</p><figure>${tag('v1', 'one.mp4')}</figure>`);
    assert.equal(made.markdown, '▶ long.mp4\n\n[▶ one.mp4](oa-video:v1)\n');
    assert.deepEqual(made.notes, [{ code: 'kept_as_text', what: 'video', count: 1 }]);
    const none = site(blocks);
    assert.equal(none.html, '<p>▶ long.mp4</p><p>▶ one.mp4</p>');
    assert.ok(!('videos' in none));
    assert.deepEqual(none.notes, [{ code: 'kept_as_text', what: 'video', count: 2 }]);
    assert.equal(site([p([clip('long.mp4', LONG_CLIP)])], { video, videoAddress: ref => `https://example.com/${ref}` }).markdown, '[▶ long.mp4](https://example.com/blob/00000000000000000000000000000002)\n');
  });

  it('a styled article has the same tag', () => {
    const { html } = renderArticle(sourceOf([p([clip('one.mp4')])]), { links: 'keep', video });
    assert.ok(html.includes(`<figure style="margin:0 0 1em">${tag('v1', 'one.mp4')}</figure>`), html);
  });

  it('a YouTube video stays its picture over its link', () => {
    const { html, markdown, videos } = site([p([atom('media', { src: YOUTUBE, alt: 'Song' })])], { video, hasStill: () => true });
    assert.equal(html, `<p><a href="${YOUTUBE}"><img src="oa-picture:p1" alt="Song" width="480" height="360"></a><br><a href="${YOUTUBE}">▶ Song</a></p>`);
    assert.equal(markdown, `[![Song](oa-picture:p1)](${YOUTUBE})\\\n[▶ Song](${YOUTUBE})\n`);
    assert.deepEqual(videos, []);
  });
});

it('a doc’s own Markdown is what it was: only a site’s is written otherwise', () => {
  const blocks = [h(1, 'One'), p([...words('这是'), ...words('“重点”', { bold: true, highlight: 'yellow' })]), list('bullet', [[p('A')]]), list('bullet', [[p('B')]]), { id: id(), type: 'horizontalRule' as const }];
  assert.equal(blocksToMarkdown(blocks), '# One\n\n这是**==“重点”==**\n\n- A\n\n- B\n\n---');
});
