/** A doc as an article: HTML another editor takes in, with inline styles only and its pictures named. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  type ArticleRequest,
  articleDigest,
  articleDrawingPage,
  type DrawnCode,
  drawnScale,
  articleUploads,
  type Block,
  type ExportSource,
  type Inline,
  languageOf,
  leftToDraw,
  linkAnchors,
  type Marks,
  needsMaking,
  openingHeading,
  placeArticlePictures,
  renderArticle,
  standaloneSvg,
  type DocTheme,
} from '../src/index.ts';

let serial = 0;
const id = () => `t.${++serial}`;
const words = (text: string, marks?: Marks): Inline[] => Array.from(text, ch => ({ id: id(), ch, ...(marks ? { marks } : {}) }));
const atom = (kind: string, attrs: Record<string, unknown> = {}, marks?: Marks): Inline => ({ id: id(), atom: kind as 'media', attrs, ...(marks ? { marks } : {}) });
const p = (inline: string | Inline[], attrs?: Record<string, unknown>): Block => ({ id: id(), type: 'paragraph', inline: typeof inline === 'string' ? words(inline) : inline, ...(attrs ? { attrs } : {}) });
const h = (level: number, text: string): Block => p(text, { heading: level });
const box = (type: Block['type'], children: Block[], attrs?: Record<string, unknown>): Block => ({ id: id(), type, children, ...(attrs ? { attrs } : {}) });
const code = (text: string, language?: string): Block => ({ id: id(), type: 'codeBlock', inline: words(text), ...(language ? { attrs: { language } } : {}) });

const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAFCAYAAAB8ZH1oAAAAEklEQVR4nGP8z8Dwn4EIwDiqEADzkgT8cYjzpwAAAABJRU5ErkJggg==', 'base64'));
const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" viewBox="0 0 40 20"><rect width="40" height="20"/></svg>';
const PHOTO = 'blob/0123456789abcdef0123456789abcdef';
const DRAWN = 'blob/fedcba9876543210fedcba9876543210';
const CHART = { svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="9" height="9"/></svg>', width: 200, height: 100, title: 'Sales "A" <B>' };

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
const make = (blocks: Parameters<typeof sourceOf>[0], request: Partial<ArticleRequest> = {}, over: Partial<ExportSource> = {}) => renderArticle(sourceOf(blocks, over), { links: 'keep', ...request });
const hashOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);
/** The words alone. */
const textOf = (html: string) => html.replace(/<br>/g, '\n').replace(/<[^>]*>/g, '');

const everything = (): Block[] => [
  h(1, 'The plan'),
  p([...words('Bold', { bold: true }), ...words(' link', { link: 'https://example.com/?a=1&b="2"' }), ...words(' x<y & "z"'), atom('footnote', { footnote: 7 })]),
  h(2, 'Lists'),
  box('list', [box('listItem', [p('One'), box('list', [box('listItem', [p('Inner')])], { kind: 'ordered' })])], { kind: 'ordered', start: 3 }),
  box('list', [box('listItem', [p('Done')], { checked: true }), box('listItem', [p('Open')], { checked: false })], { kind: 'check' }),
  box('blockquote', [p('Said')]),
  code('if (a) {\n\tb();\n  c  d\n}'),
  box('table', [box('tableRow', [box('cell', [p('Head')], { header: true }), box('cell', [p('B')], { background: '#102030' })])]),
  { id: id(), type: 'horizontalRule' },
  { id: id(), type: 'pending' },
  p([atom('media', { blob: PHOTO, dims: { w: 10, h: 5 }, alt: 'A "photo" <1>' })]),
  p([atom('media', { blob: PHOTO, dims: { w: 10, h: 5 }, crop: { x: 0.5, y: 0, w: 0.5, h: 1 } })]),
  p([atom('media', { blob: DRAWN, alt: 'Drawn' })]),
  { id: id(), type: 'embed', attrs: { ref: 'node/chart', caption: 'Up <again>', width: 'medium', align: 'center' } },
  p([atom('media', { src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', alt: 'Song' })]),
  p('The note.', { footnote: 7 }),
];

describe('a doc as an article', () => {
  it('has inline styles only, and escapes every word and address', () => {
    for (const links of ['keep', 'notes'] as const) {
      const { html } = make(everything(), { links, hasStill: () => true });
      assert.doesNotMatch(html, /<style|<script|<svg|<link|<iframe|position:|url\(|var\(|javascript:|data:/i);
      const allowed: Record<string, RegExp> = { a: /^(href|style)$/, img: /^(src|alt|style)$/, td: /^(colspan|rowspan|style)$/, th: /^(colspan|rowspan|style)$/, ol: /^(start|style)$/ };
      for (const [, tag, attrs] of html.matchAll(/<([a-z0-9]+)((?: [^>]*)?)>/g)) {
        for (const [, name] of attrs!.matchAll(/ ([a-z-]+)="[^"]*"/g)) assert.match(name!, allowed[tag!] ?? /^style$/, `${name} on <${tag}>`);
        assert.equal(attrs!.replace(/ [a-z-]+="[^"]*"/g, ''), '', `<${tag}${attrs}>`);
      }
      assert.match(html, / x&lt;y &amp; "z"/);
      assert.match(html, /alt="A &quot;photo&quot; &lt;1&gt;"/);
      assert.match(html, /Up &lt;again&gt;<\/figcaption>/);
    }
    assert.match(make(everything()).html, /<a href="https:\/\/example\.com\/\?a=1&amp;b=%222%22" style="color:#[0-9a-f]{6}"> link<\/a>/);
  });

  it('keeps only web and mail links, and turns links inside the doc into words', () => {
    const target = h(2, 'Costs');
    const { html } = make([
      p([...words('bad', { link: 'javascript:alert(1)' }), ...words(' file', { link: 'file:///etc/passwd' }), ...words(' call', { link: 'tel:123' }), ...words(' mail', { link: 'mailto:me@example.com' }), ...words(' there', { link: `#${target.id}` })]),
      code('', 'toc'),
      target,
    ]);
    assert.deepEqual([...html.matchAll(/href="([^"]*)"/g)].map(match => match[1]), ['mailto:me@example.com']);
    assert.match(textOf(html), /bad file call mail there/);
  });

  it('leaves out a table of contents, and a heading that only names it', () => {
    const toc = () => code('', 'toc');
    assert.equal(textOf(make([p('Before'), toc(), h(2, 'Costs'), p('After')]).html), 'BeforeCostsAfter');
    for (const name of ['目录', 'Table of contents', 'Contents:', '目次']) assert.equal(textOf(make([p('Before'), h(2, name), p(''), toc(), h(2, 'Costs')]).html).replace(/\n/g, ''), 'BeforeCosts', name);
    // Any other heading stays, and so does one that says so over something else.
    assert.equal(textOf(make([p('Before'), h(2, 'Guide'), toc(), h(2, '目录'), p('After')]).html), 'BeforeGuide目录After');
    assert.deepEqual(make([p('Before'), toc()]).notes, []);
  });

  it('keeps a line with long code in it to the left, where its spaces stay as they are', () => {
    const styleOf = (block: Block) => /<(?:p|li) style="([^"]*)"/.exec(make([block]).html)![1]!;
    const long = [...words('Run '), ...words('Use 3D Builds to design a bookshelf', { code: true })];
    assert.match(styleOf(p(long)), /text-align:left/);
    assert.match(styleOf(box('list', [box('listItem', [p(long)])]))!, /text-align:left/);
    assert.doesNotMatch(styleOf(p([...words('Run '), ...words('npm test', { code: true }), ...words(' and '), ...words('npm run build', { code: true })])), /text-align/);
    assert.match(styleOf(p(long, { align: 'center' })), /text-align:center$/);
  });

  it('draws a chart for a screen of three pixels a point, or twice as wide as WeChat shows', () => {
    const size = (w: number, h: number) => [Math.round(w * drawnScale(w, h)), Math.round(h * drawnScale(w, h))];
    assert.deepEqual(size(300, 200), [900, 600]);
    assert.deepEqual(size(760, 286), [2160, 813]);
    assert.deepEqual(size(1600, 400), [2160, 540]);
    assert.deepEqual(size(760, 8000), [778, 8192]);
  });

  it('gives a drawing that names no font the one the page shows it in', () => {
    const drawn = (svg: string, fonts = { headings: 'serif', text: 'sans' }) => {
      const { pictures } = make([{ id: id(), type: 'embed', attrs: { ref: 'node/chart' } }], {}, { fonts, visual: () => ({ ...CHART, svg }) });
      return (pictures[0]!.source as { svg: string }).svg;
    };
    assert.match(drawn('<svg xmlns="x"><text>A</text></svg>'), /^<svg font-family="ui-sans-serif, system-ui, [^"]*sans-serif" xmlns="x">/);
    assert.match(drawn('<svg xmlns="x"></svg>', { headings: 'sans', text: 'serif' }), /^<svg font-family="ui-serif, Georgia, serif"/);
    assert.equal(drawn('<svg xmlns="x" font-family="Arial"></svg>'), '<svg xmlns="x" font-family="Arial"></svg>');
  });

  it('leaves out a first heading that is the title over again, and no other', () => {
    assert.doesNotMatch(make([h(1, ' The  plan '), p('Text')]).html, /<h1/);
    assert.match(make([h(1, 'Another'), p('Text')]).html, /<h1[^>]*>Another<\/h1>/);
    assert.doesNotMatch(make([h(1, 'Another'), p('Text')], { names: ['Another'] }).html, /<h1/);
    assert.match(make([p('Text'), h(1, 'The plan')]).html, /<h1[^>]*>The plan<\/h1>/);
    // Empty lines around the text go too.
    assert.match(make([p(''), h(1, 'The plan'), p('Text'), p('')]).html, /^<section[^>]*><p[^>]*>Text<\/p><\/section>$/);
    assert.equal(openingHeading([p(''), h(3, 'Mine')]), 'Mine');
    assert.equal(openingHeading([p('Mine')]), '');
  });

  it('has the link in the place of an artifact shown in the doc, and its words alone for one on this computer', () => {
    const { html } = make([
      p(words('Q3 deck', { link: 'https://example.com/a/art_q3deck0000001?live=640x360#one' })),
      p(words('Budget', { link: 'open-artifacts://artifact/art_budget0000001?live=1' })),
    ]);
    assert.match(html, /<a href="https:\/\/example\.com\/a\/art_q3deck0000001#one"[^>]*>/);
    assert.equal((html.match(/<a /g) ?? []).length, 1);
    assert.match(textOf(html), /Q3 deck[\s\S]*Budget/);
    assert.doesNotMatch(html, /live=|<iframe/);
  });

  it('numbers links at the end when the service takes them out, each address once', () => {
    const link = (text: string, href: string) => words(text, { link: href });
    const { html } = make(
      [p([...link('docs', 'https://example.com/a'), ...words(', '), ...link('again', 'https://example.com/a'), ...words(', '), ...link('b', 'https://example.com/b'), ...words(', '), ...link('old', 'https://mp.weixin.qq.com/s/x'), ...words(', '), ...link('https://example.org', 'https://example.org/'), ...words(', '), ...link('bo', 'https://e.com/c'), ...words('ld', { link: 'https://e.com/c', bold: true })])],
      { links: 'notes' },
    );
    assert.match(textOf(html), /^docs\[1\], again\[1\], b\[2\], old, https:\/\/example\.org, bold\[3\]Links\[1\] docs: https:\/\/example\.com\/a\[2\] b: https:\/\/example\.com\/b\[3\] bold: https:\/\/e\.com\/c$/);
    // WeChat opens its own articles from an article.
    assert.deepEqual([...html.matchAll(/href="([^"]*)"/g)].map(match => match[1]), ['https://mp.weixin.qq.com/s/x']);
    const own = (href: string) => [...make([p(link('there', href))], { links: 'notes' }).html.matchAll(/href="([^"]*)"/g)].length;
    assert.deepEqual(['https://mp.weixin.qq.com/s?__biz=a&mid=1', 'https://mp.weixin.qq.com/mp/appmsgalbum?__biz=a&album_id=1', 'https://mp.weixin.qq.com/', 'https://mp.weixin.qq.com/cgi-bin/home', 'https://mp.weixin.qq.com/search'].map(own), [1, 1, 0, 0, 0], 'it refuses a text with a link to its other pages');
    assert.match(make([p([...words('看'), ...link('这里', 'https://example.com')])], { links: 'notes' }).html, /参考链接/);
  });

  it('puts footnotes at the end, with raised numbers in the text', () => {
    const { html } = make([p([...words('A'), atom('footnote', { footnote: 9 })]), p('B'), p('Note.', { footnote: 9 }), p('Nobody points here.', { footnote: 4 })]);
    assert.match(html, /A<sup style="[^"]*">1<\/sup><\/p><p[^>]*>B<\/p><hr[^>]*><p[^>]*><sup[^>]*>1<\/sup> Note\.<\/p><\/section>$/);
    assert.doesNotMatch(html, /Nobody/);
  });

  it('draws checkboxes as characters, keeps the numbers of a list, and code as it is laid out', () => {
    const { html } = make(everything());
    assert.match(html, /<li[^>]*>☑ Done<\/li><li[^>]*>☐ Open<\/li>/);
    assert.match(html, /<ol start="3"[^>]*><li[^>]*>One<ol style="[^"]*list-style-type:lower-alpha"><li[^>]*>Inner/);
    assert.match(html, /<pre style="[^"]*text-align:left;white-space:pre;[^"]*overflow-x:auto"><code>if \(a\) \{<br>\u00a0\u00a0\u00a0\u00a0b\(\);<br>\u00a0\u00a0c\u00a0\u00a0d<br>\}<\/code><\/pre>/);
  });

  it('gives each cell its own border, and words that can be read on its fill', () => {
    const table = (attrs?: Record<string, unknown>) => make([box('table', [box('tableRow', [box('cell', [p('A')], { background: '#102030' }), box('cell', [p(words('link', { link: 'https://example.com' }))], { background: '#102030' })])], attrs)]).html;
    assert.equal([...table().matchAll(/<td style="border:1px solid #[0-9a-f]{6};/g)].length, 2);
    assert.match(table(), /background:#102030;color:#ffffff/);
    const onDark = /<a [^>]*color:#([0-9a-f]{6})/.exec(table())![1]!;
    const onWhite = /<a [^>]*color:#([0-9a-f]{6})/.exec(make([p(words('link', { link: 'https://example.com' }))]).html)![1]!;
    assert.notEqual(onDark, onWhite);
    assert.match(table({ borders: 'horizontal' }), /<td style="border:0;border-top:1px solid/);
    assert.match(table({ borders: 'none' }), /<td style="border:0;padding/);
  });

  it('makes a table a phone can’t show scroll, with columns wide enough to read, and leaves a small one alone', () => {
    const table = (rows: string[][], over: (row: number, column: number) => Record<string, unknown> = () => ({})) =>
      make([box('table', rows.map((row, y) => box('tableRow', row.map((text, x) => box('cell', [p(text)], { header: y === 0, ...over(y, x) })))))]).html;
    const small = table([['平台', '能更新'], ['公众号', '能']]);
    assert.doesNotMatch(small, /overflow-x|min-width/);
    assert.match(small, /<table style="margin:0 0 1em;width:100%;max-width:100%/);

    const wide = table([['对比', 'Three.js', 'Blender', 'CAD', 'Builds'], ['底层几何', '三角网格与渲染着色器', '多边形网格', '精确数学曲面与拓扑实体', 'WebAssembly']]);
    const [, least] = /<section style="margin:0 0 1em;overflow-x:auto"><table style="margin:0 0 0;width:100%;min-width:(\d+)px/.exec(wide)!;
    const shares = [...wide.matchAll(/<th style="[^"]*width:([\d.]+)%/g)].map(match => Number(match[1]));
    assert.equal(shares.length, 5);
    assert.ok(Math.abs(shares.reduce((sum, share) => sum + share, 0) - 100) < 0.5, shares.join());
    // Each word whole: 11 letters of 14 px, the cell's own space beside them.
    assert.ok((Number(least) * shares[4]!) / 100 > 11 * 0.6 * 14 + 20, `${least} ${shares.join()}`);
    assert.doesNotMatch(wide, /<td style="[^"]*width:/);

    // The marks around a word can't stand on another line than it, so they are part of how wide it is.
    const least2 = (word: string) => Number(/min-width:(\d+)px/.exec(table([['一二三四五六七八', '一二三四五六七八', word]]))![1]);
    assert.ok(least2('（WebAssembly）') - least2('WebAssembly') >= 2 * 14);

    // As wide as someone drew them, but no narrower than their words ask.
    const drawn = table([['a', 'b', 'c'], ['这一格里有很长很长很长很长很长的一段话', '同样有很长很长很长很长的一段话', '再来很长很长很长很长的一段话'], ['a', 'b', 'c']], (_, x) => ({ colwidth: [[100], [300], [100]][x] }));
    assert.deepEqual([...drawn.matchAll(/<th style="[^"]*width:([\d.]+)%/g)].map(match => match[1]), ['20', '60', '20']);

    // A cell over two columns asks for no width, and one over two rows moves the next row along.
    const joined = table([['A', '很长很长很长很长很长很长的标题跨两列', ''].slice(0, 2), ['一二三四五六', '一二三四五六', '一二三四五六'], ['一二三四五六', '一二三四五六']], (y, x) => (y === 0 && x === 1 ? { colspan: 2 } : y === 1 && x === 0 ? { rowspan: 2 } : {}));
    assert.match(joined, /min-width:333px/);
    assert.deepEqual([...joined.matchAll(/<th[^>]* style="[^"]*width:([\d.]+)%/g)].map(match => match[1]), ['33.3', '66.7']);
  });

  it('writes dates in the doc’s language, and leaves out an owner who has no name', () => {
    const you = () => atom('mention', { principal: 'owner', name: 'You' });
    const date = () => atom('date', { ts: '2026-12-21' });
    const line = (...items: Inline[]) => textOf(make([p('正文是中文写的，所以日期也是。'), p(items)]).html).replace('正文是中文写的，所以日期也是。', '');
    assert.equal(line(date(), ...words(' · '), you(), ...words(' · 草稿')), '2026年12月21日 · 草稿');
    assert.equal(line(you(), ...words(' · '), date()), '2026年12月21日');
    assert.equal(line(date(), ...words(' · '), you()), '2026年12月21日');
    assert.equal(line(you(), ...words(' | '), you(), ...words(' | 草稿')), '草稿');
    assert.equal(make([p('正文'), p([you()])]).html, make([p('正文')]).html);
    // Part of a sentence, or someone with a name: it stays.
    assert.equal(line(...words('请 '), you(), ...words(' 确认')), '请 @You 确认');
    assert.equal(line(date(), ...words(' · '), atom('mention', { principal: 'owner', name: '宝玉' })), '2026年12月21日 · @宝玉');
    assert.match(textOf(make([p([date(), ...words(' is the day.')])]).html), /^Dec 21, 2026 is the day\.$/);
  });

  it('does not open the summary with a line of who and when', () => {
    const date = () => atom('date', { ts: '2026-12-21' });
    const digest = (...blocks: Block[]) => articleDigest(sourceOf(blocks));
    assert.equal(digest(p([date(), ...words(' · Ann · Draft')]), p('The first words.')), 'The first words.');
    assert.equal(digest(p([date()]), p('The first words.')), 'The first words.');
    assert.equal(digest(p([...words('We meet on '), date(), ...words('.')]), p('Then we go.')), 'We meet on Dec 21, 2026. Then we go.');
    assert.equal(digest(p([date(), ...words(' · Ann')])), 'Dec 21, 2026 · Ann', 'when there is nothing else');
  });

  it('takes the theme’s colours, made readable on a white page', () => {
    const theme: DocTheme = { id: 'warm', colors: { text: '#f5f5f5', accent: '#ffe680', background: '#101010', surface: '#202020', header: '#303030' } };
    const luminance = (hex: string) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, index) => sum + c * [0.2126, 0.7152, 0.0722][index]!, 0);
    const { html } = make([p([...words('Text'), ...words('link', { link: 'https://example.com' }), ...words('role', { textColor: 'theme-accent-light' })]), code('x')], {}, { theme });
    const colors = [...html.matchAll(/(?<!-)color:(#[0-9a-f]{6})/g)].map(match => match[1]!);
    assert.ok(colors.length >= 3);
    for (const color of colors) assert.ok(1.05 / (luminance(color) + 0.05) >= 4.5, color);
    const behind = /<pre style="[^"]*background:(#[0-9a-f]{6})/.exec(html)![1]!;
    assert.ok(luminance(behind) > 0.5, behind);
    assert.match(make([p(words('link', { link: 'https://example.com' }))], {}, { theme: { colors: { accent: '#335566' } } }).html, /color:#335566/);
  });

  it('names pictures, says which must be made, and gives the same picture the same key', () => {
    const one = make(everything());
    assert.deepEqual(one.pictures.map(({ name, source, crop, w, h }) => [name, source.kind, !!crop, w, h]), [['p1', 'blob', false, 10, 5], ['p2', 'blob', true, 5, 5], ['p3', 'svg', false, 40, 20], ['p4', 'svg', false, 200, 100]]);
    assert.deepEqual(one.pictures.map(needsMaking), [false, true, true, true]);
    assert.deepEqual([...one.html.matchAll(/<img src="([^"]*)"/g)].map(match => match[1]), ['oa-picture:p1', 'oa-picture:p2', 'oa-picture:p3', 'oa-picture:p4']);
    for (const { key } of one.pictures) assert.match(key, /^[0-9a-f]{32}$/);
    // An upload's own id is its bytes' hash. The others are fixed: a snapshot's files are named by them.
    assert.deepEqual(one.pictures.map(picture => picture.key), [PHOTO.slice(5), hashOf(`${PHOTO.slice(5)} 0.5 0 0.5 1`), hashOf(SVG_TEXT), hashOf(standaloneSvg(CHART.svg))]);
    assert.deepEqual(make(everything()).pictures.map(picture => picture.key), one.pictures.map(picture => picture.key));
    const twice = make([p([atom('media', { blob: PHOTO })]), p([atom('media', { blob: PHOTO, width: 'small' })])]);
    assert.equal(twice.pictures.length, 1);
    assert.equal([...twice.html.matchAll(/oa-picture:p1"/g)].length, 2);
    assert.equal(placeArticlePictures('<img src="oa-picture:p1" alt="">', name => `https://x.test/${name}?a&b`), '<img src="https://x.test/p1?a&amp;b" alt="">');
  });

  it('writes a CSV block as a table and a Markdown block as formatted text, as the page shows them', () => {
    const { html, pictures, notes } = make([code('Region,Orders\nNorth,"1,200"', 'csv'), code('## Points\n- **Fast** start\n- [x] Done\n\nSee [the plan](https://example.com/plan).', 'md')], { links: 'notes' });
    assert.match(html, /<table[^>]*><tbody><tr><th[^>]*>Region<\/th><th[^>]*>Orders<\/th><\/tr><tr><td[^>]*>North<\/td><td[^>]*>1,200<\/td><\/tr>/);
    assert.match(html, /<ul[^>]*><li[^>]*><strong>Fast<\/strong> start<\/li><\/ul>/);
    assert.match(textOf(html), /Points.*\u2611 Done.*See the plan\[1\]/s);
    // Its heading is a word of the preview, not a part of the article.
    assert.doesNotMatch(html, /<pre|<h\d|\*\*|## /);
    assert.deepEqual([pictures, notes], [[], []]);
    assert.match(make([code(' ', 'csv')]).html, /<pre/, 'an empty one is an empty box');
  });

  it('has a picture of a diagram or formula, or its source where there is none', () => {
    const flow = 'flowchart LR\n  A --> B';
    const blocks = () => [code(flow, 'mermaid'), code('E = mc^2', 'tex'), code('\\frac{1}{2', 'latex'), code(flow, 'mmd')];
    const asked = make(blocks());
    assert.deepEqual(asked.pictures.map(({ source }) => source), [{ kind: 'code', draw: 'mermaid', text: flow }, { kind: 'code', draw: 'latex', text: 'E = mc^2' }, { kind: 'code', draw: 'latex', text: '\\frac{1}{2' }]);
    assert.deepEqual(asked.pictures.map(needsMaking), [true, true, true]);
    const [drawing, formula, wrong] = asked.pictures.map(({ key }) => key);

    const made = make(blocks(), { drawn: new Map<string, DrawnCode | 'broken'>([[drawing!, { width: 400.4, height: 90, title: 'The "flow"' }], [formula!, { width: 80, height: 40, title: '' }], [wrong!, 'broken']]) });
    const [first, second, third] = [...made.html.matchAll(/<img [^>]*>/g)].map(([tag]) => tag);
    assert.match(first!, /^<img src="oa-picture:p1" alt="The &quot;flow&quot;" style="max-width:100%;height:auto;width:401px">$/);
    assert.match(second!, /^<img src="oa-picture:p2" alt="E = mc\^2" style="[^"]*width:80px">$/);
    assert.equal(third, first, 'the same diagram is one picture');
    assert.match(made.html, /<figure style="[^"]*text-align:center">/);
    assert.deepEqual(made.pictures.map(({ key, w, h }) => [key, w, h]), [[drawing, 400.4, 90], [formula, 80, 40]]);
    assert.equal([...made.html.matchAll(/<pre/g)].length, 1);
    assert.match(textOf(made.html), /\\frac\{1\}\{2/);
    assert.deepEqual(made.notes, [], 'a source that says nothing to draw is what the page shows too');

    // Nobody to draw them, or a picture that would not fit where it goes.
    const kept = [{ code: 'kept_as_text', what: 'diagram (its source)', count: 2 }, { code: 'kept_as_text', what: 'formula (its source)', count: 2 }];
    for (const request of [{ drawn: new Map() }, { without: new Set(asked.pictures.map(({ key }) => key)) }]) {
      const { html, pictures, notes } = make(blocks(), request);
      assert.equal([...html.matchAll(/<pre/g)].length, 4);
      assert.deepEqual([pictures, notes], [[], kept]);
    }
  });

  it('has a formula in a line as a picture on that line, as large as the words around it and in their colour', () => {
    const tex = (text: string, marks: Marks = {}) => words(text, { code: 'latex', ...marks });
    const blocks = [
      p([...words('Energy '), ...tex('E = mc^2'), ...words(' and '), ...tex('E = mc^2'), ...words(', '), ...tex('\\nope')]),
      box('blockquote', [p(tex('E = mc^2', { strike: true }))]),
    ];
    const asked = make(blocks);
    const looks = asked.pictures.map(({ source }) => (source.kind === 'code' && source.draw === 'latex-inline' ? [source.text, source.look.color, source.look.fill, source.look.struck] : null));
    assert.equal(looks.length, 3, 'one that shows twice alike is one picture');
    assert.deepEqual(looks.map(look => look?.[0]), ['E = mc^2', '\\nope', 'E = mc^2']);
    assert.notEqual(looks[0]![1], looks[2]![1], 'a quote has words of another colour');
    assert.deepEqual([looks[0]![2], looks[2]![3]], ['#ffffff', true]);
    const page = articleDrawingPage(sourceOf(blocks), asked.pictures);
    assert.deepEqual(leftToDraw(page), ['latex-inline', 'latex-inline', 'latex-inline']);
    assert.ok(page.includes(`color:${looks[2]![1]};background:#ffffff"><s><span data-draw`), page);

    const [energy, wrong] = asked.pictures.map(({ key }) => key);
    const { html, notes } = make(blocks, { drawn: new Map<string, DrawnCode | 'broken'>([[energy!, { width: 64, height: 20, below: 4, title: '' }], [wrong!, 'broken']]) });
    assert.match(html, /Energy <img src="oa-picture:p1" alt="E = mc\^2" style="max-width:100%;height:auto;width:4em;vertical-align:-0\.25em"> and <img src="oa-picture:p1"[^>]*>, <code [^>]*>\\nope<\/code>/);
    assert.match(html, /<blockquote[^>]*><p[^>]*><s><code [^>]*>E = mc\^2<\/code><\/s>/);
    assert.deepEqual(notes, [{ code: 'kept_as_text', what: 'formula (its source)', count: 1 }]);
  });

  it('asks for diagrams and formulas on one page, in the type and colour of the text', () => {
    const theme: DocTheme = { v: 1, id: 't', name: 'T', colors: { text: '#7a1f2b' } } as DocTheme;
    const blocks = [code('flowchart LR\n  A --> B', 'mermaid'), code('a < b', 'latex')];
    const page = articleDrawingPage(sourceOf(blocks, { theme }), make(blocks, {}, { theme }).pictures);
    assert.deepEqual(leftToDraw(page), ['mermaid', 'latex']);
    assert.match(page, /<code>a &lt; b<\/code>/);
    assert.match(page, /color:\s*#7a1f2b/);
    const keys = (over: Partial<ExportSource>) => make(blocks, {}, over).pictures.map(({ key }) => key);
    const [plain, red] = [keys({}), keys({ theme })];
    assert.equal(plain[0], red[0], 'a diagram has colours of its own');
    assert.notEqual(plain[1], red[1], 'a formula is written in the text\u2019s');
    assert.notEqual(plain[0], keys({ fonts: { headings: 'serif', text: 'serif' } })[0]);
  });

  it('escapes > in every attribute, so a reader that ends a tag at the first one loses no picture', () => {
    const chart = { ...CHART, title: 'Costs > income' };
    const { html } = make([
      p([atom('media', { blob: PHOTO, dims: { w: 10, h: 5 }, alt: 'File > Export > "PDF"' })]),
      p([atom('media', { blob: DRAWN, alt: '-->' })]),
      p(words('a menu', { link: 'https://example.com/?from=a>b' })),
      { id: id(), type: 'embed', attrs: { ref: 'node/chart' } },
    ], {}, { visual: () => chart });
    const pictures = [...html.matchAll(/<img\b[^>]*>/g)].map(([tag]) => tag);
    assert.equal(pictures.length, 3);
    for (const [i, tag] of pictures.entries()) assert.match(tag, new RegExp(`^<img src="oa-picture:p${i + 1}" alt="[^"]*" style="[^"]*">$`));
    assert.match(pictures[0]!, /alt="File &gt; Export &gt; &quot;PDF&quot;"/);
    assert.match(pictures[1]!, /alt="--&gt;"/);
    assert.match(html, /<a href="https:\/\/example\.com\/\?from=a(?:&gt;|%3E)b"/);
    assert.doesNotMatch(html.replace(/<[^<>]*>/g, ''), /[<>]/);
    assert.match(placeArticlePictures(pictures[0]!, () => 'https://x.test/a>b'), /^<img src="https:\/\/x\.test\/a&gt;b" alt="[^">]*" style="[^"]*">$/);
  });

  it('leaves out and counts what could not come along', () => {
    const all = make(everything());
    const chart = all.pictures.at(-1)!.key;
    const without = make(everything(), { without: new Set([chart]) });
    assert.doesNotMatch(without.html, /oa-picture:p4/);
    assert.match(without.html, /Up &lt;again&gt;/);
    assert.deepEqual(without.notes, [{ code: 'dropped', what: 'section', count: 1 }, { code: 'dropped', what: 'chart', count: 1 }, { code: 'kept_as_text', what: 'video', count: 1 }]);
    assert.deepEqual(all.notes, [{ code: 'dropped', what: 'section', count: 1 }, { code: 'kept_as_text', what: 'video', count: 1 }]);
    const gone = make([p([atom('media', { blob: 'blob/ffffffffffffffffffffffffffffffff', alt: 'Lost' })]), p([atom('media', { blob: PHOTO })])], { without: new Set([PHOTO.slice(5)]) });
    assert.deepEqual(gone.notes, [{ code: 'dropped', what: 'image', count: 2 }]);
    assert.match(gone.html, /^<section[^>]*><\/section>$/);
  });

  it('shows a video as its still picture and a link', () => {
    const video = [p([atom('media', { src: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', alt: 'Song' })])];
    const kept = make(video, { hasStill: () => true });
    assert.match(kept.html, /<a href="https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ"><img src="oa-picture:p1"[^>]*><\/a><br><a href="[^"]*"[^>]*>▶ Song<\/a>/);
    assert.deepEqual(kept.pictures[0]!.source, { kind: 'video', id: 'dQw4w9WgXcQ' });
    assert.match(make(video).html, /<p[^>]*><a [^>]*>▶ Song<\/a><\/p>/);
    const stored = [p([atom('media', { blob: PHOTO, mime: 'video/mp4', name: 'clip.mp4' })])];
    assert.match(make(stored).html, /<p[^>]*>▶ clip\.mp4<\/p>/);
    assert.match(make(stored, { videoAddress: () => 'https://site.test/_blob/1' }).html, /<a href="https:\/\/site\.test\/_blob\/1"[^>]*>▶ clip\.mp4<\/a>/);
  });

  it('opens each tab of several with its name', () => {
    const { html } = make([{ name: 'The plan', blocks: [p('A')] }, { name: 'Costs', blocks: [p('B')] }, { name: 'Dates', blocks: [h(2, 'Dates'), p('C')] }]);
    assert.deepEqual([...html.matchAll(/<h(\d)[^>]*>([^<]*)</g)].map(match => `${match[1]} ${match[2]}`), ['1 Costs', '2 Dates']);
  });

  it('takes the summary from the text, up to 120 characters', () => {
    assert.equal(articleDigest(sourceOf([h(1, 'The plan'), h(2, 'Why'), p([...words('We  need '), ...words('it', { bold: true }), atom('footnote', { footnote: 1 }), ...words('.')]), code('no()'), box('list', [box('listItem', [p('First')])])])), 'We need it. First');
    assert.equal(articleDigest(sourceOf([h(1, 'The plan'), h(2, 'Why'), h(2, 'How')])), 'Why How');
    assert.equal(articleDigest(sourceOf([h(1, 'The plan')])), '');
    const long = articleDigest(sourceOf([p('word '.repeat(60))]));
    assert.ok(long.length <= 120 && long.endsWith(' word…'), long);
    const han = articleDigest(sourceOf([p('𠮷'.repeat(200))]));
    assert.ok(han.length <= 120 && !/[\ud800-\udbff]…/.test(han), han);
  });

  it('counts the characters a reader sees', () => {
    assert.equal(make([p('a<b & "c"'), p('𠮷吉')]).characters, 11);
  });

  it('lists the uploads a cover can be picked from, each once', () => {
    const blocks = [p([atom('media', { blob: PHOTO, alt: 'One', dims: { w: 10, h: 5 } }), atom('media', { blob: PHOTO }), atom('media', { blob: DRAWN }), atom('media', { src: 'https://youtu.be/dQw4w9WgXcQ' })])];
    assert.deepEqual(articleUploads(sourceOf(blocks)), [{ ref: PHOTO, alt: 'One', w: 10, h: 5 }]);
  });
});
