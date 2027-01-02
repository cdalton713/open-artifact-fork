/** A page's article part as text (frame/article.ts): what WeChat would do to it, its words, and the HTML that is sent. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articleAddresses, articleHtml, articleWords, inspectArticle, type PictureFact } from '../src/frame/article.ts';

const PNG: PictureFact = { kind: 'file', name: 'a.png', bytes: 1000, mime: 'image/png' };
const facts: Record<string, PictureFact> = {
  'a.png': PNG,
  'big.png': { kind: 'file', name: 'big.png', bytes: 1_200_000, mime: 'image/png' },
  'a.webp': { kind: 'file', name: 'a.webp', bytes: 1000, mime: 'image/webp' },
  'a.svg': { kind: 'file', name: 'a.svg', bytes: 1000, mime: null },
  'https://mmbiz.qpic.cn/x/0': { kind: 'there' },
  'https://example.com/a.png': { kind: 'remote' },
  'data:image/png;base64,AA': { kind: 'data' },
};
const factOf = (address: string): PictureFact => facts[address] ?? { kind: 'missing', name: address };
const inspect = (html: string, cover: PictureFact | undefined = PNG) => inspectArticle(html, factOf, cover);
/** `code` or `code!` for an error, with its count when there are more. */
const codes = (html: string, cover?: PictureFact): string[] => inspect(html, cover).problems.map(({ code, severity, count }) => `${code}${severity === 'error' ? '!' : ''}${count > 1 ? ` ${count}` : ''}`);

test('an animated SVG within the rules has no problem', () => {
  const html =
    '<section style="background-image:url(&quot;a.png&quot;)"><svg viewBox="0 0 10 10" style="width:100%"><image href="a.png"></image><image href="https://mmbiz.qpic.cn/x/0"></image>' +
    '<g transform="matrix(1 0 0 1 2 3)"><animateTransform attributeName="transform" type="translate" values="0 0;5 5" begin="0.5s" calcMode="spline"></animateTransform></g>' +
    '<rect><animate attributeName="opacity" begin="click;touchstart;click+0.5s;3s" dur="1s"></animate><set attributeName="visibility" to="hidden" begin="1.5s"></set></rect><text>你</text><text>好</text></svg></section>';
  const { problems, counts, pictures, characters, bytes } = inspect(html);
  assert.deepEqual(problems, []);
  assert.deepEqual(counts, { svg: 1, animate: 1, animateTransform: 1, animateMotion: 0, set: 1, image: 2 });
  assert.equal(pictures, 2);
  assert.equal(characters, 2);
  // Two of its pictures get WeChat's addresses, which are longer.
  assert.ok(bytes > html.length + 250 && bytes < html.length + 350, String(bytes));
});

test('ids, and what refers to one', () => {
  assert.deepEqual(codes('<p id="a">x</p><p id="b">x</p>'), ['id 2']);
  for (const reference of ['<rect fill="url(#g)"/>', '<rect style="fill:url(&quot;#g&quot;)"/>', '<a href="#top">x</a>', '<animate begin="first.end+1s"/>', '<set begin="2s; b_1.click"/>', '<animate end="a.begin"/>']) {
    assert.deepEqual(codes(`<svg>${reference}</svg>`), ['id_reference!'], reference);
  }
  for (const time of ['0.5s', 'click', 'click-0.5s', 'touchstart;2.5s', '1.5', 'indefinite']) assert.deepEqual(codes(`<svg><animate begin="${time}"/></svg>`), [], time);
});

test('what WeChat removes: stylesheets, scripts, handlers, classes, xlink:href and SVG elements, each named', () => {
  assert.deepEqual(codes('<style>p{}</style><script>1 < 2</script><p onclick="x()" class="a">x</p>'), ['style_element!', 'script_element!', 'event_attribute!', 'class']);
  assert.deepEqual(codes('<svg><image xlink:href="a.png"/></svg>'), ['xlink_href!']);
  assert.deepEqual(codes('<svg><use xlink:href="#a"/></svg>'), ['svg_element!', 'xlink_href!', 'id_reference!']);
  const { problems } = inspect('<svg><filter/><linearGradient/><radialGradient/><mask/><clipPath/><clipPath/><pattern/><foreignObject/><use/></svg>');
  assert.equal(problems.length, 8);
  assert.ok(problems.every(({ code, severity }) => code === 'svg_element' && severity === 'error'));
  assert.deepEqual(problems.map(({ message }) => /<(\w+)>/.exec(message)![1]), ['filter', 'linearGradient', 'radialGradient', 'mask', 'clipPath', 'pattern', 'foreignObject', 'use']);
  assert.equal(problems.find(({ message }) => message.includes('clipPath'))!.count, 2);
  assert.deepEqual(codes('<svg><animate attributeName="fill-opacity"/><animate attributeName="opacity"/><set attributeName="href" to="a.png"/></svg>'), ['fill_opacity_animation!', 'picture_animation!']);
  assert.deepEqual(codes('<p>x</p><audio src="a.mp3"></audio><iframe src="x"></iframe><mpvoice></mpvoice>'), ['media_element!', 'media_element!', 'media_element!']);
});

test('pictures: where they are, what they are and how large; each place counts, and a sample says which', () => {
  assert.deepEqual(codes('<img src="a.png"><img src="https://mmbiz.qpic.cn/x/0">'), []);
  assert.deepEqual(codes('<img src="https://example.com/a.png"><svg><image href="data:image/png;base64,AA"/></svg><img src="gone.png"><img src="gone.png">'), ['remote_picture!', 'data_picture!', 'picture_missing! 2']);
  assert.deepEqual(codes('<img src="a.webp"><p style="background:url(a.svg)">x</p><img src="big.png">'), ['picture_type! 2', 'picture_size!']);
  assert.equal(inspect('<img src="gone.png">').problems[0]!.sample, 'gone.png');
  assert.match(inspect('<img src="big.png">').problems[0]!.sample, /big\.png \(1\.20 MB\)/);
});

test('size, emptiness and the cover', () => {
  assert.deepEqual(codes(`<p title="${'x'.repeat(1_000_000)}">x</p>`), ['too_large!']);
  // Under 1 MB as it is, over it once the pictures have their addresses.
  assert.deepEqual(codes(`<p>${'<img src="a.png">'.repeat(6000)}</p>`), ['too_large!']);
  assert.deepEqual(codes(`<p>${'字'.repeat(50_001)}</p>`), ['too_long!']);
  for (const html of ['', ' \n ', '<!-- x -->', 'Only words', '<div> <!-- x --> </div>']) assert.deepEqual(codes(html), ['empty!'], html);
  assert.deepEqual(codes('<p>x</p>', { kind: 'missing', name: 'c.png' }), ['cover!']);
  assert.deepEqual(codes('<p>x</p>', facts['a.webp']), ['cover!']);
  assert.deepEqual(inspectArticle('<p>x</p>', factOf).problems.map(({ code, severity }) => [code, severity]), [['no_cover', 'warning']]);
  assert.deepEqual(inspectArticle('<img src="a.png">', factOf).problems, []);
});

test('the words: blocks apart, an SVG line set a character at a time together, nothing that is not read', () => {
  assert.equal(articleWords('<h1>标题</h1><p>A <b>bold</b> &amp; <i>more</i></p>\n<style>x</style><p>end</p>'), '标题 A bold & more end');
  assert.equal(articleWords('<svg><title>t</title><desc>d</desc>\n<text>你</text>\n<text>好</text><text>one <tspan>two</tspan></text>\n<text>three</text></svg>'), '你好one two three');
});

test('the HTML that is sent: pictures under their names, the page’s own marks gone, the SVG as it is', () => {
  const svg = '<svg viewBox="0 0 10 10" style="font-family:&quot;A B&quot;"><animateTransform attributeName="transform" begin="click;3s" keySplines="0 0 1 1"></animateTransform><text>a &lt; b</text></svg>';
  const html = `<!-- note --><section class="c" id="s" data-oa-x="1" data-keep="1" onclick="x" style="background:url(&quot;a.png&quot;)"><style>p{}</style><script>"</p>"</script><img src="a.png" srcset="b.png 2x" alt="1 > 0">${svg}<svg><image href="a.png"></image></svg></section>`;
  assert.deepEqual(articleAddresses(html), ['a.png']);
  assert.equal(
    articleHtml(html, { nameOf: (address) => (address === 'a.png' ? 'oa-picture:p1' : undefined) }),
    `<section data-keep="1" style="background:url(oa-picture:p1)"><img src="oa-picture:p1" alt="1 &gt; 0">${svg}<svg><image href="oa-picture:p1"></image></svg></section>`,
  );
  // An id something refers to stays: only WeChat takes it out, and another service may keep it.
  const clipped = '<svg><clipPath id="c"></clipPath><rect clip-path="url(#c)"></rect></svg>';
  assert.equal(articleHtml(clipped, { nameOf: () => undefined }), clipped);
});

test('links: kept, or their words with the addresses listed at the end; an article of WeChat’s stays a link', () => {
  const html = '<p><a href="https://example.com/a?b=1&amp;c=2">One</a>, <a href="https://example.com/a?b=1&amp;c=2">again</a>, <a href="https://example.com">example.com</a>, <a href="#top">up</a>, <a href="https://mp.weixin.qq.com/s/x">there</a></p>';
  assert.equal(articleHtml(html, { nameOf: () => undefined, links: 'keep' }), html);
  assert.equal(
    articleHtml(html, { nameOf: () => undefined, links: 'notes', language: 'zh-CN' }),
    '<p>One<sup>[1]</sup>, again<sup>[1]</sup>, example.com, up, <a href="https://mp.weixin.qq.com/s/x">there</a></p><p><strong>参考链接</strong></p><p>[1] One: https://example.com/a?b=1&amp;c=2</p>',
  );
});
